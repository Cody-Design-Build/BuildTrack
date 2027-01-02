import asyncio
import base64
import hashlib
import json
import logging
import os
import secrets
import psycopg
import tempfile
import time
from contextlib import asynccontextmanager
from contextvars import ContextVar
from pathlib import Path
from urllib.parse import urlencode

import httpx
from cryptography.fernet import Fernet, InvalidToken
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from mcp.server import Server
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager
from mcp.types import TextContent
from starlette.requests import Request
from starlette.responses import JSONResponse, RedirectResponse, Response

import plaid_feed
import workspace_edits
import workspace_drive
import workspace_calendar
import workspace_contacts
import gmail
import gmail_modify
import dropbox_files
import gusto
import inventory
from paths import PERSONAL_DIR

WORKSPACE_EDIT_SCOPE = (
    "openid https://www.googleapis.com/auth/userinfo.email "
    "https://www.googleapis.com/auth/drive "
    "https://www.googleapis.com/auth/calendar.readonly "
    "https://www.googleapis.com/auth/calendar.events "
    "https://www.googleapis.com/auth/contacts"
)
HOME = PERSONAL_DIR
BASE = "/api/connections"
WORKSPACE_TOOLS = {
    tool.name: (tool, module)
    for module in (workspace_drive, workspace_calendar, workspace_contacts)
    for tool in module.TOOLS
}
APPS = {
    "workspace": dict(
        name="Google Workspace",
        authorize="https://accounts.google.com/o/oauth2/v2/auth",
        token="https://oauth2.googleapis.com/token",
        scope="openid https://www.googleapis.com/auth/userinfo.email "
              "https://www.googleapis.com/auth/drive.readonly "
              "https://www.googleapis.com/auth/calendar.readonly "
              "https://www.googleapis.com/auth/contacts.readonly",
    ),
    "dropbox": dict(
        name="Dropbox",
        authorize="https://www.dropbox.com/oauth2/authorize",
        token="https://api.dropboxapi.com/oauth2/token",
        scope=dropbox_files.SCOPE,
    ),
    "gmail": dict(
        name="Gmail",
        authorize="https://accounts.google.com/o/oauth2/v2/auth",
        token="https://oauth2.googleapis.com/token",
        scope=gmail_modify.SCOPE,
    ),
    "gusto": dict(
        name="Gusto",
        url="https://mcp.api.gusto.com/",
        authorize="https://mcp.api.gusto.com/oauth/authorize",
        token="https://mcp.api.gusto.com/oauth/token",
        scope="companies:read pay_schedules:read",
        policy=gusto.POLICY,
    ),
    "truss": dict(
        name="Truss",
        url="https://api.foundation.trusspayments.com/v1/mcp",
        issuer="https://auth.foundation.trusspayments.com",
        authorize="https://app.trusspayments.com/oauth/authorize",
        token="https://auth.foundation.trusspayments.com/v1/oauth2/token",
        scope="company:read contacts:read payment_intent.inbound:read payment_intent.inbound:write payment_intent.outbound:read payment_intent.outbound:write purchases:read transactions:read wallets:read action_requests:read offline_access",
        check="getCompanyViaIntegration",
        policy=json.loads(Path(__file__).with_name("truss-policy.json").read_text()),
    ),
}
locks = {}


def configured(cfg, key):
    if key == "truss":
        return bool(cfg.get("companies", {}).get(key))
    if key == "gusto" and not (
        cfg.get("companies", {}).get(key) and cfg.get(key, {}).get("admins")
    ):
        return False
    return bool(cfg.get(key, {}).get("client_id") and cfg[key].get("client_secret"))


def gusto_owner(cfg, uid, role):
    mapping = cfg.get("gusto", {}).get("admins", {})
    return role == "owner" and len(mapping) == 1 and bool(mapping.get(uid))


