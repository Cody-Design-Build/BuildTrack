"""Narrow reviewed file edits. Only the connector supplies a verified preview."""

import json
import math
import re
import unicodedata
import uuid
from urllib.parse import quote

from jsonschema import Draft202012Validator
from mcp.types import Tool

from workspace_drive import FILES, ID, SHEETS, column, get

MIME = "application/vnd.google-apps."
DOCS = "https://docs.googleapis.com/v1/documents/"
SLIDES = "https://slides.googleapis.com/v1/presentations/"


def tool(key, description, required, **properties):
    return Tool(
        name=key,
        description=description,
        inputSchema={
            "type": "object",
            "properties": properties,
            "required": list(required),
            "additionalProperties": False,
        },
    )


def string(limit):
    return {"type": "string", "minLength": 1, "maxLength": limit}


CELL = {"anyOf": [string(1000), {"type": "number"}, {"type": "boolean"}]}
TOOLS = [
    tool(
        "drive_create",
        "Create one empty folder, Doc, Sheet or presentation. Defaults to My Drive root.",
        ("kind", "name"),
        kind={
            "type": "string",
            "enum": ["folder", "document", "spreadsheet", "presentation"],
        },
        name=string(200),
        parentId=ID,
    ),
    tool(
        "drive_rename",
        "Rename one file or folder without moving it.",
        ("id", "name"),
        id=ID,
        name=string(200),
    ),
    tool(
        "drive_move",
        "Move one private file you own to a private folder you own in My Drive.",
        ("id", "parentId"),
        id=ID,
        parentId=ID,
    ),
    tool(
        "docs_append",
        "Append exact plain text to the end of the first tab, including any desired leading newline.",
        ("id", "text"),
        id=ID,
        text=string(5000),
    ),
    tool(
        "slides_add",
        "Append one title and body slide.",
        ("id", "title", "body"),
        id=ID,
        title=string(200),
        body=string(3000),
    ),
    tool(
        "sheets_write",
        "Overwrite a rectangle with literal values, not formulas. Row and column numbers start at 1.",
        ("id", "sheet", "startRow", "startColumn", "values"),
        id=ID,
        sheet=string(100),
        startRow={"type": "integer", "minimum": 1, "maximum": 10000000},
        startColumn={"type": "integer", "minimum": 1, "maximum": 18278},
        values={
            "type": "array",
            "minItems": 1,
            "maxItems": 20,
            "items": {"type": "array", "minItems": 1, "maxItems": 10, "items": CELL},
        },
    ),
    *[
        tool(
            prefix + "_replace_text",
            "Replace every exact case-sensitive match across the whole file.",
            ("id", "find", "replace"),
            id=ID,
            find=string(500),
            replace=string(3000),
        )
        for prefix in ("docs", "slides")
    ],
]
SCHEMAS = {t.name: Draft202012Validator(t.inputSchema) for t in TOOLS}


def area(args):
    values = args["values"]
    width = len(values[0])
    row, col = int(args["startRow"]), int(args["startColumn"])
    last_row, last_col = row + len(values) - 1, col + width - 1
    if any(len(r) != width for r in values) or last_col > 18278 or last_row > 10000000:
        raise ValueError("Invalid sheet rectangle")
    title = args["sheet"].replace("'", "''")
    return f"'{title}'!{column(col)}{row}:{column(last_col)}{last_row}"


def validate(name, args):
    if (
        name not in SCHEMAS
        or not SCHEMAS[name].is_valid(args)
        or len(json.dumps(args, ensure_ascii=False, allow_nan=False)) > 8192
    ):
        raise ValueError("Invalid edit")
    for k, value in args.items():
        if k in ("id", "parentId") and not re.fullmatch(ID["pattern"], value):
            raise ValueError("Invalid ID")
        items = [v for row in value for v in row] if k == "values" else [value]
        for item in items:
            if isinstance(item, str) and (
                not item.strip()
                or any(
                    unicodedata.category(c).startswith("C")
                    and not (
                        c == "\n" and k in ("text", "body", "values", "replace", "find")
                    )
                    for c in item
                )
            ):
                raise ValueError("Invalid text")
            if isinstance(item, (int, float)) and (
                abs(item) > 2**53 - 1 or not math.isfinite(item)
            ):
                raise ValueError("Number outside supported range")
    if name == "sheets_write":
        area(args)


def private_item(meta):
    return (meta.get("shared") is False and meta.get("ownedByMe") is True
            and not meta.get("driveId"))


