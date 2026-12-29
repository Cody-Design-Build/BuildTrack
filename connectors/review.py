"""Owner terminal review. No MCP route can approve a proposal."""

import asyncio
import json
import sys
import time
import uuid

import inventory
import truss
from mcp.types import CallToolResult, TextContent


def validate(tools, args):
    inventory.validate(
        args, truss.MEMO_SCHEMA, format_checker=inventory.FormatChecker()
    )
    if not truss.enabled(tools, truss.UPDATE, "approval") or not truss.enabled(
        tools, truss.GET, "read"
    ):
        raise PermissionError
    payload = {"uid": args["uid"], "body": {"memo": args["memo"]}}
    inventory.check(tools[truss.UPDATE], truss.POLICY[truss.UPDATE], payload)
    return payload


async def snapshot(rpc, uid):
    result = await truss._invoke(rpc, truss.GET, {"uid": uid})
    if result.isError:
        raise RuntimeError("Payment lookup failed")
    data = json.loads(result.content[0].text)
    if data["uid"] != uid:
        raise ValueError("Wrong payment")
    return dict(
        uid=uid,
        payee=data["contact"]["name"],
        total=data["total"],
        status=data["status"],
        memo=data["memo"],
    )


async def stage(rpc, tools, args):
    validate(tools, args)
    before = await snapshot(rpc, args["uid"])
    for old in inventory.ROOT.iterdir():
        if (
            len(old.name) == 32
            and all(c in "0123456789abcdef" for c in old.name)
            and old.exists()
            and old.stat().st_mtime < time.time() - 900
        ):
            old.unlink(missing_ok=True)
    key = uuid.uuid4().hex
    with (inventory.ROOT / key).open("x") as f:
        json.dump(dict(before=before, args=args, expires=time.time() + 900), f)
    log(key, "staged")
    return CallToolResult(
        content=[
            TextContent(
                type="text",
                text=f"Pending owner approval for 15 minutes. No change made. Proposal {key}",
            )
        ]
    )


def log(key, event):
    with (inventory.ROOT / "review.log").open("a") as f:
        print(int(time.time()), key, event, file=f)


async def approve(key):
    path = inventory.ROOT / uuid.UUID(key).hex
    item = json.loads(path.read_text())
    if time.time() > item["expires"]:
        raise SystemExit("Expired")
    print(json.dumps(item, indent=2))
    if (
        not sys.stdin.isatty()
        or input("Type APPLY to save this memo only: ") != "APPLY"
    ):
        return
    async with truss.connection() as rpc:
        payload = validate(await truss.catalog(rpc), item["args"])
        if (
            await snapshot(rpc, payload["uid"]) != item["before"]
            or time.time() > item["expires"]
        ):
            raise SystemExit("Expired or payment changed")
        path.unlink()
        log(path.name, "attempt")
        result = await truss._invoke(rpc, truss.UPDATE, payload)
        ok = (
            not result.isError
            and (await snapshot(rpc, payload["uid"]))["memo"] == payload["body"]["memo"]
        )
        log(path.name, "verified" if ok else "unverified")
        print("Verified" if ok else "Unverified. Check Truss before retrying.")


if __name__ == "__main__":
    asyncio.run(approve(sys.argv[1]))
