import json
from contextlib import asynccontextmanager
from pathlib import Path

import inventory
import upstream
from mcp.types import CallToolResult, TextContent, Tool
from paths import CONFIG_DIR

POLICY = json.loads(Path(__file__).with_name("gusto-policy.json").read_text())
IDENTITY = CONFIG_DIR / "gusto.json"
OPTIONS = ("-c", 'mcp_servers.gusto.url="https://mcp.api.gusto.com"')
TOKEN = "get_token_info"


def verify(info, expected, *, owner=False, schedules_only=False, stage=lambda _: None):
    stage("resources")
    (company,) = info["accessible_resources"]
    stage("scopes")
    scopes = set(info["scope"].split())
    required = {"companies:read", "pay_schedules:read"}
    if schedules_only:
        extra = scopes - required - {"public"}
        if extra:
            if extra == {"payrolls:read"}:
                stage("extra_payroll_read")
            elif all(scope.endswith(":read") for scope in extra):
                stage("extra_read")
            else:
                stage("extra_other")
            raise PermissionError
        if not required <= scopes:
            if not required & scopes:
                stage("missing_both")
            elif "companies:read" not in scopes:
                stage("missing_companies")
            else:
                stage("missing_schedules")
    else:
        required.add("payrolls:read")
    if not required <= scopes:
        raise PermissionError
    stage("admin")
    if not (
        info["resource_owner"]["type"] == "CompanyAdmin"
        and info["resource_owner"]["uuid"] == expected["owner"]
    ):
        raise PermissionError
    stage("company")
    if not (
        info["resource"]["type"] == company["resource_type"] == "Company"
        and company["uuid"] == info["resource"]["uuid"] == expected["company"]
        and ("name" not in expected or company["name"] == expected["name"])
        and (owner or all(s.endswith(":read") or s == "public" for s in scopes))
    ):
        raise PermissionError
    return company["uuid"]


def allowed(tools, n, owner=False):
    if owner:
        return inventory.reviewed(tools, POLICY, n)
    return (
        n in tools
        and n in POLICY
        and POLICY[n]["mode"] == "read"
        and n.startswith(("get_", "list_"))
        and inventory.fingerprint(tools[n]) == POLICY[n]["hash"]
    )


@asynccontextmanager
async def session(*, owner=False, employee=False):
    if employee and owner:
        raise PermissionError
    async with upstream.connection(*OPTIONS) as rpc:
        status = await rpc("mcpServerStatus/list")
        tools = next(s["tools"] for s in status["data"] if s["name"] == "gusto")
        inventory.record("gusto", tools, POLICY)
        inventory.check(tools[TOKEN], POLICY[TOKEN], {})
        thread = await rpc(
            "thread/start", ephemeral=True, approvalPolicy="never", sandbox="read-only"
        )

        async def invoke(n, args):
            result = await rpc(
                "mcpServer/tool/call",
                threadId=thread["thread"]["id"],
                server="gusto",
                tool=n,
                arguments=args,
            )
            if result.get("isError") and (not owner or n == TOKEN):
                raise RuntimeError("Gusto read failed")
            return CallToolResult(
                content=result["content"],
                isError=bool(result.get("isError")),
                structuredContent=result.get("structuredContent"),
            )

        token = await invoke(TOKEN, {})
        company = verify(
            json.loads(token.content[0].text),
            json.loads(IDENTITY.read_text()),
            owner=owner or employee,
        )

        async def read(n, args):
            if employee:
                field = {
                    "get_time_off_balances": "employee_uuids",
                    "get_pay_schedules": "pay_schedule_uuid",
                }.get(n)
                if (
                    not field
                    or set(args) != {field}
                    or not args[field]
                    or "," in args[field]
                ):
                    raise PermissionError
            if not allowed(tools, n, owner):
                raise PermissionError
            if owner:
                if args.get("company_uuid", company) != company or any(
                    x != company for x in args.get("company_uuids", [])
                ):
                    raise PermissionError
            else:
                inventory.check(tools[n], POLICY[n], args)
            if "company_uuid" in tools[n]["inputSchema"]["properties"]:
                args = dict(args, company_uuid=company)
            if owner:
                inventory.validate(args, inventory.full_schema(tools, POLICY, n))
            return await invoke(n, args)

        yield tools, read


REPORTS = {
    "upcoming_payroll": (
        "Read next pay dates for one schedule. Report a submission deadline only if supplied.",
        {"pay_schedule_uuid": "get_pay_schedules"},
    ),
    "payroll_comparison": (
        "Compare two selected runs. Returns payroll details for both. Compare like periods and disclose missing pages.",
        {"current": "get_payroll", "previous": "get_payroll"},
    ),
    "payroll_readiness": (
        "Review a run and its blockers for missing hours, overtime and reimbursements. Does not certify readiness.",
        {"payroll_uuid": "get_payroll", "blockers": "list_payroll_blockers"},
    ),
}


def report_schema(name):
    keys = [k for k in REPORTS[name][1] if k != "blockers"]
    return dict(
        type="object",
        properties={k: dict(type="string", format="uuid") for k in keys},
        required=keys,
        additionalProperties=False,
    )


async def discover(*, owner=False):
    async with session(owner=owner) as (tools, read):
        result = [
            Tool(
                name=n,
                description=t.get("description"),
                inputSchema=t["inputSchema"]
                if owner
                else inventory.schema(t, POLICY[n]),
            )
            for n, t in tools.items()
            if allowed(tools, n, owner)
        ]
        for n, (description, deps) in REPORTS.items():
            if all(allowed(tools, d) for d in deps.values()):
                result.append(
                    Tool(name=n, description=description, inputSchema=report_schema(n))
                )
        return result


async def report(name, arguments, read):
    inventory.validate(
        arguments, report_schema(name), format_checker=inventory.FormatChecker()
    )
    if name == "payroll_comparison" and arguments["current"] == arguments["previous"]:
        raise ValueError
    content = []
    for label, n in REPORTS[name][1].items():
        key = "pay_schedule_uuid" if n == "get_pay_schedules" else "payroll_uuid"
        value = arguments["payroll_uuid" if label == "blockers" else label]
        result = await read(n, {key: value})
        if result.isError:
            return result
        content.extend([TextContent(type="text", text=label), *result.content])
    return CallToolResult(content=content)


async def call(name, arguments, *, owner=False):
    if not owner and name not in REPORTS and POLICY.get(name, {}).get("mode") != "read":
        raise PermissionError
    async with session(owner=owner) as (_, read):
        if name in REPORTS:
            return await report(name, arguments, read)
        return await read(name, arguments)
