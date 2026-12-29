import asyncio
import base64
import hashlib
import json
import secrets
import time
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlencode

import httpx
import inventory
from cryptography.fernet import Fernet
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from mcp.server import Server
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager
from paths import PERSONAL_DIR
from starlette.requests import Request
from starlette.responses import JSONResponse, RedirectResponse, Response

HOME = PERSONAL_DIR
BASE = "/api/connections"
APPS = {
    "truss": dict(
        name="Truss",
        url="https://api.foundation.trusspayments.com/v1/mcp",
        issuer="https://auth.foundation.trusspayments.com",
        authorize="https://app.trusspayments.com/oauth/authorize",
        token="https://auth.foundation.trusspayments.com/v1/oauth2/token",
        scope="company:read contacts:read payment_intent.inbound:read payment_intent.inbound:write payment_intent.outbound:read payment_intent.outbound:write purchases:read transactions:read wallets:read action_requests:read offline_access",
        check="getCompanyViaIntegration",
        policy=json.loads(Path(__file__).with_name("truss-policy.json").read_text()),
    )
}
locks = {}


def grants(cfg, uid, role):
    personal = cfg["members"].get(uid, {})
    return {
        key
        for key in APPS
        if personal.get(key, key in cfg["roles"].get(role, [])) is True
    }


async def identity(req, cfg):
    auth = req.headers.get("authorization", "")
    if not auth.startswith("Bearer ") or not cfg["origin"].startswith("https://"):
        raise PermissionError
    async with httpx.AsyncClient(
        base_url=cfg["origin"],
        trust_env=False,
        timeout=6,
        headers={"Authorization": auth, "apikey": cfg["key"]},
    ) as c:
        user = (await c.get("/auth/v1/user")).raise_for_status().json()
        if not user.get("email_confirmed_at"):
            raise PermissionError
        uid = user["id"]
        rows = (
            (
                await c.get(
                    "/rest/v1/company_members",
                    params={
                        "select": "role,user_id,company_id,workspace_enabled",
                        "user_id": "eq." + uid,
                        "company_id": "eq." + cfg["company"],
                    },
                )
            )
            .raise_for_status()
            .json()
        )
        (member,) = rows
        if (
            member["user_id"] != uid
            or member["company_id"] != cfg["company"]
            or not member["workspace_enabled"]
        ):
            raise PermissionError
        access = (
            (await c.post("/rest/v1/rpc/workspace_access", json={}))
            .raise_for_status()
            .json()
        )
        if not any(
            r["user_id"] == uid and r["company_id"] == cfg["company"] for r in access
        ):
            raise PermissionError
        return uid, grants(cfg, uid, member["role"])


def path(cfg, uid, key):
    return (
        HOME
        / hashlib.sha256(json.dumps([cfg["company"], uid, key]).encode()).hexdigest()
    )


def save(file, data):
    tmp = file.with_name(file.name + ".tmp")
    tmp.write_bytes(
        Fernet((HOME / "key").read_bytes()).encrypt(json.dumps(data).encode())
    )
    tmp.replace(file)


def load(file):
    return json.loads(Fernet((HOME / "key").read_bytes()).decrypt(file.read_bytes()))


def urls(cfg, key):
    root = cfg["origin"] + BASE
    return dict(client_id=root + "/" + key + ".json", redirect_uri=root + "/callback")


def start(cfg, uid, key):
    app = APPS[key]
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
    save(
        path(cfg, uid, key).with_suffix(".pending"),
        dict(state=state, verifier=verifier, expires=time.time() + 600),
    )
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
        .decode()
        .rstrip("=")
    )
    return (
        app["authorize"]
        + "?"
        + urlencode(
            dict(
                **urls(cfg, key),
                state=state,
                code_challenge=challenge,
                code_challenge_method="S256",
                response_type="code",
                scope=app["scope"],
                resource=app["url"],
            )
        )
    )


async def exchange(key, data):
    async with httpx.AsyncClient(trust_env=False, timeout=15) as client:
        r = await client.post(APPS[key]["token"], data=data)
        tokens = r.raise_for_status().json()
        return dict(
            access=tokens["access_token"],
            refresh=tokens.get("refresh_token", data.get("refresh_token")),
            expires=time.time() + int(tokens.get("expires_in", 3600)),
        )


@asynccontextmanager
async def session(key, access, cfg):
    app = APPS[key]
    async with (
        asyncio.timeout(35),
        httpx.AsyncClient(
            trust_env=False, headers={"Authorization": "Bearer " + access}
        ) as http,
    ):
        async with (
            streamable_http_client(app["url"], http_client=http) as (rx, tx, _),
            ClientSession(rx, tx) as client,
        ):
            await client.initialize()
            result = await client.call_tool(app["check"], {})
            if (
                result.isError
                or json.loads(result.content[0].text)["uid"] != cfg["companies"][key]
            ):
                raise PermissionError
            yield client


