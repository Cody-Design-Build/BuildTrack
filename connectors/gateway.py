import asyncio
import functools
import json
import logging
import os
import re
import secrets

import employees
import gusto
import truss
import uvicorn
from mcp.server import Server
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager
from mcp.types import CallToolResult, TextContent
from paths import CONFIG_DIR
from starlette.requests import Request
from starlette.responses import Response

MODULES = {"truss": truss, "gusto": gusto}
CLIENTS = CONFIG_DIR / "clients.json"
audit = logging.getLogger("uvicorn.error")
slots = asyncio.Semaphore(4)


def authenticate(header, clients):
    for name, config in clients.items():
        token = config["token"]
        if len(token) >= 40 and secrets.compare_digest(
            header, b"Bearer " + token.encode()
        ):
            return (
                name,
                tuple(config["modules"]),
                bool(name)
                and name == os.environ.get("BUILDTRACK_OWNER_CLIENT")
                and config.get("role") == "owner",
            )
    return None


def create_server(client, modules, owner=False):
    server = Server("buildtrack-connectors")
    routes = {}

    @server.list_tools()
    async def tools():
        output = []
        for prefix in modules:
            module = MODULES[prefix]
            try:
                catalog = await module.discover(owner=owner)
            except Exception:
                audit.warning("discovery failed module=%s", prefix)
                continue
            for tool in catalog:
                suffix = re.sub(
                    r"(?<!^)(?=[A-Z])", "_", tool.name.removesuffix("ViaIntegration")
                ).lower()
                public = prefix + "_" + suffix
                routes[public] = (module, tool.name)
                output.append(tool.model_copy(update={"name": public}))
        return output

    @server.call_tool()
    async def invoke(name, arguments):
        if name not in routes:
            raise ValueError("Unavailable tool")
        module, remote = routes[name]
        try:
            result = await module.call(remote, arguments, owner=owner)
        except Exception:
            result = CallToolResult(
                isError=True,
                content=[
                    TextContent(
                        type="text",
                        text="Request failed. Check upstream status before retrying any write.",
                    )
                ],
            )
        audit.info("client=%s tool=%s error=%s", client, name, result.isError)
        return result

    return server


@functools.lru_cache(maxsize=64)
def server_for(client, modules, owner=False):
    return create_server(client, modules, owner)


async def app(scope, receive, send):
    request = Request(scope, receive)
    if scope["path"] not in {"/mcp", "/employee/mcp"} or "origin" in request.headers:
        return await Response(status_code=403)(scope, receive, send)
    header = request.headers.get("authorization", "")
    if scope["path"] == "/employee/mcp":
        access = await employees.authorize(header)
        server = employees.server(access) if access else None
    else:
        auth = authenticate(header.encode(), json.loads(CLIENTS.read_text()))
        server = server_for(*auth) if auth else None
    if server is None:
        return await Response(status_code=401)(scope, receive, send)
    manager = StreamableHTTPSessionManager(server, stateless=True, json_response=True)
    async with slots, manager.run():
        await manager.handle_request(scope, receive, send)


if __name__ == "__main__":
    uvicorn.run(
        app,
        host="127.0.0.1",
        port=18472,
        lifespan="off",
        access_log=False,
        proxy_headers=False,
    )