def bank_feed(cfg):
    environment = cfg["plaid_environment"]
    if environment not in ("sandbox", "production"):
        return {"unavailable": True}
    try:
        summary = plaid_feed.status(
            HOME / "plaid" / "feed.json", environment == "production", cfg["company"]
        )
        return {"environment": environment, "items": summary["items"]}
    except (OSError, ValueError, KeyError, TypeError, psycopg.Error):
        return {"unavailable": True}


def manage(cfg, role, body, uid=None):
    if role not in ("owner", "admin") or body["company"] != cfg["company"]:
        raise PermissionError
    if body["action"] == "grant":
        target, subject, key, value = (
            body[k] for k in ("target", "subject", "id", "value")
        )
        if key not in APPS or not configured(cfg, key) or not isinstance(subject, str):
            raise PermissionError
        if key == "gusto" and (
            not gusto_owner(cfg, uid, role) or target != "members" or subject != uid
        ):
            raise PermissionError
        if value is not None and type(value) is not bool:
            raise PermissionError
        if (
            target == "roles"
            and subject in ("owner", "admin", "member")
            and value is not None
        ):
            entries = set(cfg["roles"].get(subject, []))
            (entries.add if value else entries.discard)(key)
            cfg["roles"][subject] = sorted(entries)
        elif target == "members" and subject:
            entries = cfg["members"].setdefault(subject, {})
            if value is None:
                entries.pop(key, None)
            else:
                entries[key] = value
        else:
            raise PermissionError
        with tempfile.NamedTemporaryFile("w", dir=HOME, delete=False) as f:
            json.dump(cfg, f, indent=2)
        Path(f.name).replace(HOME / "settings.json")
    return dict(
        roles=cfg["roles"],
        members=cfg["members"],
        apps=[
            dict(id=k, name=a["name"], ready=configured(cfg, k),
                 **({"ownerId": uid} if k == "gusto" else {}))
            for k, a in APPS.items()
            if k != "gusto" or gusto_owner(cfg, uid, role)
        ],
    )


def grants(cfg, uid, role):
    personal = cfg["members"].get(uid, {})
    return {
        key
        for key in APPS
        if configured(cfg, key)
        and (
            (gusto_owner(cfg, uid, role) and personal.get(key) is True)
            if key == "gusto"
            else personal.get(key, key in cfg["roles"].get(role, [])) is True
        )
    }


def workspace_client(req, cfg):
    auth = req.headers.get("authorization", "")
    if not auth.startswith("Bearer ") or not cfg["origin"].startswith("https://"):
        raise PermissionError
    return httpx.AsyncClient(
        base_url=cfg["origin"],
        trust_env=False,
        timeout=6,
        headers={"Authorization": auth, "apikey": cfg["key"]},
    )


async def identity(req, cfg):
    async with workspace_client(req, cfg) as c:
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
            scoped = (await c.post("/rest/v1/rpc/restricted_workspace_access", json={})).raise_for_status().json()
            (grant,) = [row for row in scoped if row["user_id"] == uid
                        and row["company_id"] == cfg["company"]]
            if grant.get("connections") is not True:
                raise PermissionError
            if req.url.path != BASE and grant.get("provider_tools") is not True:
                raise PermissionError
            # Governance role still determines provider defaults, never management rights.
            req.state.role = "member"
            return uid, grants(cfg, uid, member["role"])
        req.state.role = member["role"]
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


def connection_status(file):
    try:
        if not file.exists():
            return "disconnected"
        return "paused" if load(file).get("paused") else "connected"
    except (InvalidToken, OSError, ValueError, AttributeError):
        return "unavailable"


