import unittest
from unittest.mock import AsyncMock, patch
from types import SimpleNamespace
from mcp.types import Tool
import workspace_edits as edits


class Review(unittest.IsolatedAsyncioTestCase):
    async def test_preview_binds_target_input_and_current_state(self):
        module = SimpleNamespace(preview=AsyncMock(return_value={"current": "one"}),
                                 apply=AsyncMock(return_value={"saved": True}))
        tool = Tool(name="example", inputSchema={"type":"object", "properties":{"value":{"type":"string"}}, "required":["value"], "additionalProperties":False})
        with patch.dict(edits.EDITS, {"example": (tool,module)}):
            args = {"value": "test"}
            async def run(name, data, binding="a"):
                return await edits.run(None, "me@example.test", binding, name, data)
            result = await run(edits.PREVIEW.name, {"name":"example","args":args})
            self.assertEqual(result["preview"]["account"],"me@example.test")
            approved = dict(args, reviewRevision=result["revision"])
            for data, binding in [(approved,"b"), (dict(approved,value="changed"),"a")]:
                with self.assertRaises(PermissionError):
                    await run("example",data,binding)
            module.apply.assert_not_awaited()
            await run("example",approved)
            module.apply.assert_awaited_once()
            module.preview.return_value = {"current":"changed"}
            with self.assertRaises(PermissionError):
                await run("example",approved)
            module.apply.assert_awaited_once()
