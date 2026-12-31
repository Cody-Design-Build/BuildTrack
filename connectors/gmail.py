"""Gmail adapter. All requests are scoped to the token owner."""

import base64
import hashlib
import re
from email.message import EmailMessage
from email.policy import SMTP
from email.utils import getaddresses

import gmail_reads

import httpx
from mcp.types import Tool

ROOT = gmail_reads.ROOT
READ_SCOPE = "https://www.googleapis.com/auth/gmail.readonly"
SCOPE = READ_SCOPE + " https://www.googleapis.com/auth/gmail.compose"


def tool(name, description, fields, required):
    return Tool(
        name=name,
        description=description,
        inputSchema={
            "type": "object",
            "additionalProperties": False,
            "required": required,
            "properties": {
                field: {"type": "string", "minLength": 1, "maxLength": 2048}
                for field in fields
            },
        },
    )


TOOLS = [
    tool(
        "gmail_search",
        "Search this mailbox with a Gmail query. Returns message IDs and an optional next page token.",
        ["query", "pageToken"],
        ["query"],
    ),
    *gmail_reads.TOOLS,
]


async def profile(http):
    return (await http.get(ROOT + "profile")).raise_for_status().json()["emailAddress"]


async def read(access, account, name, args):
    async with httpx.AsyncClient(
        trust_env=False, timeout=15, headers={"Authorization": "Bearer " + access}
    ) as http:
        if await profile(http) != account:
            raise PermissionError
        if name == "gmail_search":
            params = {"q": args["query"], "maxResults": 25}
            if "pageToken" in args:
                params["pageToken"] = args["pageToken"]
            return (
                (await http.get(ROOT + "messages", params=params))
                .raise_for_status()
                .json()
            )
        return await gmail_reads.read(http, name, args)


def write_tool(name, description, fields, required=None):
    return Tool(
        name=name,
        description=description,
        inputSchema={
            "type": "object",
            "additionalProperties": False,
            "required": required or list(fields),
            "properties": fields,
        },
    )


ADDRESS = r"^[A-Za-z0-9_.%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$"
ADDRESSES = {
    "type": "array",
    "maxItems": 20,
    "uniqueItems": True,
    "items": {"type": "string", "maxLength": 254, "pattern": ADDRESS},
}
GMAIL_ID = gmail_reads.ID

WRITES = [
    # Internal preparation shares the reviewed route and connection binding.
    write_tool(
        "gmail_prepare_reply",
        "Read authoritative recipients and thread details for a reply.",
        {"messageId": GMAIL_ID, "replyAll": {"type": "boolean"}},
    ),
    write_tool(
        "gmail_create_draft",
        "Save an unsent Gmail draft, optionally with a proposal PDF.",
        {
            "to": {**ADDRESSES, "minItems": 1},
            "cc": ADDRESSES,
            "bcc": ADDRESSES,
            "replyTo": GMAIL_ID,
            "replyAll": {"type": "boolean"},
            "threadId": GMAIL_ID,
            "subject": {"type": "string", "minLength": 1, "maxLength": 200},
            "body": {"type": "string", "minLength": 1, "maxLength": 6000},
            "filename": {
                "type": "string",
                "pattern": r"^[A-Za-z0-9_-][A-Za-z0-9_ .-]{0,119}\.pdf$",
            },
            "pdf": {"type": "string", "maxLength": 11184812},
        },
        ["to", "subject", "body"],
    ),
    write_tool(
        "gmail_send_draft",
        "Send only the approved Gmail draft revision.",
        {
            "draftId": {"type": "string", "pattern": "^[A-Za-z0-9_-]{1,512}$"},
            "digest": {"type": "string", "pattern": "^[a-f0-9]{64}$"},
        },
    ),
]