async def team_status(client, cfg, role, uid=None):
    if role not in ("owner", "admin"):
        raise PermissionError
    response = await client.get("/rest/v1/company_members", params={
        "select": "user_id,company_id,workspace_enabled,role",
        "company_id": "eq." + cfg["company"],
        "workspace_enabled": "eq.true",
    })
    return {
        row["user_id"]: {
            key: connection_status(path(cfg, row["user_id"], key))
            for key in APPS
            if key != "gusto" or (row["user_id"] == uid and gusto_owner(cfg, uid, role))
        }
        for row in response.raise_for_status().json()
        if row["company_id"] == cfg["company"] and row["workspace_enabled"]
    }


def urls(cfg, key):
    root = cfg["origin"] + BASE
    if key != "truss":
        return dict(
            client_id=cfg[key]["client_id"], redirect_uri=root + "/" + key + "/callback"
        )
    return dict(client_id=root + "/" + key + ".json", redirect_uri=root + "/callback")


def gmail_review_key():
    key = os.environ.get("BUILDTRACK_GMAIL_REVIEW_KEY", "")
    if 32 <= len(key) <= 128 and key.isascii() and key.isprintable() and " " not in key:
        return key
    return None


def start(cfg, uid, key, *, edit=False):
    if edit and (key != "workspace" or not gmail_review_key()):
        raise PermissionError
    app = APPS[key]
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
    save(
        path(cfg, uid, key).with_suffix(".pending"),
        dict(state=state, verifier=verifier, expires=time.time() + 600, edit=edit),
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
                scope=WORKSPACE_EDIT_SCOPE if edit else (
                    gmail.READ_SCOPE if key == "gmail" and not gmail_review_key() else app["scope"]
                ),
                **(
                    dict(access_type="offline", prompt="consent select_account")
                    if key in ("gmail", "workspace")
                    else dict(token_access_type="offline") if key == "dropbox"
                    else dict(resource=app["url"])
                ),
            )
        )
    )


async def exchange(key, data, cfg):
    if key != "truss":
        data["client_secret"] = cfg[key]["client_secret"]
    async with httpx.AsyncClient(trust_env=False, timeout=15) as client:
        r = await client.post(APPS[key]["token"], data=data)
        tokens = r.raise_for_status().json()
        if key == "dropbox" and (data.get("grant_type") == "authorization_code" or "scope" in tokens):
            if set(tokens.get("scope", "").split()) != set(dropbox_files.SCOPE.split()):
                raise PermissionError
        extra = {}
        if key == "workspace":
            scopes = set(tokens.get("scope", "").split())
            if scopes not in (set(APPS[key]["scope"].split()), set(WORKSPACE_EDIT_SCOPE.split())):
                raise PermissionError
            extra["edit"] = scopes == set(WORKSPACE_EDIT_SCOPE.split())
        if key == "gmail":
            scopes = set(tokens.get("scope", "").split())
            if scopes not in ({gmail.READ_SCOPE}, set(gmail.SCOPE.split()), {gmail_modify.SCOPE}):
                raise PermissionError
            if data.get("grant_type") == "authorization_code":
                requested = gmail_modify.SCOPE if gmail_review_key() else gmail.READ_SCOPE
                if scopes != set(requested.split()):
                    raise PermissionError
            extra["compose"] = scopes != {gmail.READ_SCOPE}
            extra["modify"] = scopes == {gmail_modify.SCOPE}
        return dict(
            **extra,
            access=tokens["access_token"],
            refresh=tokens.get("refresh_token", data.get("refresh_token")),
            expires=time.time() + int(tokens.get("expires_in", 3600)),
        )


@asynccontextmanager
async def session(key, access, cfg, uid=None):
    app = APPS[key]
    async with (
        asyncio.timeout(35),
        httpx.AsyncClient(
            trust_env=False, headers={"Authorization": "Bearer " + access}
        ) as http,
        streamable_http_client(app["url"], http_client=http) as (rx, tx, _),
        ClientSession(rx, tx) as client,
    ):
        await client.initialize()
        if key == "gusto":
            _gusto_stage.set("token_info")
            result = await client.call_tool(gusto.TOKEN, {})
            if result.isError:
                raise PermissionError
            _gusto_stage.set("token_format")
            gusto.verify(
                json.loads(result.content[0].text),
                dict(owner=cfg[key]["admins"][uid], company=cfg["companies"][key]),
                personal_owner=True,
                stage=_gusto_stage.set,
            )
            yield client
            return
        result = await client.call_tool(app["check"], {})
        if (
            result.isError
            or json.loads(result.content[0].text)["uid"] != cfg["companies"][key]
        ):
            raise PermissionError
        yield client


