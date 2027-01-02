import json
import tempfile
import unittest
from contextlib import asynccontextmanager
from pathlib import Path
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlsplit

import httpx

import personal as p


class Connections(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.cfg = dict(
            origin="https://example.test",
            company="one",
            companies={"truss": "company"},
            roles={"admin": ["truss", "gusto"]},
            members={"a": {"truss": True}, "b": {"truss": False}},
        )
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(p, "HOME", root))
        (root / "key").write_bytes(p.Fernet.generate_key())
        (root / "settings.json").write_text(json.dumps(self.cfg))

    def test_unconfigured_install_has_no_provider_access(self):
        guide = Path(__file__).with_name("README.md").read_text()
        cfg = json.loads(guide.split("```json", 1)[1].split("```", 1)[0])
        for field in ("companies", "roles", "members"):
            self.assertEqual(cfg[field], {})
        self.assertNotIn("plaid_environment", cfg)
        for key in p.APPS:
            self.assertFalse(p.configured(cfg, key), key)
        for role in ("owner", "admin", "member"):
            self.assertEqual(p.grants(cfg, "a", role), set())
        for key in p.APPS:
            cfg["companies"][key] = "sample"
            cfg[key] = dict(client_id="example", client_secret="example", admins={"a": "example"})
            self.assertTrue(p.configured(cfg, key), key)
            for role in ("owner", "admin", "member"):
                self.assertEqual(p.grants(cfg, "a", role), set())
            cfg["members"]["a"] = {key: True}
            self.assertEqual(p.grants(cfg, "a", "owner"), {key})
            cfg["members"].clear()
            self.assertEqual(p.grants(cfg, "a", "owner"), set())

    async def test_restricted_personal_grant_is_separate_from_tools_and_admin(self):
        member = dict(company_id="one", user_id="a", role="admin", workspace_enabled=True)
        scoped = dict(member, connections=True, provider_tools=False)
        def respond(request):
            return httpx.Response(200, json={
                "/auth/v1/user": dict(id="a", email_confirmed_at="today"),
                "/rest/v1/company_members": [member],
                "/rest/v1/rpc/workspace_access": [],
                "/rest/v1/rpc/restricted_workspace_access": [scoped],
            }[request.url.path])

        @asynccontextmanager
        async def client(*args):
            async with httpx.AsyncClient(base_url=self.cfg["origin"], transport=httpx.MockTransport(respond)) as c:
                yield c

        def request(path):
            return p.Request({"type": "http", "path": path, "headers": [], "query_string": b""})

        with patch.object(p, "workspace_client", client):
            req = request(p.BASE)
            self.assertEqual(await p.identity(req, self.cfg), ("a", {"truss"}))
            with self.assertRaises(PermissionError):
                p.manage(self.cfg, req.state.role, {"company": "one", "action": "admin"})
            for route in ("/mcp", "/reads", "/gusto"):
                with self.assertRaises(PermissionError):
                    await p.identity(request(p.BASE + route), self.cfg)
            scoped["provider_tools"] = True
            self.assertEqual(await p.identity(request(p.BASE + "/reads"), self.cfg), ("a", {"truss"}))
            self.cfg["members"]["a"]["truss"] = False
            self.assertEqual(await p.identity(req, self.cfg), ("a", set()))
            scoped["connections"] = False
            with self.assertRaises(PermissionError):
                await p.identity(req, self.cfg)

    async def test_plaid_status_is_company_owner_only(self):
        self.cfg["plaid_environment"] = "sandbox"
        (p.HOME / "settings.json").write_text(json.dumps(self.cfg))

        async def identity(req, cfg):
            req.state.role = role
            return "a", set()

        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=p.app), base_url=self.cfg["origin"]
        ) as client:
            body = {"action": "admin", "company": "one"}
            with patch.object(p, "identity", identity), patch.object(p.plaid_feed, "status") as status:
                status.return_value = {"items": [], "secret": "private"}
                role = "member"
                self.assertEqual((await client.post(p.BASE, json=body)).status_code, 403)
                role = "admin"
                self.assertNotIn("plaid", (await client.post(p.BASE, json=body)).json())
                role = "owner"
                wrong = await client.post(p.BASE, json={**body, "company": "other"})
                self.assertEqual(wrong.status_code, 403)
                status.assert_not_called()
                result = (await client.post(p.BASE, json=body)).json()
                self.assertEqual(result["plaid"], {"environment": "sandbox", "items": []})
                status.assert_called_once_with(p.HOME / "plaid" / "feed.json", False, "one")
                self.assertNotIn("plaid", [a["id"] for a in result["apps"]])
                status.side_effect = ValueError("private")
                result = (await client.post(p.BASE, json=body)).json()
                self.assertEqual(result["plaid"], {"unavailable": True})

    async def test_banking_checks_session_on_every_page(self):
        decisions = []
        def rpc(request):
            self.assertEqual(request.url.path, "/rest/v1/rpc/banking_access")
            self.assertEqual(request.headers["authorization"], "Bearer sample")
            self.assertEqual(json.loads(request.content), {"company": "one"})
            return httpx.Response(200, json=decisions.pop(0))

        original = httpx.AsyncClient
        def mock_client(**kwargs):
            return original(transport=httpx.MockTransport(rpc), **kwargs)

        self.cfg["key"] = "sample"
        async with original(transport=httpx.ASGITransport(app=p.app),
                            base_url=self.cfg["origin"], headers={"Authorization":"Bearer sample"}) as client:
            body = {"action": "banking", "company": "one", "cursor": "next"}
            with patch.object(httpx, "AsyncClient", mock_client), patch.object(p.plaid_feed, "register") as register:
                self.assertEqual((await client.post(p.BASE, json=body)).status_code, 503)
                self.cfg["plaid_environment"] = "production"
                (p.HOME / "settings.json").write_text(json.dumps(self.cfg))
                wrong = await client.post(p.BASE, json={**body, "company": "other"})
                self.assertEqual(wrong.status_code, 403)
                decisions.extend(["reader", "denied", "reader", "denied", "owner", "owner"])
                check = await client.post(p.BASE, json={**body, "action":"banking_access"})
                self.assertEqual(check.json(), {"access":"reader"})
                self.assertEqual((await client.post(p.BASE, json=body)).status_code, 403)
                register.assert_not_called()
                register.return_value = {"items": [], "next": None}
                result = await client.post(p.BASE, json=body)
                self.assertEqual(result.json(), {**register.return_value, "access":"reader"})
                self.assertEqual(result.headers["cache-control"], "no-store")
                self.assertEqual((await client.post(p.BASE, json=body)).status_code, 403)
                register.assert_called_once_with(p.HOME / "plaid" / "feed.json", True, "one", "next")
                self.assertEqual((await client.post(p.BASE, json=body)).json()["access"], "owner")
                register.side_effect = OSError("sensitive")
                failed = await client.post(p.BASE, json=body)
                self.assertEqual(failed.status_code, 503)
                self.assertNotIn("sensitive", failed.text)
                self.assertFalse(decisions)

    def test_roles(self):
        self.assertEqual(p.grants(self.cfg, "a", "member"), {"truss"})
        self.assertFalse(p.grants(self.cfg, "b", "admin"))
        self.assertFalse(p.grants(self.cfg, "c", "member"))
        self.assertEqual(p.grants(self.cfg, "c", "admin"), {"truss"})

    async def test_workspace_separate_consent_and_scope(self):
        self.cfg["workspace"] = dict(client_id="client", client_secret="secret")
        self.cfg["roles"]["member"] = ["workspace"]
        self.assertEqual(p.grants(self.cfg, "b", "member"), {"workspace"})
        url = p.start(self.cfg, "b", "workspace")
        params = parse_qs(urlsplit(url).query)
        self.assertEqual(params["redirect_uri"], [self.cfg["origin"] + p.BASE + "/workspace/callback"])
        self.assertEqual(params["access_type"], ["offline"])
        scope = params["scope"][0]
        self.assertNotIn("gmail", scope)
        self.assertEqual(set(scope.split()), {
            "openid", "https://www.googleapis.com/auth/userinfo.email",
            "https://www.googleapis.com/auth/drive.readonly",
            "https://www.googleapis.com/auth/calendar.readonly",
            "https://www.googleapis.com/auth/contacts.readonly",
        })
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=p.app), base_url=self.cfg["origin"]
        ) as client:
            callback = await client.get(p.BASE + "/workspace/callback?state=s&code=c")
            self.assertIn("#provider=workspace&connection_state=s&connection_code=c",
                          callback.headers["location"])
        body = dict(state=params["state"][0], code="code", provider="workspace")
        with patch.object(p.httpx, "AsyncClient") as client:
            http = AsyncMock()
            client.return_value.__aenter__.return_value = http
            for grant in (scope + " " + p.gmail_modify.SCOPE, "openid", scope):
                http.post.return_value = httpx.Response(
                    200, request=httpx.Request("POST", "https://example.test"),
                    json=dict(scope=grant, access_token="sample", refresh_token="example"),
                )
                if grant != scope:
                    with self.assertRaises(PermissionError):
                        await p.exchange("workspace", dict(grant_type="refresh_token"), self.cfg)
            http.get.return_value = httpx.Response(
                200, request=httpx.Request("GET", "https://example.test"),
                json=dict(sub="user", email="one@example.test", email_verified=True),
            )
            with self.assertRaises(PermissionError):
                await p.finish(self.cfg, "b", {"workspace"}, {**body, "provider": "gmail"})
            await p.finish(self.cfg, "b", {"workspace"}, body)
            self.assertFalse(p.path(self.cfg, "b", "gmail").exists())
            token = p.load(p.path(self.cfg, "b", "workspace"))
            self.assertEqual(token["account"], "one@example.test")
            self.assertEqual(token["account_id"], "user")

    async def test_workspace_edit_consent_and_reviewed_route(self):
        self.cfg["workspace"] = dict(client_id="client", client_secret="secret")
        token = dict(access="sample", account_id="user", account="a@example.test",
                     expires=9999999999, connection_id="a" * 32)
        file = p.path(self.cfg, "a", "workspace")
        p.save(file, token)
        key = "k" * 32
        with (
            patch.object(p, "identity", AsyncMock(return_value=("a", {"workspace"}))),
            patch.object(p, "workspace_profile", AsyncMock(return_value=("user", token["account"]))),
            patch.dict(p.os.environ, BUILDTRACK_GMAIL_REVIEW_KEY=key),
            patch.object(p.workspace_edits.workspace_file_edits, "apply", AsyncMock(return_value={"id":"example"})) as write,
        ):
            url = p.start(self.cfg, "a", "workspace", edit=True)
            scope = parse_qs(urlsplit(url).query)["scope"][0]
            self.assertEqual(scope, p.WORKSPACE_EDIT_SCOPE)
            self.assertNotIn("gmail", scope)
            client = await self.enterAsyncContext(httpx.AsyncClient(
                transport=httpx.ASGITransport(app=p.app), base_url=self.cfg["origin"],
                headers={"accept":"application/json, text/event-stream","x-buildtrack-company":"one"},
            ))
            headers = {"x-buildtrack-gmail-review":key, "x-buildtrack-connection":token["connection_id"]}

            async def call(name, args, route="/mcp", auth=headers):
                r = await client.post(p.BASE + route, headers=auth, json=dict(
                    jsonrpc="2.0", id=1, method="tools/call", params=dict(name=name, arguments=args)))
                return r.json()["result"]

            name = "drive_create"
            args = dict(name="Sample", kind="folder")
            preview = dict(name=name, args=args)
            self.assertTrue((await call("workspace_preview_edit", preview))["isError"])
            p.save(file, {**token, "edit":True})
            result = await call("workspace_preview_edit", preview)
            self.assertFalse(result["isError"])
            approved = dict(args, reviewRevision=json.loads(result["content"][0]["text"])["revision"])
            for route, auth in [("/reads", headers), ("/mcp", {}), ("/mcp", {"x-buildtrack-gmail-review":key})]:
                self.assertTrue((await call(name, approved, route, auth))["isError"])
            self.assertTrue((await call(name, {**approved, "name":"different"}))["isError"])
            write.assert_not_awaited()
            self.assertFalse((await call(name, approved))["isError"])
            write.assert_awaited_once()

    async def test_workspace_identity_before_read(self):
        from mcp.types import Tool

        token = dict(access="sample", account_id="user", account="a@example.test",
                     expires=9999999999, connection_id="a" * 32)
        p.save(p.path(self.cfg, "a", "workspace"), token)
        tool = Tool(name="workspace_example", inputSchema={"type": "object"})
        module = AsyncMock()
        module.read.return_value = {"example": True}
        with (
            patch.object(p, "WORKSPACE_TOOLS", {tool.name: (tool, module)}),
            patch.object(p, "identity", AsyncMock(return_value=("a", {"workspace"}))),
            patch.object(p, "workspace_profile", AsyncMock()) as profile,
        ):
            client = await self.enterAsyncContext(httpx.AsyncClient(
                transport=httpx.ASGITransport(app=p.app), base_url=self.cfg["origin"],
                headers={"accept": "application/json, text/event-stream", "x-buildtrack-company": "one"},
            ))

            async def call():
                r = await client.post(
                    p.BASE + "/reads", json=dict(jsonrpc="2.0", id=1, method="tools/call",
                                                params=dict(name=tool.name, arguments={})),
                )
                return r.json()["result"]["isError"]

            for account in [("other", token["account"]), ("user", "b@example.test")]:
                profile.return_value = account
                self.assertTrue(await call())
            module.read.assert_not_awaited()
            profile.return_value = ("user", token["account"])
            self.assertFalse(await call())
            module.read.assert_awaited_once()
            p.save(p.path(self.cfg, "a", "workspace"), {**token, "paused": True})
            self.assertTrue(await call())
            module.read.assert_awaited_once()

    async def test_user(self):
        async def action(user, action, **fields):
            return await p.settings(
                self.cfg, user, {"truss"}, dict(company="one", action=action, **fields)
            )

        url = (await action("a", "start", id="truss"))["url"]
        state = parse_qs(urlsplit(url).query)["state"][0]
        with self.assertRaises(PermissionError):
            await action("b", "finish", state=state, code="x")
        with self.assertRaises(PermissionError):
            await action("a", "start", id="gusto")

        @asynccontextmanager
        async def mock(*args):
            yield None

        with (
            patch.object(p, "session", mock),
            patch.object(p, "exchange", AsyncMock(return_value={"access": "secret"})),
        ):
            self.assertTrue(
                (await action("a", "finish", state=state, code="x"))[0]["connected"]
            )
            with self.assertRaises(PermissionError):
                await action("a", "finish", state=state, code="x")
        self.assertNotIn(b"secret", p.path(self.cfg, "a", "truss").read_bytes())
        self.assertFalse((await action("b", "list"))[0]["connected"])
        self.assertFalse((await action("a", "disconnect", id="truss"))[0]["connected"])

    async def test_http(self):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=p.app), base_url=self.cfg["origin"]
        ) as c:
            for endpoint in ("", "/mcp"):
                self.assertEqual((await c.post(p.BASE + endpoint)).status_code, 403)
            callback = await c.get(p.BASE + "/callback?state=test&code=sample")
            self.assertTrue(
                callback.headers["location"].endswith(
                    "#connection_state=test&connection_code=sample"
                )
            )
            self.assertEqual(
                (await c.get(p.BASE + "/truss.json")).json()["client_id"],
                self.cfg["origin"] + p.BASE + "/truss.json",
            )

    async def test_personal_mcp(self):
        import time

        from mcp.types import CallToolResult, ListToolsResult, Tool

        remote = "getCompanyViaIntegration"
        tool = Tool(name=remote, inputSchema={"type": "object", "properties": {}})
        user = AsyncMock()
        user.list_tools.return_value = ListToolsResult(tools=[tool])
        user.call_tool.return_value = CallToolResult(content=[])

        @asynccontextmanager
        async def session(key, access, cfg, uid):
            self.assertEqual(uid, "a")
            self.assertEqual(access, "only-a")
            yield user

        p.save(
            p.path(self.cfg, "a", "truss"),
            dict(access="only-a", expires=time.time() + 200),
        )
        with (
            patch.object(p, "session", session),
            patch.object(
                p, "identity", AsyncMock(return_value=("a", {"truss"}))
            ) as identity,
            patch.dict(
                p.APPS["truss"]["policy"],
                {
                    remote: dict(
                        hash=p.inventory.fingerprint(
                            tool.model_dump(by_alias=True, exclude_none=True)
                        )
                    )
                },
            ),
        ):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=p.app),
                base_url=self.cfg["origin"],
                headers={"accept": "application/json, text/event-stream"},
            ) as c:

                async def post(method, params, endpoint="/mcp"):
                    return await c.post(
                        p.BASE + endpoint,
                        json=dict(jsonrpc="2.0", id=1, method=method, params=params),
                    )

                r = await post(
                    "tools/call", dict(name="truss_getCompany", arguments={})
                )
                self.assertFalse(r.json()["result"]["isError"])
                user.call_tool.assert_awaited_once_with(remote, {})
                self.assertEqual(
                    (await post("tools/list", {}, "/reads")).status_code, 403
                )
                c.headers["x-buildtrack-company"] = "one"
                self.assertEqual(
                    (await post("tools/list", {}, "/reads")).json()["result"]["tools"],
                    [],
                )
                denied = await post(
                    "tools/call", dict(name="truss_getCompany", arguments={}), "/reads"
                )
                self.assertTrue(denied.json()["result"]["isError"])
                user.call_tool.assert_awaited_once()
                p.APPS["truss"]["policy"][remote]["mode"] = "read"
                self.assertEqual(
                    (await post("tools/list", {}, "/reads")).json()["result"]["tools"][
                        0
                    ]["name"],
                    "truss_getCompany",
                )
                identity.return_value = ("b", {"truss"})
                self.assertEqual(
                    (await post("tools/list", {})).json()["result"]["tools"], []
                )
                identity.return_value = ("a", set())
                self.assertEqual((await post("tools/list", {})).status_code, 403)

    async def test_gmail_consent(self):
        self.cfg["gmail"] = dict(client_id="client", client_secret="private")
        self.cfg["roles"]["member"] = ["gmail"]
        self.assertEqual(p.grants(self.cfg, "b", "member"), {"gmail"})
        with patch.dict(p.os.environ, BUILDTRACK_GMAIL_REVIEW_KEY=""):
            search = p.start(self.cfg, "b", "gmail")
            self.assertEqual(parse_qs(urlsplit(search).query)["scope"], [p.gmail.READ_SCOPE])
        with patch.dict(p.os.environ, BUILDTRACK_GMAIL_REVIEW_KEY="k" * 32):
            url = p.start(self.cfg, "b", "gmail")
        params = parse_qs(urlsplit(url).query)
        self.assertEqual(params["client_id"], ["client"])
        self.assertNotIn("private", url)
        self.assertEqual(
            params["scope"], [p.gmail_modify.SCOPE]
        )
        self.assertEqual(params["access_type"], ["offline"])
        self.assertNotIn("resource", params)

    async def test_team_status(self):
        p.save(p.path(self.cfg, "a", "gmail"), {"account": "private", "access": "secret"})
        p.save(p.path(self.cfg, "b", "truss"), {"paused": True})
        p.save(p.path(self.cfg, "a", "gusto"), {"access": "secret"})
        p.path(self.cfg, "b", "gmail").write_bytes(b"unreadable")
        rows = [dict(company_id=company, user_id=uid, role=role, workspace_enabled=enabled)
                for company, uid, role, enabled in [
                    ("one", "a", "member", True), ("one", "b", "admin", True),
                    ("one", "c", "member", False), ("two", "d", "owner", True)]]
        client = AsyncMock()
        client.get.return_value = httpx.Response(200, json=rows, request=httpx.Request("GET", "/"))
        with self.assertRaises(PermissionError):
            await p.team_status(client, self.cfg, "member")
        client.get.assert_not_called()
        result = await p.team_status(client, self.cfg, "admin")
        self.assertEqual(result, {
            "a": {"gmail": "connected", "workspace": "disconnected", "dropbox": "disconnected", "truss": "disconnected"},
            "b": {"gmail": "unavailable", "workspace": "disconnected", "dropbox": "disconnected", "truss": "paused"},
        })

    async def test_admin_grants(self):
        change = dict(
            action="grant",
            company="one",
            target="members",
            subject="b",
            id="truss",
            value=True,
        )
        with self.assertRaises(PermissionError):
            p.manage(self.cfg, "member", change)
        p.manage(self.cfg, "owner", change)
        self.assertEqual(p.grants(self.cfg, "b", "member"), {"truss"})
        p.manage(self.cfg, "admin", {**change, "value": None})
        self.assertFalse(p.grants(self.cfg, "b", "member"))
        self.assertTrue(p.grants(self.cfg, "b", "admin"))

    async def test_gmail_review_boundary(self):
        file = p.path(self.cfg, "a", "gmail")
        token = dict(access="private", account="a@example.test",
                     expires=9999999999, connection_id="a" * 32)
        p.save(file, token)
        secret = "k" * 32
        headers = {"x-buildtrack-gmail-review": secret, "x-buildtrack-company": "one",
                   "x-buildtrack-connection": token["connection_id"]}
        with (
            patch.dict(p.os.environ, BUILDTRACK_GMAIL_REVIEW_KEY=secret),
            patch.object(p, "identity", AsyncMock(return_value=("a", {"gmail"}))),
            patch.object(p.gmail, "write", AsyncMock(return_value={"messageId": "ok"})) as write,
        ):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=p.app), base_url=self.cfg["origin"],
                headers={"accept": "application/json, text/event-stream"},
            ) as client:
                async def call(route, name="gmail_send_draft", **overrides):
                    response = await client.post(
                        p.BASE + route, headers={**headers, **overrides},
                        json=dict(jsonrpc="2.0", id=1, method="tools/call",
                                  params=dict(name=name, arguments=(dict(draftId="test", digest="b" * 64)
                                              if name == "gmail_send_draft" else dict(id="123", action="trash")))),
                    )
                    return response.json()["result"]

                self.assertTrue((await call("/mcp"))["isError"])
                p.save(file, {**token, "compose": True})
                self.assertTrue((await call("/reads"))["isError"])
                for key in headers:
                    self.assertTrue((await call("/mcp", **{key: ""}))["isError"])
                write.assert_not_awaited()
                result = await call("/mcp")
                self.assertEqual(json.loads(result["content"][0]["text"]), {"messageId": "ok"})
                write.assert_awaited_once()
                with patch.object(p.gmail_modify, "run", AsyncMock(return_value={"verified": True})) as modify:
                    name = "gmail_modify_message"
                    self.assertTrue((await call("/mcp", name))["isError"])
                    p.save(file, {**token, "compose": True, "modify": True})
                    self.assertTrue((await call("/reads", name))["isError"])
                    for key in headers:
                        self.assertTrue((await call("/mcp", name, **{key: ""}))["isError"])
                    modify.assert_not_awaited()
                    self.assertFalse((await call("/mcp", name))["isError"])
                    modify.assert_awaited_once()

    async def test_mailbox_isolation_and_pause(self):
        import time

        token = dict(
            access="private", account="a@example.test", expires=time.time() + 500, connection_id="a"*32
        )
        p.save(p.path(self.cfg, "a", "gmail"), token)
        with (
            patch.object(
                p, "identity", AsyncMock(return_value=("a", {"gmail", "gusto"}))
            ) as identity,
            patch.object(
                p.gmail, "read", AsyncMock(return_value={"text": "ok"})
            ) as read,
        ):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=p.app),
                base_url=self.cfg["origin"],
                headers={
                    "accept": "application/json, text/event-stream",
                    "x-buildtrack-company": "one",
                },
            ) as c:

                async def tools(endpoint):
                    r = await c.post(
                        p.BASE + endpoint,
                        json=dict(jsonrpc="2.0", id=1, method="tools/list", params={}),
                    )
                    return [t["name"] for t in r.json()["result"]["tools"]]

                self.assertEqual(await tools("/gusto"), [])
                self.assertEqual(await tools("/reads"), [tool.name for tool in p.gmail.TOOLS])
                call = dict(
                    jsonrpc="2.0",
                    id=1,
                    method="tools/call",
                    params=dict(name="gmail_read", arguments={"id": "abc"}),
                )
                listed = await c.post(p.BASE + "/reads", json=dict(jsonrpc="2.0", id=2, method="tools/list", params={}))
                self.assertEqual(listed.json()["result"]["tools"][0]["_meta"]["buildtrack/connection"], "a"*32)
                stale = await c.post(p.BASE + "/reads", json=call, headers={"x-buildtrack-connection":"b"*32})
                self.assertEqual(stale.status_code, 403)
                read.assert_not_awaited()
                response = await c.post(p.BASE + "/reads", json=call, headers={"x-buildtrack-connection":"a"*32})
                self.assertFalse(response.json()["result"]["isError"])
                read.assert_awaited_once_with(
                    "private", "a@example.test", "gmail_read", {"id": "abc"}
                )
                identity.return_value = ("b", {"gmail"})
                self.assertEqual(await tools("/reads"), [])
                identity.return_value = ("a", {"gmail"})
                await c.post(
                    p.BASE, json=dict(company="one", action="pause", id="gmail")
                )
                self.assertEqual(await tools("/reads"), [])
                await c.post(
                    p.BASE, json=dict(company="one", action="resume", id="gmail")
                )
                self.assertEqual(await tools("/reads"), [tool.name for tool in p.gmail.TOOLS])
                identity.return_value = ("a", set())
                self.assertEqual(
                    (await c.post(p.BASE + "/reads", json=call)).status_code, 403
                )
                await c.post(
                    p.BASE, json=dict(company="one", action="disconnect", id="gmail")
                )
                self.assertFalse(p.path(self.cfg, "a", "gmail").exists())
                read.assert_awaited_once()

    async def test_gusto_exchange_diagnostic(self):
        self.cfg["gusto"] = dict(client_id="client", client_secret="secret")
        url = p.start(self.cfg, "a", "gusto")
        state = parse_qs(urlsplit(url).query)["state"][0]
        body = dict(provider="gusto", state=state, code="private", action="finish", company="one")
        error = httpx.HTTPStatusError("private", request=httpx.Request("POST", url), response=httpx.Response(400))
        with (
            patch.object(p, "exchange", side_effect=error),
            self.assertLogs("personal", "WARNING") as logs,
            self.assertRaises(httpx.HTTPStatusError),
        ):
            await p.settings(self.cfg, "a", {"gusto"}, body)
        self.assertEqual(logs.output, ["WARNING:personal:gusto_connect stage=exchange status=400"])
        self.assertFalse(p.path(self.cfg, "a", "gusto").exists())

    def configure_gusto(self):
        self.cfg["gusto"] = dict(
            client_id="client", client_secret="secret", admins={"a": "owner"}
        )
        self.cfg["companies"]["gusto"] = "company"
        self.cfg["roles"]["owner"] = ["gusto"]
        self.cfg["members"]["a"]["gusto"] = True
        (p.HOME / "settings.json").write_text(json.dumps(self.cfg))

    def test_gusto_only_mapped_owner_can_grant_or_connect(self):
        self.configure_gusto()
        change = dict(action="grant", company="one", id="gusto",
                      target="members", subject="a", value=True)
        for uid, role in [("a", "admin"), ("a", "member"), ("b", "owner"), ("b", "admin")]:
            self.assertNotIn("gusto", p.grants(self.cfg, uid, role))
            with self.assertRaises(PermissionError):
                p.manage(self.cfg, role, change, uid)
        self.assertIn("gusto", p.grants(self.cfg, "a", "owner"))
        for override in [dict(subject="b"), dict(target="roles", subject="owner")]:
            with self.assertRaises(PermissionError):
                p.manage(self.cfg, "owner", {**change, **override}, "a")
        p.manage(self.cfg, "owner", {**change, "value": None}, "a")
        self.assertNotIn("gusto", p.grants(self.cfg, "a", "owner"))
        p.manage(self.cfg, "owner", change, "a")
        self.cfg["gusto"]["admins"]["b"] = "second"
        self.assertNotIn("gusto", p.grants(self.cfg, "a", "owner"))

    async def test_gusto_owner_consent_checks_identity_before_saving(self):
        self.configure_gusto()
        allowed = p.grants(self.cfg, "a", "owner")
        info = dict(
            resource_owner=dict(type="CompanyAdmin", uuid="other"),
            resource=dict(type="Company", uuid="company"),
            accessible_resources=[dict(resource_type="Company", uuid="company")],
            scope="public companies:read pay_schedules:read payrolls:run employees:write",
        )

        @asynccontextmanager
        async def stream(*args, **kwargs):
            yield None, None, None

        async def connect():
            url = p.start(self.cfg, "a", "gusto")
            state = parse_qs(urlsplit(url).query)["state"][0]
            return await p.settings(self.cfg, "a", allowed, dict(
                company="one", action="finish", provider="gusto", state=state, code="sample"
            ))

        with (
            patch.object(p, "exchange", AsyncMock(return_value=dict(access="sample", expires=9999999999))),
            patch.object(p, "streamable_http_client", stream),
            patch.object(p, "ClientSession") as session,
        ):
            client = session.return_value.__aenter__.return_value
            result = client.call_tool.return_value
            result.isError = False
            result.content = [p.TextContent(type="text", text=json.dumps(info))]
            with self.assertLogs("personal", "WARNING") as logs, self.assertRaises(PermissionError):
                await connect()
            self.assertEqual(logs.output, ["WARNING:personal:gusto_connect stage=admin status=-"])
            self.assertFalse(p.path(self.cfg, "a", "gusto").exists())
            info["resource_owner"]["uuid"] = "owner"
            result.content = [p.TextContent(type="text", text=json.dumps(info))]
            items = await connect()
            self.assertTrue(next(item for item in items if item["id"] == "gusto")["connected"])
            self.assertNotIn("sample", json.dumps(items))
            self.assertFalse(p.path(self.cfg, "b", "gusto").exists())
            client.call_tool.assert_awaited_with("get_token_info", {})

    async def test_gusto_isolated_review_boundary(self):
        from mcp.types import Tool, CallToolResult, ToolAnnotations
        self.configure_gusto()
        token = dict(access="sample", expires=9999999999, connection_id="a"*32)
        file = p.path(self.cfg, "a", "gusto")
        p.save(file, token)
        remote = AsyncMock()
        tools = [Tool(name=name, annotations=ToolAnnotations(title="Sample"), inputSchema=dict(type="object", properties={
            "company_uuid": dict(type="string")})) for name in ("get_pay_schedules", "update_payroll")]
        remote.list_tools.return_value.tools = tools
        remote.call_tool.return_value = CallToolResult(content=[])
        rules = {t.name: dict(hash=p.inventory.fingerprint(t.model_dump(by_alias=True, exclude_none=True)),
                              mode=mode) for t, mode in zip(tools, ("read", "blocked"))}

        for tool in tools:
            tool.annotations = ToolAnnotations(title="Sample", loadingMessage="Loading…")

        @asynccontextmanager
        async def session(*args):
            yield remote

        secret = "k"*32
        headers = {"x-buildtrack-gmail-review": secret, "x-buildtrack-company": "one"}
        with (
            patch.dict(p.os.environ, BUILDTRACK_GMAIL_REVIEW_KEY=secret),
            patch.object(p, "identity", AsyncMock(return_value=("a", {"gusto"}))),
            patch.object(p, "session", session),
            patch.dict(p.gusto.POLICY, rules),
        ):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=p.app),
                    base_url=self.cfg["origin"], headers={"accept": "application/json, text/event-stream"}) as client:
                async def send(route="/gusto", auth=headers, args=None):
                    msg = dict(jsonrpc="2.0", id=1, method="tools/list", params={})
                    if args is not None:
                        msg.update(method="tools/call", params=dict(name="gusto_update_payroll", arguments=args))
                    return await client.post(p.BASE + route, headers=auth, json=msg)

                for endpoint in ("/reads", "/mcp"):
                    self.assertEqual((await send(endpoint)).status_code, 403)
                browser = {"x-buildtrack-company": "one"}
                listed = (await send(auth=browser)).json()["result"]["tools"]
                self.assertEqual([t["name"] for t in listed], ["gusto_get_pay_schedules"])
                self.assertTrue((await send(auth=browser, args={})).json()["result"]["isError"])
                listed = (await send()).json()["result"]["tools"]
                self.assertEqual(len(listed), 2)
                self.assertNotIn("loadingMessage", listed[1]["annotations"])
                tools[1].annotations.title = "Changed"
                self.assertEqual(len((await send()).json()["result"]["tools"]), 1)
                tools[1].annotations.title = "Sample"
                self.assertEqual(listed[1]["_meta"]["buildtrack/connection"], token["connection_id"])
                self.assertTrue((await send(args={})).json()["result"]["isError"])
                bound = {**headers, "x-buildtrack-connection": token["connection_id"]}
                self.assertTrue((await send(auth=bound, args={"company_uuid":"wrong"})).json()["result"]["isError"])
                remote.call_tool.assert_not_awaited()
                self.assertFalse((await send(auth=bound, args={})).json()["result"]["isError"])
                remote.call_tool.assert_awaited_once_with("update_payroll", {"company_uuid":"company"})
                p.save(file, {**token, "paused": True})
                self.assertTrue((await send(auth=bound, args={})).json()["result"]["isError"])
                p.save(file, {**token, "connection_id": "b"*32})
                self.assertEqual((await send(auth=bound, args={})).status_code, 403)
                remote.call_tool.assert_awaited_once()

    async def test_gmail_scope_compatibility(self):
        self.cfg["gmail"] = dict(client_id="client", client_secret="secret")
        with (
            patch.dict(p.os.environ, BUILDTRACK_GMAIL_REVIEW_KEY="k" * 32),
            patch.object(p.httpx, "AsyncClient") as client,
        ):
            http = AsyncMock()
            client.return_value.__aenter__.return_value = http
            for scope, compose, modify in [
                (p.gmail.READ_SCOPE, False, False),
                (p.gmail.SCOPE, True, False),
                (p.gmail_modify.SCOPE, True, True),
            ]:
                http.post.return_value = httpx.Response(
                    200, request=httpx.Request("POST", "https://example.test"),
                    json=dict(scope=scope, access_token="sample"),
                )
                token = await p.exchange("gmail", dict(grant_type="refresh_token"), self.cfg)
                self.assertEqual((token["compose"], token["modify"]), (compose, modify))
                if not modify:
                    with self.assertRaises(PermissionError):
                        await p.exchange("gmail", dict(grant_type="authorization_code"), self.cfg)
                else:
                    await p.exchange("gmail", dict(grant_type="authorization_code"), self.cfg)

    async def test_mail_refresh_pins_address(self):
        file = p.path(self.cfg, "a", "gmail")
        self.cfg["gmail"] = dict(client_id="client", client_secret="secret")
        p.save(
            file,
            dict(
                account="user@example.test", access="old", refresh="refresh", expires=0
            ),
        )
        with patch.object(
            p,
            "exchange",
            AsyncMock(
                return_value=dict(access="new", refresh="next", expires=9999999999)
            ),
        ):
            self.assertEqual(await p.access_token(self.cfg, "a", "gmail"), "new")
            self.assertEqual(p.load(file)["account"], "user@example.test")
        with (
            patch.object(
                p.gmail, "profile", AsyncMock(return_value="other@example.test")
            ),
            self.assertRaises(PermissionError),
        ):
            await p.gmail.read("new", "user@example.test", "gmail_read", {"id": "abc"})

    def test_personal_owner_scope(self):
        info = dict(
            accessible_resources=[dict(resource_type="Company", uuid="company")],
            resource_owner=dict(type="CompanyAdmin", uuid="admin"),
            resource=dict(type="Company", uuid="company"),
            scope="companies:read pay_schedules:read",
        )
        expected = dict(company="company", owner="admin")
        self.assertEqual(p.gusto.verify(info, expected, personal_owner=True), "company")
        with self.assertRaises(PermissionError):
            p.gusto.verify(info, expected)
        info["scope"] += " payrolls:read payrolls:run employees:write"
        self.assertEqual(p.gusto.verify(info, expected, personal_owner=True), "company")
        for reason, changes in [
            ("resources", dict(accessible_resources=[])),
            ("missing_schedules", dict(scope="companies:read")),
            ("missing_companies", dict(scope="pay_schedules:read")),
            ("missing_both", dict(scope="public")),
            ("admin", dict(resource_owner=dict(type="CompanyAdmin", uuid="other"))),
            ("company", dict(resource=dict(type="Company", uuid="other"))),
        ]:
            stages = []
            with self.subTest(reason=reason), self.assertRaises((PermissionError, ValueError)):
                p.gusto.verify({**info, **changes}, expected, personal_owner=True, stage=stages.append)
            self.assertEqual(stages[-1], reason)

    async def test_gmail_callback_and_replay(self):
        self.cfg["gmail"] = dict(client_id="client", client_secret="secret")
        url = p.start(self.cfg, "a", "gmail")
        state = parse_qs(urlsplit(url).query)["state"][0]
        body = dict(state=state, code="code", provider="gmail")
        with (
            patch.object(
                p,
                "exchange",
                AsyncMock(
                    return_value=dict(
                        access="token", refresh="refresh", expires=9999999999
                    )
                ),
            ),
            patch.object(p.gmail, "profile", AsyncMock(return_value="a@example.test")),
        ):
            with self.assertRaises(PermissionError):
                await p.finish(self.cfg, "a", {"gmail"}, {**body, "provider": "truss"})
            await p.finish(self.cfg, "a", {"gmail"}, body)
            with self.assertRaises(PermissionError):
                await p.finish(self.cfg, "a", {"gmail"}, body)
        self.assertEqual(
            p.load(p.path(self.cfg, "a", "gmail"))["account"], "a@example.test"
        )
