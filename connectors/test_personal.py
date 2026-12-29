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
        async def session(key, access, cfg):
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
