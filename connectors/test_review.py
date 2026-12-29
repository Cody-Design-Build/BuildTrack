import tempfile
import unittest
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from unittest.mock import AsyncMock, patch

import inventory
import review
import truss
from jsonschema import ValidationError
from mcp.types import CallToolResult


@asynccontextmanager
async def connection():
    yield None


class Review(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.args = {"uid": str(uuid.uuid4()), "memo": "Sample"}
        self.tools = {
            truss.GET: {"inputSchema": {"properties": {"uid": {}}}},
            truss.UPDATE: {"inputSchema": {"properties": {"uid": {}, "body": {}}}},
        }
        policy = {
            k: dict(truss.POLICY[k], hash=inventory.fingerprint(v))
            for k, v in self.tools.items()
        }
        self.enterContext(patch.object(truss, "POLICY", policy))
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(inventory, "ROOT", self.root))
        self.enterContext(patch.object(truss, "connection", connection))
        self.enterContext(
            patch.object(truss, "catalog", AsyncMock(return_value=self.tools))
        )
        self.write = self.enterContext(
            patch.object(
                truss, "_invoke", AsyncMock(return_value=CallToolResult(content=[]))
            )
        )
        self.get = self.enterContext(
            patch.object(review, "snapshot", AsyncMock(return_value={"memo": "old"}))
        )
        self.enterContext(patch("sys.stdin.isatty", return_value=True))
        self.enterContext(patch("builtins.input", return_value="APPLY"))

    def test_fields(self):
        for args in [
            dict(self.args, total=5),
            dict(self.args, body={"memo": "bad"}),
            dict(self.args, memo=" "),
            dict(self.args, memo="a" * 501),
            dict(self.args, uid="bad"),
        ]:
            with self.assertRaises(ValidationError):
                review.validate(self.tools, args)
        rule = dict(truss.POLICY[truss.GET], fields=[])
        with self.assertRaises(ValidationError):
            inventory.check(self.tools[truss.GET], rule, {"uid": "hidden"})

    async def test_drift(self):
        self.tools[truss.UPDATE]["description"] = "changed"
        self.tools["newTool"] = {}
        self.assertEqual(len(await truss.discover()), 1)
        with self.assertRaises(PermissionError):
            review.validate(self.tools, self.args)
        self.assertIn(
            "changed | blocked", inventory.report("test", self.tools, truss.POLICY)
        )

    async def proposal(self):
        result = await truss.call(truss.MEMO, self.args)
        self.write.assert_not_awaited()
        return result.content[0].text.split()[-1]

    async def test_once(self):
        key = await self.proposal()
        self.get.side_effect = [{"memo": "old"}, {"memo": "Sample"}]
        await review.approve(key)
        self.write.assert_awaited_once_with(
            None, truss.UPDATE, {"uid": self.args["uid"], "body": {"memo": "Sample"}}
        )
        with self.assertRaises(FileNotFoundError):
            await review.approve(key)

    async def test_stale(self):
        key = await self.proposal()
        self.get.return_value = {"memo": "edited"}
        with self.assertRaises(SystemExit):
            await review.approve(key)
        with patch("time.time", return_value=1e12):
            with self.assertRaises(SystemExit):
                await review.approve(key)
        self.write.assert_not_awaited()
