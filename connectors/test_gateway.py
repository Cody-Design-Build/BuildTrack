import unittest
from unittest.mock import patch

import gateway
import truss


class Boundary(unittest.IsolatedAsyncioTestCase):
    def test_keys(self):
        clients = {"one": {"token": "a" * 48, "modules": ["truss"]}}
        for value in [b"", b"a" * 48, b"Bearer " + b"b" * 48]:
            self.assertIsNone(gateway.authenticate(value, clients))
        self.assertEqual(
            gateway.authenticate(b"Bearer " + b"a" * 48, clients),
            ("one", ("truss",), False),
        )

    async def test_writes(self):
        with patch.object(truss, "connection") as connection:
            for name in [
                "createActionRequest",
                "createInboundPaymentIntent",
                "updateInboundPaymentIntent",
                "cancelInboundPaymentIntent",
                "createOutboundPaymentIntent",
                "updateOutboundPaymentIntent",
                "cancelOutboundPaymentIntent",
                "futureTool",
            ]:
                with self.assertRaises(PermissionError):
                    await truss.call(name + "ViaIntegration", {})
            connection.assert_not_called()

    @patch.dict("os.environ", BUILDTRACK_OWNER_CLIENT="sample")
    def test_owner_is_explicit_and_client_bound(self):
        for name, role, expected in [
            ("sample", None, False),
            ("sample", "owner", True),
            ("other", "owner", False),
        ]:
            config = {name: dict(token="a" * 48, modules=["truss"], role=role)}
            self.assertIs(
                gateway.authenticate(b"Bearer " + b"a" * 48, config)[2], expected
            )
        self.assertIsNot(
            gateway.server_for("sample", ("truss",), True),
            gateway.server_for("sample", ("truss",), False),
        )

    async def test_owner_call(self):
        from unittest.mock import AsyncMock

        import inventory

        name = truss.UPDATE
        tool = {
            "inputSchema": {
                "type": "object",
                "properties": {"body": {"type": "object"}},
            }
        }
        rule = dict(hash=inventory.fingerprint(tool), mode="approval")
        with (
            patch.object(truss, "connection"),
            patch.object(truss, "catalog", AsyncMock(return_value={name: tool})),
            patch.dict(truss.POLICY, {name: rule}),
            patch.object(truss, "_invoke", AsyncMock()) as send,
        ):
            args = {"body": {"memo": "sample"}}
            await truss.call(name, args, owner=True)
            self.assertEqual(send.await_args.args[1:], (name, args))
            tool["description"] = "changed"
            with self.assertRaises(PermissionError):
                await truss.call(name, args, owner=True)
            send.assert_awaited_once()