async def workspace_profile(http):
    response = await http.get("https://openidconnect.googleapis.com/v1/userinfo")
    user = response.raise_for_status().json()
    if user.get("email_verified") is not True or not user.get("sub") or not user.get("email"):
        raise PermissionError
    return user["sub"], user["email"]


_gusto_stage = ContextVar("gusto_stage", default="state")


async def finish(cfg, uid, allowed, body):
    if body.get("provider") != "gusto":
        return await _finish(cfg, uid, allowed, body)
    marker = _gusto_stage.set("state")
    try:
        await _finish(cfg, uid, allowed, body)
    except Exception as error:
        # OAuth errors can contain credentials, URLs and account details.
        status = error.response.status_code if isinstance(error, httpx.HTTPStatusError) else "-"
        logging.getLogger(__name__).warning(
            "gusto_connect stage=%s status=%s", _gusto_stage.get(), status
        )
        raise
    finally:
        _gusto_stage.reset(marker)


async def _finish(cfg, uid, allowed, body):
    for key in allowed:
        file = path(cfg, uid, key)
        pending = file.with_suffix(".pending")
        if not pending.exists():
            continue
        item = load(pending)
        if not secrets.compare_digest(item["state"], body["state"]):
            continue
        if body.get("provider", "truss") != key:
            raise PermissionError
        pending.unlink()
        if time.time() > item["expires"]:
            raise PermissionError
        if key == "gusto":
            _gusto_stage.set("exchange")
        tokens = await exchange(
            key,
            dict(
                **urls(cfg, key),
                grant_type="authorization_code",
                code_verifier=item["verifier"],
                code=body["code"],
            ),
            cfg,
        )
        if key == "dropbox":
            if not tokens["refresh"]:
                raise PermissionError
            async with httpx.AsyncClient(trust_env=False, headers={"Authorization": "Bearer " + tokens["access"]}) as http:
                tokens["account_id"], tokens["account"], _ = await dropbox_files.profile(http)
        elif key in ("gmail", "workspace"):
            async with httpx.AsyncClient(
                trust_env=False, headers={"Authorization": "Bearer " + tokens["access"]}
            ) as http:
                if key == "workspace":
                    if tokens["edit"] != item.get("edit", False):
                        raise PermissionError
                    tokens["account_id"], tokens["account"] = await workspace_profile(http)
                else:
                    tokens["account"] = await gmail.profile(http)
            if not tokens["refresh"]:
                raise PermissionError
        else:
            if key == "gusto":
                _gusto_stage.set("mcp_init")
            async with session(key, tokens["access"], cfg, uid):
                pass
        if key == "gusto":
            _gusto_stage.set("save")
        tokens["connection_id"] = secrets.token_hex(16)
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
        if key not in APPS or (key not in allowed and action != "disconnect"):
            raise PermissionError
        if action == "browse" and key == "dropbox":
            return await dropbox_files.read(await access_token(cfg, uid, key),
                                            load(path(cfg, uid, key))["account_id"], body["args"])
        if action == "start":
            return dict(url=start(cfg, uid, key, edit=body.get("edit") is True))
        if action in ("pause", "resume"):
            file = path(cfg, uid, key)
            save(file, {**load(file), "paused": action == "pause"})
            body = {**body, "action": "list"}
            return await settings(cfg, uid, allowed, body)
        if action != "disconnect":
            raise PermissionError
        file = path(cfg, uid, key)
        file.unlink(missing_ok=True)
        file.with_suffix(".pending").unlink(missing_ok=True)
    items = []
    for k in sorted(APPS):
        file = path(cfg, uid, k)
        if k not in allowed and not file.exists():
            continue
        token = load(file) if file.exists() else {}
        items.append(
            dict(
                id=k,
                name=APPS[k]["name"],
                connected=file.exists(),
                disabled=k not in allowed,
                paused=token.get("paused", False),
                account=token.get("account"),
                **({"edit": bool(token.get("edit"))} if k == "workspace" and gmail_review_key() else {}),
                **({"compose": bool(token.get("compose")), "modify": bool(token.get("modify"))}
                   if k == "gmail" and gmail_review_key() else {}),
            )
        )
    return items


