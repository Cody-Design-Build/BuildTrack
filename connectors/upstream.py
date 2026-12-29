import asyncio
import json
from contextlib import asynccontextmanager


@asynccontextmanager
async def connection(*options):
    async with asyncio.timeout(45):
        process = await asyncio.create_subprocess_exec(
            "codex",
            "app-server",
            *options,
            stdin=-1,
            stdout=-1,
            stderr=-3,
            limit=8 << 20,
        )

        async def rpc(method, **params):
            request = dict(jsonrpc="2.0", method=method, params=params)
            if method != "initialized":
                request["id"] = 1
            process.stdin.write(json.dumps(request).encode() + b"\n")
            await process.stdin.drain()
            if "id" not in request:
                return
            while True:
                reply = json.loads(await process.stdout.readline())
                if reply.get("id") == 1 and "method" not in reply:
                    if "error" in reply:
                        raise RuntimeError(reply["error"].get("code"))
                    return reply["result"]

        try:
            await rpc(
                "initialize",
                clientInfo=dict(name="buildtrack_gateway", version="1"),
                capabilities=dict(experimentalApi=True),
            )
            await rpc("initialized")
            yield rpc
        finally:
            if process.returncode is None:
                process.kill()
            await process.wait()