async def finish(cfg, uid, allowed, body):
    for key in allowed:
        file = path(cfg, uid, key)
        pending = file.with_suffix(".pending")
        if not pending.exists():
            continue
        item = load(pending)
        if not secrets.compare_digest(item["state"], body["state"]):
            continue
        pending.unlink()
        if time.time() > item["expires"]:
            raise PermissionError
        tokens = await exchange(
            key,
            dict(
                **urls(cfg, key),
                grant_type="authorization_code",
                code_verifier=item["verifier"],
                code=body["code"],
            ),
        )
        async with session(key, tokens["access"], cfg):
            pass
        save(file, tokens)
        return
    raise PermissionError


async def settings(cfg, uid, allowed, body):
    if body["company"] != cfg["company"]:
        raise PermissionError
    action = body["action"]
    if action == "finish":
        await finish(cfg, uid, allowed, body)
    elif action != "list":
        key = body["id"]
        if key not in allowed:
            raise PermissionError
        if action == "start":
            return dict(url=start(cfg, uid, key))
        if action != "disconnect":
            raise PermissionError
        file = path(cfg, uid, key)
        file.unlink(missing_ok=True)
        file.with_suffix(".pending").unlink(missing_ok=True)
    return [
        dict(id=k, name=APPS[k]["name"], connected=path(cfg, uid, k).exists())
        for k in sorted(allowed)
    ]


async def access_token(cfg, uid, key):
    file = path(cfg, uid, key)
    token = load(file)
    if time.time() + 90 >= token["expires"]:
        if not token["refresh"]:
            raise PermissionError
        token = await exchange(
            key,
            dict(
                client_id=urls(cfg, key)["client_id"],
                grant_type="refresh_token",
                refresh_token=token["refresh"],
            ),
        )
        save(file, token)
    return token["access"]


def personal_server(cfg, uid, allowed, *, reads=False):
    server = Server("personal-connections")
    routes = {}

    @server.list_tools()
    async def tools():
        output = []
        for key in allowed:
            if not path(cfg, uid, key).exists():
                continue
            async with session(key, await access_token(cfg, uid, key), cfg) as upstream:
                for t in (await upstream.list_tools()).tools:
                    if (
                        reads
                        and APPS[key]["policy"].get(t.name, {}).get("mode") != "read"
                    ):
                        continue
                    meta = t.model_dump(by_alias=True, exclude_none=True)
                    if (
                        t.name == "createActionRequestViaIntegration"
                        or not inventory.reviewed(
                            {t.name: meta}, APPS[key]["policy"], t.name
                        )
                    ):
                        continue
                    name = key + "_" + t.name.removesuffix("ViaIntegration")
                    routes[name] = (key, t.name)
                    output.append(t.model_copy(update={"name": name}))
        return output

    @server.call_tool()
    async def call(name, arguments):
        try:
            key, remote = routes[name]
            async with session(key, await access_token(cfg, uid, key), cfg) as upstream:
                return await upstream.call_tool(remote, arguments)
        except Exception:
            raise ValueError("Unavailable. Verify status before retrying.") from None

    return server


async def handle(req, cfg):
    url = req.scope["path"]
    if req.method == "GET" and url == BASE + "/callback":
        q = req.query_params
        if q.get("iss", APPS["truss"]["issuer"]) != APPS["truss"]["issuer"]:
            raise PermissionError
        fragment = urlencode(
            {
                "connection_state": q.get("state", ""),
                "connection_code": q.get("code", ""),
            }
        )
        return RedirectResponse(
            cfg["origin"] + "/settings?section=connections#" + fragment, 303
        )
    if req.method == "GET" and url == BASE + "/truss.json":
        u = urls(cfg, "truss")
        return JSONResponse(
            dict(
                client_id=u["client_id"],
                client_name="BuildTrack",
                redirect_uris=[u["redirect_uri"]],
                grant_types=["authorization_code", "refresh_token"],
                response_types=["code"],
                token_endpoint_auth_method="none",
            )
        )
    if (
        req.method != "POST"
        or url not in (BASE, BASE + "/mcp", BASE + "/reads")
        or req.headers.get("origin", cfg["origin"]) != cfg["origin"]
    ):
        raise PermissionError
    uid, allowed = await identity(req, cfg)
    if url == BASE:
        async with locks.setdefault(uid, asyncio.Lock()):
            return JSONResponse(await settings(cfg, uid, allowed, await req.json()))
    if (
        url == BASE + "/reads"
        and req.headers.get("x-buildtrack-company") != cfg["company"]
    ):
        raise PermissionError
    if not allowed:
        raise PermissionError
    manager = StreamableHTTPSessionManager(
        personal_server(cfg, uid, allowed, reads=url == BASE + "/reads"),
        stateless=True,
        json_response=True,
    )

    async def serve(scope, receive, send):
        async with locks.setdefault(uid, asyncio.Lock()), manager.run():
            await manager.handle_request(scope, receive, send)

    return serve


async def app(scope, receive, send):
    try:
        response = await handle(
            Request(scope, receive), json.loads((HOME / "settings.json").read_text())
        )
    except Exception:
        response = Response(status_code=403)
    if isinstance(response, Response):
        response.headers["Cache-Control"] = "no-store"
        response.headers["Referrer-Policy"] = "no-referrer"
    await response(scope, receive, send)
