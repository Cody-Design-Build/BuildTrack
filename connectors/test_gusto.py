import unittest
import uuid
from unittest.mock import AsyncMock

import gusto
from jsonschema import ValidationError
from mcp.types import CallToolResult


class Payroll(unittest.IsolatedAsyncioTestCase):
    def test_identity(self):
        expected = dict(company="c", owner="a")
        info = dict(
            resource_owner=dict(type="CompanyAdmin", uuid="a"),
            resource=dict(type="Company", uuid="c"),
            accessible_resources=[
                dict(uuid="c", name="Sample Company", resource_type="Company")
            ],
            scope="companies:read payrolls:read pay_schedules:read",
        )
        self.assertEqual(gusto.verify(info, expected), "c")
        self.assertEqual(
            gusto.verify(
                dict(info, scope=info["scope"] + " payrolls:run"), expected, owner=True
            ),
            "c",
        )
        for wrong in [dict(expected, owner="b"), dict(expected, company="d")]:
            with self.assertRaises(PermissionError):
                gusto.verify(info, wrong)
            with self.assertRaises(PermissionError):
                gusto.verify(info, wrong, owner=True)
        with self.assertRaises(PermissionError):
            gusto.verify(dict(info, scope=info["scope"] + " payrolls:run"), expected)
        with self.assertRaises(ValueError):
            gusto.verify(
                dict(info, accessible_resources=info["accessible_resources"] * 2),
                expected,
            )

    async def test_block(self):
        for name in [
            "get_token_info",
            "update_payroll",
            "pay_contractors",
            "record_time",
            "unknown",
        ]:
            with self.assertRaises(PermissionError):
                await gusto.call(name, {})
        self.assertFalse(gusto.allowed({"get_payroll": {}}, "get_payroll"))
        for rule in gusto.POLICY.values():
            self.assertNotIn("company_uuid", rule["fields"])

    async def test_reports(self):
        read = AsyncMock(return_value=CallToolResult(content=[]))
        uid = str(uuid.uuid4())
        with self.assertRaises(ValidationError):
            await gusto.report(
                "payroll_readiness", dict(payroll_uuid=uid, company_uuid="other"), read
            )
        read.assert_not_awaited()
        await gusto.report("payroll_readiness", dict(payroll_uuid=uid), read)
        self.assertEqual(
            [c.args[0] for c in read.await_args_list],
            ["get_payroll", "list_payroll_blockers"],
        )
        with self.assertRaises(ValueError):
            await gusto.report(
                "payroll_comparison", dict(current=uid, previous=uid), read
            )
