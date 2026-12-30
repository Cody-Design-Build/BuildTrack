"""Single-message changes with a separate, mailbox-backed preview."""

import re

import httpx
from mcp.types import Tool

import gmail

SCOPE = "https://www.googleapis.com/auth/gmail.modify"
# Gmail label operations follow Google Workspace MCP's modify_gmail_message_labels.
ACTIONS = {
    "archive": ("INBOX", False),
    "move_to_inbox": ("INBOX", True),
    "mark_read": ("UNREAD", False),
    "mark_unread": ("UNREAD", True),
    "trash": ("TRASH", True),
    "restore": ("TRASH", False),
    "add_label": (None, True),
    "remove_label": (None, False),
}
ID = r"^[a-zA-Z0-9_-]{1,512}$"
LABEL = r"^(Label_[a-zA-Z0-9_-]{1,128}|STARRED|IMPORTANT)$"
TOOLS = [
    Tool(
        name=name,
        description=description,
        inputSchema={
            "type": "object",
            "additionalProperties": False,
            "required": ["id", "action"],
            "properties": {
                "id": {"type": "string", "pattern": ID},
                "action": {"type": "string", "enum": list(ACTIONS)},
                "labelId": {
                    "type": "string",
                    "pattern": LABEL,
                    "description": "Required only for add_label or remove_label.",
                },
            },
        },
    )
    for name, description in [
        ("gmail_preview_modify", "Look up the exact message and label for review."),
        (
            "gmail_modify_message",
            "Change one message after review. Restore removes it from Trash.",
        ),
    ]
]


async def run(access, account, name, args):
    message_id, action = args["id"], args["action"]
    if not re.fullmatch(ID, message_id) or action not in ACTIONS:
        raise ValueError
    label, adding = ACTIONS[action]
    if label is None:
        label = args.get("labelId", "")
        if not re.fullmatch(LABEL, label):
            raise ValueError
    elif "labelId" in args:
        raise ValueError
    async with httpx.AsyncClient(
        trust_env=False, timeout=15, headers={"Authorization": "Bearer " + access}
    ) as http:
        if await gmail.profile(http) != account:
            raise PermissionError
        url = gmail.ROOT + "messages/" + message_id
        if name == "gmail_preview_modify":
            response = await http.get(
                url,
                params={"format": "metadata", "metadataHeaders": ["Subject", "From"]},
            )
            msg = response.raise_for_status().json()
            if msg["id"] != message_id:
                raise ValueError
            headers = {
                h["name"].lower(): h["value"] for h in msg["payload"].get("headers", [])
            }
            preview = {
                **args,
                "account": account,
                "from": headers.get("from", ""),
                "subject": headers.get("subject", ""),
            }
            if "labelId" in args:
                response = await http.get(gmail.ROOT + "labels/" + label)
                data = response.raise_for_status().json()
                if data["id"] != label:
                    raise ValueError
                preview["labelName"] = data["name"]
            return preview
        if name != "gmail_modify_message":
            raise PermissionError
        if label == "TRASH":
            verb, body = ("trash" if adding else "untrash"), None
        else:
            verb = "modify"
            body = {("addLabelIds" if adding else "removeLabelIds"): [label]}
        response = await http.post(url + "/" + verb, json=body)
        msg = response.raise_for_status().json()
        if msg["id"] != message_id or (label in msg.get("labelIds", [])) != adding:
            raise ValueError
        return {**args, "verified": True}