async def access_token(cfg, uid, key):
    file = path(cfg, uid, key)
    token = load(file)
    if token.get("paused"):
        raise PermissionError
    if time.time() + 90 >= token["expires"]:
        if not token["refresh"]:
            raise PermissionError
        renewed = await exchange(
            key,
            dict(
                client_id=urls(cfg, key)["client_id"],
                grant_type="refresh_token",
                refresh_token=token["refresh"],
            ),
            cfg,
        )
        if key == "workspace" and renewed.get("edit", False) != token.get("edit", False):
            raise PermissionError
        token.update(renewed)
        save(file, token)
    return token["access"]


async def remote_catalog(upstream, key):
    tools = (await upstream.list_tools()).tools
    if key == "gusto":
        # Strip provider progress text before both policy checks and publication.
        for tool in tools:
            annotations = tool.annotations
            if annotations and annotations.model_extra:
                annotations.model_extra.pop("loadingMessage", None)
    return tools


def personal_server(cfg, uid, allowed, *, reads=False, reviewed=False, expected=None):
    server = Server("personal-connections")
    routes = {}

    @server.list_tools()
    async def tools():
        output = []
        for key in allowed:
            if not path(cfg, uid, key).exists():
                continue
            token = load(path(cfg, uid, key))
            if token.get("paused"):
                continue
            # Rotate on reconnect, keep the same opaque ID across token refreshes.
            binding = {}
            if (reads or (reviewed and key in ("gmail", "workspace"))) and key in ("gmail", "truss", "workspace") and token.get("connection_id"):
                binding = {"meta": {"buildtrack/connection": token["connection_id"]}}
            if key == "gusto" and reviewed:
                if not token.get("connection_id"):
                    continue
                binding = {"meta": {"buildtrack/connection": token["connection_id"]}}
            if key == "workspace":
                if reviewed and not reads and token.get("edit") and binding:
                    for tool in workspace_edits.tools(token["connection_id"]):
                        routes[tool.name] = (key, tool.name)
                        output.append(tool)
                for tool, _ in WORKSPACE_TOOLS.values():
                    routes[tool.name] = (key, tool.name)
                    output.append(tool.model_copy(update=binding))
                continue
            if key in ("gmail", "dropbox"):
                for tool in (gmail.TOOLS if key == "gmail" else dropbox_files.TOOLS):
                    routes[tool.name] = (key, tool.name)
                    output.append(tool.model_copy(update=binding))
                if key == "gmail" and reviewed and not reads and token.get("compose") and binding:
                    for tool in gmail.WRITES + (gmail_modify.TOOLS if token.get("modify") else []):
                        routes[tool.name] = (key, tool.name)
                        output.append(tool.model_copy(update=binding))
                continue
            try:
                async with session(
                    key, await access_token(cfg, uid, key), cfg, uid
                ) as upstream:
                    remote_tools = await remote_catalog(upstream, key)
            except (httpx.HTTPError, PermissionError, TimeoutError, ExceptionGroup):
                # An expired provider must not hide unrelated accounts.
                continue
            for t in remote_tools:
                if key == "gusto" and not reviewed and t.name != "get_pay_schedules":
                    continue
                if reads and APPS[key]["policy"].get(t.name, {}).get("mode") != "read":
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
                output.append(t.model_copy(update={"name": name, **binding}))
        return output

    @server.call_tool()
    async def call(name, arguments):
        try:
            key, remote = routes[name]
            if key == "workspace":
                access = await access_token(cfg, uid, key)
                token = load(path(cfg, uid, key))
                async with httpx.AsyncClient(
                    trust_env=False, timeout=15, headers={"Authorization": "Bearer " + access}
                ) as http:
                    if await workspace_profile(http) != (token["account_id"], token["account"]):
                        raise PermissionError
                    if remote in WORKSPACE_TOOLS:
                        _, module = WORKSPACE_TOOLS[remote]
                        result = await module.read(http, remote, arguments)
                    else:
                        if (not reviewed or reads or not token.get("edit") or not expected
                                or token.get("connection_id") != expected):
                            raise PermissionError
                        result = await workspace_edits.run(http, token["account"], expected, remote, arguments)
                return [TextContent(type="text", text=json.dumps(result, ensure_ascii=False))]
            if key == "dropbox":
                result = await dropbox_files.read(await access_token(cfg, uid, key),
                                                  load(path(cfg, uid, key))["account_id"], arguments)
                return [TextContent(type="text", text=json.dumps(result, ensure_ascii=False))]
            if key == "gmail":
                access = await access_token(cfg, uid, key)
                token = load(path(cfg, uid, key))
                modifying = remote in {tool.name for tool in gmail_modify.TOOLS}
                if modifying and not token.get("modify"):
                    raise PermissionError
                writing = modifying or remote in {tool.name for tool in gmail.WRITES}
                if writing and (not reviewed or reads or not token.get("compose")
                                or not expected or expected != token.get("connection_id")):
                    raise PermissionError
                action = gmail.write if writing else gmail.read
                if modifying:
                    action = gmail_modify.run
                result = await action(access, token["account"], remote, arguments)
                return [
                    TextContent(
                        type="text", text=json.dumps(result, ensure_ascii=False)
                    )
                ]
            if key == "gusto":
                if reviewed:
                    if not expected or load(path(cfg, uid, key)).get("connection_id") != expected:
                        raise PermissionError
                elif remote != "get_pay_schedules":
                    raise PermissionError
                company = cfg["companies"]["gusto"]
                if arguments.get("company_uuid", company) != company or any(
                    value != company for value in arguments.get("company_uuids", [])
                ):
                    raise PermissionError
            async with session(
                key, await access_token(cfg, uid, key), cfg, uid
            ) as upstream:
                if key == "gusto":
                    catalog = {t.name: t.model_dump(by_alias=True, exclude_none=True)
                               for t in await remote_catalog(upstream, key)}
                    schema = inventory.full_schema(catalog, gusto.POLICY, remote)
                    if "company_uuid" in schema.get("properties", {}):
                        arguments = dict(arguments, company_uuid=company)
                    inventory.validate(arguments, schema, format_checker=inventory.FormatChecker())
                return await upstream.call_tool(remote, arguments)
        except Exception:
            raise ValueError("Unavailable. Verify status before retrying.") from None

    return server


