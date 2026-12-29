import json
from pathlib import Path

import inventory
from mcp.types import CallToolResult, Tool
from upstream import connection

POLICY = json.loads(Path(__file__).with_name("truss-policy.json").read_text())
UPDATE = "updateOutboundPaymentIntentViaIntegration"
GET = "getOutboundPaymentIntentViaIntegration"
MEMO = "updatePaymentMemo"


async def catalog(rpc):
    status = await rpc("mcpServerStatus/list")
    tools = next(s for s in status["data"] if s["name"] == "truss")["tools"]
    inventory.record("truss", tools, POLICY)
    return tools


def enabled(tools, name, mode):
    rule = POLICY.get(name, {})
    return (
        name in tools
        and rule.get("mode") == mode
        and rule["hash"] == inventory.fingerprint(tools[name])
    )


MEMO_SCHEMA = {
    "type": "object",
    "properties": {
        "uid": {"type": "string", "format": "uuid"},
        "memo": {"type": "string", "minLength": 1, "maxLength": 500, "pattern": r"\S"},
    },
    "required": ["uid", "memo"],
    "additionalProperties": False,
}


async def discover(*, owner=False):
    async with connection() as rpc:
        tools = await catalog(rpc)
    result = [
        Tool(
            name=n,
            description=t.get("description"),
            inputSchema=t["inputSchema"] if owner else inventory.schema(t, POLICY[n]),
        )
        for n, t in tools.items()
        if (
            inventory.reviewed(tools, POLICY, n)
            if owner
            else n.startswith(("get", "list", "retrieve")) and enabled(tools, n, "read")
        )
    ]
    if enabled(tools, UPDATE, "approval") and enabled(tools, GET, "read"):
        result.append(
            Tool(
                name=MEMO,
                description="Stage an outbound payment private memo for separate owner review. Does not write to Truss.",
                inputSchema=MEMO_SCHEMA,
            )
        )
    return result


async def _invoke(rpc, name, args):
    thread = await rpc(
        "thread/start", ephemeral=True, approvalPolicy="never", sandbox="read-only"
    )
    result = await rpc(
        "mcpServer/tool/call",
        threadId=thread["thread"]["id"],
        server="truss",
        tool=name,
        arguments=args,
    )
    return CallToolResult(
        content=result["content"],
        isError=bool(result.get("isError")),
        structuredContent=result.get("structuredContent"),
    )


async def call(name, arguments, *, owner=False):
    if (
        not owner
        and name != MEMO
        and (
            not name.startswith(("get", "list", "retrieve"))
            or POLICY.get(name, {}).get("mode") != "read"
        )
    ):
        raise PermissionError
    async with connection() as rpc:
        tools = await catalog(rpc)
        if name == MEMO:
            import review

            return await review.stage(rpc, tools, arguments)
        if owner:
            inventory.validate(arguments, inventory.full_schema(tools, POLICY, name))
        else:
            inventory.check(tools[name], POLICY[name], arguments)
        return await _invoke(rpc, name, arguments)
