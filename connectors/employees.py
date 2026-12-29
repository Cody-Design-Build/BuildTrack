"""Employee identity and fixed-purpose MCP routes, separate from owner clients."""

import json
import logging
import re
from dataclasses import dataclass
from uuid import UUID

import httpx
from mcp.server import Server
from mcp.types import CallToolResult, TextContent, Tool
from paths import CONFIG_DIR

CONFIG = CONFIG_DIR / "employees.json"
audit = logging.getLogger("uvicorn.error")


@dataclass(frozen=True)
class Access:
    user: str
    grants: frozenset[str]
    worker: str | None
    schedule: str | None


def identifier(value):
    if not isinstance(value, str) or str(UUID(value)) != value or not UUID(value).int:
        raise ValueError
    return value


def resolve(config, user, rows):
    uid = identifier(user["id"])
    company = identifier(config["company"])
    if (
        not user.get("email_confirmed_at")
        or not isinstance(rows, list)
        or not any(
            row.get("user_id") == uid and row.get("company_id") == company
            for row in rows
        )
    ):
        return None
    entry = config["members"].get(uid)
    if not entry or entry.get("enabled") is not True:
        return None
    role = entry["role"]
    if role not in {"employee", "project_manager"}:
        return None
    grants = frozenset(config["roles"][role]) - frozenset(entry.get("deny", []))
    if not grants or not grants.issubset(TOOLS):
        return None
    worker = identifier(entry["worker"]) if PTO in grants else None
    if (
        worker
        and sum(m.get("worker") == worker for m in config["members"].values()) != 1
    ):
        return None
    schedule = identifier(entry["schedule"]) if PAY in grants else None
    return Access(uid, grants, worker, schedule)


async def authorize(header, transport=None):
    if not re.fullmatch(
        r"Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", header
    ):
        return None
    try:
        config = json.loads(CONFIG.read_text())
        if config.get("enabled") is not True:
            return None
        url = config["url"]
        if not re.fullmatch(r"https://[a-zA-Z0-9.-]+(:[0-9]+)?", url):
            return None
        async with httpx.AsyncClient(
            base_url=url,
            headers={"apikey": config["publishable_key"], "Authorization": header},
            trust_env=False,
            timeout=6,
            transport=transport,
        ) as client:
            profile = (await client.get("/auth/v1/user")).raise_for_status().json()
            rows = (
                (await client.post("/rest/v1/rpc/workspace_access", json={}))
                .raise_for_status()
                .json()
            )
        return resolve(config, profile, rows)
    except Exception:
        return None


PTO = "my_pto_balances"
PAY = "my_pay_schedule"
TOOLS = {
    PTO: "Read your own time-off hours by policy.",
    PAY: "Read the frequency and anchor dates of your assigned pay schedule.",
}


def project(access, name, data):
    from datetime import date

    if (
        name == PAY
        and access.schedule
        and data["uuid"] == access.schedule
        and data["active"] is True
    ):
        frequency = data["frequency"]
        if not re.fullmatch("[A-Za-z -]{1,40}", frequency):
            raise ValueError
        return dict(
            frequency=frequency,
            **{
                k: date.fromisoformat(data[k]).isoformat()
                for k in ("anchor_pay_date", "anchor_end_of_pay_period")
            },
        )
    if name != PTO or not access.worker or not isinstance(data, list):
        raise PermissionError
    output = []
    for row in data:
        if row["employee_uuid"] != access.worker:
            raise PermissionError
        item = {"policy": identifier(row["policy_uuid"])}
        for k in ("balance", "accrued", "used", "pending"):
            if k in row and re.fullmatch(r"-?\d+(\.\d+)?", str(row[k])):
                item[k] = str(row[k])
        if "balance" not in item:
            raise ValueError
        output.append(item)
    return output


async def lookup(access, name, args):
    if args or name not in access.grants:
        raise PermissionError
    if name == PAY and access.schedule:
        upstream, params = "get_pay_schedules", {"pay_schedule_uuid": access.schedule}
    elif name == PTO and access.worker:
        upstream, params = "get_time_off_balances", {"employee_uuids": access.worker}
    else:
        raise PermissionError
    import gusto

    async with gusto.session(employee=True) as (_, read):
        result = await read(upstream, params)
    if result.isError or len(result.content) != 1:
        raise ValueError
    return project(access, name, json.loads(result.content[0].text))


def server(access):
    app = Server("buildtrack-employee")

    @app.list_tools()
    async def tools():
        return [
            Tool(
                name=n,
                description=TOOLS[n],
                inputSchema={
                    "type": "object",
                    "properties": {},
                    "additionalProperties": False,
                },
            )
            for n in sorted(access.grants)
        ]

    @app.call_tool()
    async def invoke(name, arguments):
        try:
            result = await lookup(access, name, arguments)
            text = json.dumps(result)
            error = False
        except Exception:
            text = "Unavailable for this account"
            error = True
        audit.info(
            "employee=%s tool=%s error=%s",
            access.user,
            name if name in TOOLS else "denied",
            error,
        )
        return CallToolResult(
            isError=error, content=[TextContent(type="text", text=text)]
        )

    return app
