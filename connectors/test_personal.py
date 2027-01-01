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
            "b": {"gmail": "unavailable", "workspace": "disconnected", "dropbox": "disconnected", "truss": "paused",
                  "gusto": "disconnected"},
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

    async def test_gusto_admin_only(self):
        self.cfg["gusto"] = dict(
            client_id="client", client_secret="secret", admins={"a": "owner"}
        )
        self.cfg["companies"]["gusto"] = "company"
        self.cfg["roles"]["member"] = ["gusto"]
        self.assertIn("gusto", p.grants(self.cfg, "a", "admin"))
        self.assertNotIn("gusto", p.grants(self.cfg, "a", "member"))
        self.assertNotIn("gusto", p.grants(self.cfg, "b", "admin"))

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

    def test_schedule_only_scope(self):
        info = dict(
            accessible_resources=[dict(resource_type="Company", uuid="company")],
            resource_owner=dict(type="CompanyAdmin", uuid="admin"),
            resource=dict(type="Company", uuid="company"),
            scope="companies:read pay_schedules:read",
        )
        expected = dict(company="company", owner="admin")
        self.assertEqual(p.gusto.verify(info, expected, schedules_only=True), "company")
        with self.assertRaises(PermissionError):
            p.gusto.verify(info, expected)
        for reason, changes in [
            ("resources", dict(accessible_resources=[])),
            ("extra_payroll_read", dict(scope=info["scope"] + " payrolls:read")),
            ("extra_read", dict(scope=info["scope"] + " example:read")),
            ("extra_other", dict(scope=info["scope"] + " example:write")),
            ("missing_schedules", dict(scope="companies:read")),
            ("missing_companies", dict(scope="pay_schedules:read")),
            ("missing_both", dict(scope="public")),
            ("admin", dict(resource_owner=dict(type="CompanyAdmin", uuid="other"))),
            ("company", dict(resource=dict(type="Company", uuid="other"))),
        ]:
            stages = []
            with self.subTest(reason=reason), self.assertRaises((PermissionError, ValueError)):
                p.gusto.verify({**info, **changes}, expected, schedules_only=True, stage=stages.append)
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
