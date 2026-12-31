"""Private supervisor operations. A revision binds a one-time decision to its preview."""

import hashlib
import json
import secrets

from jsonschema import Draft202012Validator
from mcp.types import Tool

import workspace_file_edits
import workspace_people_edits

EDITS = {
    tool.name: (tool, module)
    for module in (workspace_file_edits, workspace_people_edits)
    for tool in module.TOOLS
}

PREVIEW = Tool(
    name="workspace_preview_edit",
    description="Prepare an account-bound review without changing Google data.",
    inputSchema={
        "type": "object",
        "required": ["name", "args"],
        "additionalProperties": False,
        "properties": {"name": {"enum": list(EDITS)}, "args": {"type": "object"}},
    },
)


def tools(connection):
    binding = {"buildtrack/connection": connection}
    yield PREVIEW.model_copy(update={"meta": binding})
    for tool, _ in EDITS.values():
        schema = tool.inputSchema
        yield tool.model_copy(update={
            "meta": {**binding, "buildtrack/workspaceEdit": True},
            "inputSchema": {
                **schema,
                "required": [*schema.get("required", []), "reviewRevision"],
                "properties": {
                    **schema["properties"],
                    "reviewRevision": {"type": "string", "pattern": "^[a-f0-9]{64}$"},
                },
            },
        })


async def run(http, account, connection, name, data):
    reviewing = name == PREVIEW.name
    if reviewing:
        name, args = data["name"], data["args"]
    else:
        args = dict(data)
        expected = args.pop("reviewRevision")
    tool, module = EDITS[name]
    Draft202012Validator(tool.inputSchema).validate(args)
    current = await module.preview(http, name, args)
    card = {"account": account, "action": name, **current}
    raw = json.dumps([connection, args, card], sort_keys=True, allow_nan=False)
    revision = hashlib.sha256(raw.encode()).hexdigest()
    if reviewing:
        return {"preview": card, "revision": revision}
    if not secrets.compare_digest(expected, revision):
        raise PermissionError
    return await module.apply(http, name, args, current)