async def preview(http, name, args):
    validate(name, args)
    if name == "drive_create" and "parentId" not in args:
        return {**args, "folder": "My Drive root"}
    key = args.get("id") or args["parentId"]
    meta = await get(
        http,
        FILES + "/" + key,
        fields="id,name,mimeType,version,trashed,shared,ownedByMe,driveId,parents",
        supportsAllDrives=True,
    )
    if meta["id"] != key or meta.get("trashed"):
        raise ValueError("Unavailable file")
    if name == "drive_create":
        if meta["mimeType"] != MIME + "folder":
            raise ValueError("Choose a folder")
        return {
            **args,
            "folder": meta["name"],
            "version": meta["version"],
            "access": "Inherits folder permissions",
            "privateFolder": private_item(meta),
        }
    card = {**args, "currentName": meta["name"], "version": meta["version"]}
    if name == "drive_move":
        parents = meta.get("parents", [])
        if (not private_item(meta) or len(parents) != 1
                or meta["mimeType"] in (MIME + "folder", MIME + "shortcut")
                or args["parentId"] in (parents[0], key)):
            raise ValueError("Choose a private file and a different folder")
        folder = await get(
            http, FILES + "/" + args["parentId"],
            fields="id,name,mimeType,version,trashed,shared,ownedByMe,driveId",
            supportsAllDrives=True,
        )
        if (folder["id"] != args["parentId"] or folder.get("trashed")
                or folder["mimeType"] != MIME + "folder" or not private_item(folder)):
            raise ValueError("Choose a private folder you own")
        return {**card, "previousParent": parents[0], "folder": folder["name"],
                "folderVersion": folder["version"]}
    if name == "drive_rename":
        return card
    prefix = name.split("_")[0]
    kind = {"docs": "document", "slides": "presentation", "sheets": "spreadsheet"}[
        prefix
    ]
    if meta["mimeType"] != MIME + kind:
        raise ValueError("Unexpected file type")
    if name == "sheets_write":
        target = area(args)
        data = await get(
            http,
            SHEETS + key + "/values/" + quote(target, safe=""),
            valueRenderOption="FORMULA",
        )
        if len(json.dumps(data, ensure_ascii=False)) > 10000:
            raise ValueError("Review a smaller range")
        return {
            **card,
            "range": target,
            "currentValues": data.get("values", []),
            "mode": "Overwrite with literal values",
        }
    endpoint = DOCS if prefix == "docs" else SLIDES
    revision = (await get(http, endpoint + key, fields="revisionId"))["revisionId"]
    if not revision:
        raise ValueError("Missing revision")
    where = {"slides_add": "Append slide", "docs_append": "Append to first tab"}
    return {
        **card,
        "scope": where.get(
            name, "All exact, case-sensitive matches in the entire file"
        ),
        "revisionId": revision,
    }


def requests(name, args):
    if name == "docs_append":
        return [{"insertText": {"endOfSegmentLocation": {}, "text": args["text"]}}]
    if name == "slides_add":
        ids = {key: "bt_" + uuid.uuid4().hex for key in ("title", "body")}
        slide = {
            "slideLayoutReference": {"predefinedLayout": "TITLE_AND_BODY"},
            "placeholderIdMappings": [
                {"layoutPlaceholder": {"type": k.upper(), "index": 0}, "objectId": v}
                for k, v in ids.items()
            ],
        }
        return [{"createSlide": slide}] + [
            {"insertText": {"objectId": v, "text": args[k], "insertionIndex": 0}}
            for k, v in ids.items()
        ]
    return [
        {
            "replaceAllText": {
                "containsText": {"text": args["find"], "matchCase": True},
                "replaceText": args["replace"],
            }
        }
    ]


async def apply(http, name, args, preview):
    validate(name, args)
    if any(preview.get(k) != v for k, v in args.items()):
        raise ValueError("Review changed")
    if name == "drive_move":
        response = await http.patch(
            FILES + "/" + args["id"],
            params={"addParents": args["parentId"], "removeParents": preview["previousParent"],
                    "fields": "id,name,parents,webViewLink"},
            json={},
        )
        item = response.raise_for_status().json()
        if item["id"] != args["id"] or item["parents"] != [args["parentId"]]:
            raise ValueError("Could not verify Drive move")
        return item
    if name in ("drive_create", "drive_rename"):
        data = {"name": args["name"]}
        creating = name == "drive_create"
        if creating:
            data["mimeType"] = MIME + args["kind"]
            if "parentId" in args:
                data["parents"] = [args["parentId"]]
        result = await http.request(
            "POST" if creating else "PATCH",
            FILES if creating else FILES + "/" + args["id"],
            params={"fields": "id,name,webViewLink", "supportsAllDrives": True},
            json=data,
        )
        item = result.raise_for_status().json()
        if (
            not item.get("id")
            or item["name"] != args["name"]
            or (not creating and item["id"] != args["id"])
        ):
            raise ValueError("Could not verify Drive response")
        return item
    key = args["id"]
    if name == "sheets_write":
        response = await http.put(
            SHEETS + key + "/values/" + quote(area(args), safe=""),
            params={"valueInputOption": "RAW"},
            json={"values": args["values"]},
        )
        result = response.raise_for_status().json()
        if result["updatedCells"] != sum(map(len, args["values"])):
            raise ValueError("Unexpected updated cell count")
        return result
    endpoint = DOCS if name.startswith("docs_") else SLIDES
    response = await http.post(
        endpoint + key + ":batchUpdate",
        json={
            "requests": requests(name, args),
            "writeControl": {"requiredRevisionId": preview["revisionId"]},
        },
    )
    return response.raise_for_status().json()