async def banking(req, cfg, body):
    # This single-purpose decision cannot grant personal or Agent access.
    if body["company"] != cfg["company"]:
        raise PermissionError
    environment = cfg.get("plaid_environment")
    if environment not in ("sandbox", "production"):
        return Response(status_code=503)
    async with workspace_client(req, cfg) as client:
        response = await client.post("/rest/v1/rpc/banking_access", json={"company": cfg["company"]})
        access = response.raise_for_status().json()
    if access not in ("reader", "owner"):
        raise PermissionError
    if body["action"] == "banking_access":
        return JSONResponse({"access": access})
    try:
        page = await asyncio.to_thread(
            plaid_feed.register, HOME / "plaid" / "feed.json", environment == "production",
            cfg["company"], body.get("cursor"),
        )
        return JSONResponse({**page, "access": access})
    except (OSError, ValueError, KeyError, TypeError, psycopg.Error):
        return Response(status_code=503)


async def handle(req, cfg):
    url = req.scope["path"]
    if req.method == "GET" and url in (
        BASE + "/callback",
        BASE + "/gmail/callback",
        BASE + "/workspace/callback",
        BASE + "/dropbox/callback",
        BASE + "/gusto/callback",
    ):
        provider = "truss" if url == BASE + "/callback" else url.split("/")[-2]
        q = req.query_params
        issuer = {
            "truss": APPS["truss"]["issuer"],
            "gmail": "https://accounts.google.com",
            "workspace": "https://accounts.google.com",
            "dropbox": "https://www.dropbox.com",
            "gusto": "https://mcp.api.gusto.com",
        }[provider]
        if provider == "gusto" and (q.get("iss", issuer) != issuer or not q.get("code") or not q.get("state")):
            logging.getLogger(__name__).warning("gusto_connect stage=callback")
        if q.get("iss", issuer) != issuer:
            raise PermissionError
        fragment = urlencode(
            {
                **({"provider": provider} if provider != "truss" else {}),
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
        or url not in (BASE, BASE + "/mcp", BASE + "/reads", BASE + "/gusto")
        or req.headers.get("origin", cfg["origin"]) != cfg["origin"]
    ):
        raise PermissionError
    if url == BASE:
        body = await req.json()
        if body["action"] in ("banking", "banking_access"):
            return await banking(req, cfg, body)
    uid, allowed = await identity(req, cfg)
    if url == BASE:
        async with locks.setdefault(uid, asyncio.Lock()):
            if body["action"] == "statuses":
                if body["company"] != cfg["company"]:
                    raise PermissionError
                async with workspace_client(req, cfg) as client:
                    return JSONResponse(await team_status(client, cfg, req.state.role, uid))
            if body["action"] in ("admin", "grant"):
                latest = json.loads((HOME / "settings.json").read_text())
                if latest["company"] != cfg["company"]:
                    raise PermissionError
                policy = manage(latest, req.state.role, body, uid)
                # A company feed is never a personal grant or an Agent tool.
                if req.state.role == "owner" and "plaid_environment" in latest:
                    policy["plaid"] = await asyncio.to_thread(bank_feed, latest)
                return JSONResponse(policy)
            return JSONResponse(await settings(cfg, uid, allowed, body))
    isolated = url == BASE + "/gusto"
    allowed = allowed & {"gusto"} if isolated else allowed - {"gusto"}
    if (isolated or url == BASE + "/reads") and req.headers.get(
        "x-buildtrack-company"
    ) != cfg["company"]:
        raise PermissionError
    if not allowed:
        raise PermissionError
    key = gmail_review_key()
    reviewed = (
        url in (BASE + "/mcp", BASE + "/gusto")
        and req.headers.get("x-buildtrack-company") == cfg["company"]
        and key is not None
        and secrets.compare_digest(key.encode(), req.headers.get("x-buildtrack-gmail-review", "").encode())
    )
    expected = req.headers.get("x-buildtrack-connection")
    manager = StreamableHTTPSessionManager(
        personal_server(cfg, uid, allowed, reads=(isolated and not reviewed) or url == BASE + "/reads",
                        reviewed=reviewed, expected=expected),
        stateless=True,
        json_response=True,
    )

    async def serve(scope, receive, send):
        async with locks.setdefault(uid, asyncio.Lock()), manager.run():
            if expected and not any(
                path(cfg, uid, key).exists()
                and load(path(cfg, uid, key)).get("connection_id") == expected
                for key in allowed
            ):
                return await Response(status_code=403)(scope, receive, send)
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