# Adapted from Taylor Wilsdon's google_workspace_mcp/gmail/gmail_helpers.py
# (_derive_reply_headers and _derive_reply_all_recipients), MIT.
async def prepare_reply(http, account, message_id, reply_all):
    if not re.fullmatch(GMAIL_ID["pattern"], message_id):
        raise PermissionError
    response = await http.get(
        ROOT + "messages/" + message_id, params={"format": "metadata"}
    )
    item = response.raise_for_status().json()
    if item["id"] != message_id or {"DRAFT", "TRASH"}.intersection(
        item.get("labelIds", [])
    ):
        raise PermissionError
    headers = {}
    for header in item["payload"]["headers"]:
        name = header["name"].lower()
        if name in (
            "from",
            "reply-to",
            "to",
            "cc",
            "subject",
            "message-id",
            "references",
            "in-reply-to",
        ):
            if name in headers:
                raise PermissionError
            headers[name] = header["value"].strip()

    seen = {account.lower()}

    def recipients(values):
        result = []
        for _, address in getaddresses(values):
            if not re.fullmatch(ADDRESS, address) or len(address) > 254:
                raise PermissionError
            if address.lower() not in seen:
                seen.add(address.lower())
                result.append(address)
        if len(result) > 20:
            raise PermissionError
        return result

    to = recipients([headers.get("reply-to") or headers["from"]])
    if not to:
        raise PermissionError
    cc = (
        recipients([headers[k] for k in ("to", "cc") if k in headers])
        if reply_all
        else []
    )
    subject = headers.get("subject", "")
    if not subject.lower().startswith("re:"):
        subject = "Re: " + subject
    if len(subject) > 200 or re.search(r"[\x00-\x1f\x7f]", subject):
        raise PermissionError
    parent = headers["message-id"]
    pattern = r"<[^<>\s]+@[^<>\s]+>"
    if not re.fullmatch(pattern, parent):
        raise PermissionError
    chain = re.findall(pattern, headers.get("references", ""))
    if not chain:
        parents = re.findall(pattern, headers.get("in-reply-to", ""))
        if len(parents) == 1:
            chain = parents
    if parent not in chain:
        chain.append(parent)
    return {
        "to": to,
        "cc": cc,
        "subject": subject,
        "replyTo": message_id,
        "replyAll": reply_all,
        "threadId": item["threadId"],
    }, {"In-Reply-To": parent, "References": " ".join(chain)}


def revision(account, draft):
    # Gmail replaces the immutable message ID on every edit, keeping the draft ID.
    return hashlib.sha256(
        f"{account}\0{draft['id']}\0{draft['message']['id']}".encode()
    ).hexdigest()


async def write(access, account, name, args):
    async with httpx.AsyncClient(
        trust_env=False, timeout=25, headers={"Authorization": "Bearer " + access}
    ) as http:
        if await profile(http) != account:
            raise PermissionError
        if name == "gmail_prepare_reply":
            preview, _ = await prepare_reply(
                http, account, args["messageId"], args["replyAll"]
            )
            return {"from": account, **preview}
        if name == "gmail_create_draft":
            msg = EmailMessage(policy=SMTP)
            msg["From"] = account
            message = {}
            if {"replyTo", "threadId", "replyAll"}.intersection(args):
                preview, headers = await prepare_reply(
                    http, account, args["replyTo"], args["replyAll"]
                )
                if any(args.get(k) != v for k, v in preview.items()):
                    raise PermissionError
                message["threadId"] = preview["threadId"]
                for header, value in headers.items():
                    msg[header] = value
            for header in ("To", "Cc", "Bcc"):
                addresses = args.get(header.lower(), [])
                if addresses:
                    msg[header] = ", ".join(addresses)
                    if [a.addr_spec for a in msg[header].addresses] != addresses:
                        raise ValueError
            msg["Subject"] = args["subject"]
            if str(msg["Subject"]) != args["subject"]:
                raise ValueError
            msg.set_content(args["body"])
            if "pdf" in args or "filename" in args:
                pdf = base64.b64decode(args["pdf"], validate=True)
                if len(pdf) > 8 * 1024 * 1024 or not pdf.startswith(b"%PDF-"):
                    raise ValueError
                msg.add_attachment(
                    pdf,
                    maintype="application",
                    subtype="pdf",
                    filename=args["filename"],
                )
            message["raw"] = base64.urlsafe_b64encode(msg.as_bytes()).decode()
            response = await http.post(ROOT + "drafts", json={"message": message})
            draft = response.raise_for_status().json()
            return {
                "draftId": draft["id"],
                "digest": revision(account, draft),
                "from": account,
                **{k: v for k, v in args.items() if k != "pdf"},
            }
        if name != "gmail_send_draft" or not re.fullmatch(
            "[A-Za-z0-9_-]+", args["draftId"]
        ):
            raise PermissionError
        response = await http.get(
            ROOT + "drafts/" + args["draftId"], params={"format": "raw"}
        )
        draft = response.raise_for_status().json()
        if (
            draft["id"] != args["draftId"]
            or revision(account, draft) != args["digest"]
            or not draft["message"].get("raw")
        ):
            raise PermissionError
        # Supply the reviewed message explicitly so concurrent edits cannot change delivery.
        response = await http.post(
            ROOT + "drafts/send",
            json={
                "id": draft["id"],
                "message": {
                    k: draft["message"][k]
                    for k in ("raw", "threadId")
                    if k in draft["message"]
                },
            },
        )
        sent = response.raise_for_status().json()
        result = {"messageId": sent["id"]}
        if sent.get("threadId"):
            result["threadId"] = sent["threadId"]
        return result
