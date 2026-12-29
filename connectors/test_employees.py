import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import employees as e
import gateway
import httpx


class Employee(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.uid, self.company, self.worker, self.schedule = [
            str(uuid4()) for _ in range(4)
        ]
        self.profile = dict(id=self.uid, email_confirmed_at="now")
        self.rows = [dict(user_id=self.uid, company_id=self.company)]
        self.member = dict(
            enabled=True, role="employee", worker=self.worker, schedule=self.schedule
        )
        self.config = dict(
            enabled=True,
            url="https://sample.supabase.co",
            publishable_key="sample",
            company=self.company,
            members={self.uid: self.member},
            roles={"employee": [e.PAY, e.PTO]},
        )
        self.access = e.resolve(self.config, self.profile, self.rows)
        self.file = (
            Path(self.enterContext(tempfile.TemporaryDirectory())) / "config.json"
        )
        self.enterContext(patch.object(e, "CONFIG", self.file))
        self.file.write_text(json.dumps(self.config))

    def test_deny(self):
        for rows in [
            [],
            [dict(user_id=self.uid, company_id=str(uuid4()))],
            [dict(user_id=str(uuid4()), company_id=self.company)],
        ]:
            self.assertIsNone(e.resolve(self.config, self.profile, rows))
        for entry in [
            dict(enabled=False),
            dict(role="owner"),
            dict(role="admin"),
            dict(deny=list(e.TOOLS)),
        ]:
            with patch.dict(self.member, entry):
                self.assertIsNone(e.resolve(self.config, self.profile, self.rows))
        with patch.dict(
            self.config["members"], {str(uuid4()): dict(worker=self.worker)}
        ):
            self.assertIsNone(e.resolve(self.config, self.profile, self.rows))
        self.config["roles"]["employee"].append("gusto_update_payroll")
        self.assertIsNone(e.resolve(self.config, self.profile, self.rows))

    async def test_revocation(self):
        def handle(req):
            self.assertEqual(req.headers["Authorization"], "Bearer a.b.c")
            return httpx.Response(
                200, json=self.profile if req.url.path == "/auth/v1/user" else self.rows
            )

        transport = httpx.MockTransport(handle)
        self.assertEqual(await e.authorize("Bearer a.b.c", transport), self.access)
        self.rows.clear()
        self.assertIsNone(await e.authorize("Bearer a.b.c", transport))
        self.assertIsNone(await e.authorize("Bearer " + "a" * 64, transport))

    def test_output(self):
        row = dict(
            employee_uuid=self.worker,
            policy_uuid=str(uuid4()),
            balance="5.25",
            private="hidden",
        )
        self.assertEqual(
            e.project(self.access, e.PTO, [row]),
            [{"policy": row["policy_uuid"], "balance": "5.25"}],
        )
        with self.assertRaises(PermissionError):
            e.project(self.access, e.PTO, [row, dict(row, employee_uuid=str(uuid4()))])
        schedule = dict(
            uuid=self.schedule,
            frequency="Weekly",
            active=True,
            anchor_pay_date="2026-01-01",
            anchor_end_of_pay_period="2025-12-30",
            private="hidden",
        )
        self.assertNotIn("private", e.project(self.access, e.PAY, schedule))
        with self.assertRaises(PermissionError):
            e.project(self.access, e.PAY, dict(schedule, uuid=str(uuid4())))

    async def test_protocol(self):
        access = e.Access(self.uid, frozenset([e.PTO]), self.worker, None)
        with (
            patch.object(e, "authorize", AsyncMock(return_value=access)) as auth,
            patch("gusto.session") as session,
        ):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=gateway.app),
                base_url="http://localhost",
                headers={"accept": "application/json, text/event-stream"},
            ) as client:

                async def request(method, params):
                    return await client.post(
                        "/employee/mcp",
                        json=dict(jsonrpc="2.0", id=1, method=method, params=params),
                    )

                listing = await request("tools/list", {})
                self.assertEqual(
                    [t["name"] for t in listing.json()["result"]["tools"]], [e.PTO]
                )
                for name, args in [
                    ("gusto_update_payroll", {}),
                    (e.PAY, {}),
                    (e.PTO, {"employee_uuids": "other"}),
                ]:
                    resp = await request("tools/call", dict(name=name, arguments=args))
                    self.assertTrue(resp.json()["result"]["isError"])
                session.assert_not_called()
                auth.return_value = None
                self.assertEqual((await request("tools/list", {})).status_code, 401)

    async def test_positive(self):
        from contextlib import asynccontextmanager

        import gusto
        from mcp.types import CallToolResult, TextContent

        row = dict(
            employee_uuid=self.worker,
            policy_uuid=str(uuid4()),
            balance="5",
            private="private",
        )
        read = AsyncMock(
            return_value=CallToolResult(
                content=[TextContent(type="text", text=json.dumps([row]))]
            )
        )

        @asynccontextmanager
        async def session(*, employee):
            self.assertTrue(employee)
            yield {}, read

        with patch.object(gusto, "session", session):
            output = await e.lookup(self.access, e.PTO, {})
            read.assert_awaited_once_with(
                "get_time_off_balances", {"employee_uuids": self.worker}
            )
            self.assertEqual(output, [dict(policy=row["policy_uuid"], balance="5")])
