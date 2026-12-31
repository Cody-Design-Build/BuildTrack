"""Reviewed, versioned edits to the member's primary calendar and saved contacts."""

import re

from jsonschema import Draft202012Validator
from mcp.types import Tool

import workspace_calendar as calendar
import workspace_contacts as contacts

EVENTS = calendar.ROOT + "calendars/primary/events"
TEXT = {"type": "string", "minLength": 1, "maxLength": 256}
EVENT = {
    "summary": TEXT,
    "start": {**calendar.STAMP, "maxLength": 40},
    "end": {**calendar.STAMP, "maxLength": 40},
    "location": TEXT,
    "description": {**TEXT, "maxLength": 2000},
}
PERSON = {
    "givenName": TEXT,
    "familyName": TEXT,
    "email": {**TEXT, "pattern": r"^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$"},
    "phone": {**TEXT, "pattern": r"^[0-9+(). -]{3,40}$"},
}
GROUPS = {
    "givenName": "names",
    "familyName": "names",
    "email": "emailAddresses",
    "phone": "phoneNumbers",
}


def tool(name, description, fields, required):
    return Tool(
        name=name,
        description=description,
        inputSchema={
            "type": "object",
            "properties": fields,
            "required": required,
            "additionalProperties": False,
        },
    )


TOOLS = [
    tool(
        "calendar_create_event",
        "Create a single timed event on the primary calendar without guests.",
        EVENT,
        ["summary", "start", "end"],
    ),
    tool(
        "calendar_update_event",
        "Change a non-recurring timed event you organize on your primary calendar without guests. Supply both start and end to reschedule.",
        {**EVENT, "eventId": {**TEXT, "pattern": "^[a-zA-Z0-9_-]+$"}},
        ["eventId"],
    ),
    tool("contacts_create", "Create a saved Google contact.", PERSON, ["givenName"]),
    tool(
        "contacts_update",
        "Change specified saved contact details by resourceName. A phone or email must be unambiguous.",
        {**PERSON, "resourceName": {"type": "string", "pattern": contacts.RESOURCE}},
        ["resourceName"],
    ),
]
SCHEMAS = {t.name: Draft202012Validator(t.inputSchema) for t in TOOLS}


def validate(name, args):
    if name not in SCHEMAS:
        raise ValueError("Unknown edit")
    SCHEMAS[name].validate(args)
    if not args.keys() & (EVENT.keys() | PERSON.keys()):
        raise ValueError("Specify a change")
    for key, value in args.items():
        if not value.strip() or re.search(
            r"[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]",
            value.replace("\n", "") if key == "description" else value,
        ):
            raise ValueError("Invalid text")
    if "start" in args or "end" in args:
        if "start" not in args or "end" not in args:
            raise ValueError("Supply both start and end")
        calendar.window({"timeMin": args["start"], "timeMax": args["end"]})


async def preview(http, name, args):
    validate(name, args)
    if name.startswith("calendar_"):
        proposed = {k: v for k, v in args.items() if k in EVENT}
        card = {"calendar": "primary", "changes": proposed}
        if "eventId" not in args:
            return card
        response = await http.get(EVENTS + "/" + args["eventId"])
        event = response.raise_for_status().json()
        if (
            event["id"] != args["eventId"]
            or not event.get("etag")
            or not event.get("organizer", {}).get("self")
            or event.get("eventType", "default") != "default"
            or event.get("status") == "cancelled"
            or any(
                event.get(k)
                for k in (
                    "attendees",
                    "attendeesOmitted",
                    "recurrence",
                    "recurringEventId",
                    "locked",
                    "privateCopy",
                )
            )
            or not all("dateTime" in event.get(k, {}) for k in ("start", "end"))
        ):
            raise ValueError("Choose an owned single timed event with no guests")
        return {
            **card,
            "eventId": event["id"],
            "revision": event["etag"],
            "current": {
                k: event[k]
                for k in EVENT
                if k in event and (k != "description" or k in proposed)
            },
        }

    proposed = {k: v for k, v in args.items() if k in PERSON}
    if "resourceName" not in args:
        return {"changes": proposed}
    resource = args["resourceName"]
    response = await http.get(
        contacts.ROOT + resource,
        params={
            "personFields": "metadata,names,emailAddresses,phoneNumbers",
            "sources": "READ_SOURCE_TYPE_CONTACT",
        },
    )
    person = response.raise_for_status().json()
    sources = [
        s
        for s in person.get("metadata", {}).get("sources", [])
        if s["type"] == "CONTACT"
    ]
    if (
        person["resourceName"] != resource
        or len(sources) != 1
        or not sources[0].get("etag")
        or not sources[0].get("id")
    ):
        raise ValueError("Choose one saved contact")
    current = {}
    for group in {"names", *(GROUPS[k] for k in proposed)}:
        values = person.get(group, [])
        if len(values) > 1:
            raise ValueError("Multiple contact values require manual selection")
        current[group] = {
            k: v
            for k, v in (values or [{}])[0].items()
            if k
            not in (
                "metadata",
                "formattedType",
                "canonicalForm",
                "displayName",
                "displayNameLastFirst",
            )
        }
    return {
        "resourceName": resource,
        "sourceId": sources[0]["id"],
        "revision": sources[0]["etag"],
        "current": current,
        "changes": proposed,
    }


async def apply(http, name, args, preview):
    """The supervisor rechecks preview before dispatch. Google enforces the revision at write time."""
    validate(name, args)
    if name.startswith("calendar_"):
        body = {
            k: {"dateTime": v} if k in ("start", "end") else v
            for k, v in preview["changes"].items()
        }
        params = {"sendUpdates": "none", "fields": "id,htmlLink"}
        if "eventId" in args:
            response = await http.patch(
                EVENTS + "/" + args["eventId"],
                json=body,
                params=params,
                headers={"If-Match": preview["revision"]},
            )
        else:
            response = await http.post(EVENTS, json=body, params=params)
        event = response.raise_for_status().json()
        if not event.get("id") or event["id"] != args.get("eventId", event["id"]):
            raise ValueError("Event change unverified")
        return {"eventId": event["id"], "htmlLink": event.get("htmlLink")}

    body = {}
    for key, value in preview["changes"].items():
        group = GROUPS[key]
        entry = body.setdefault(
            group, [dict(preview.get("current", {}).get(group, {}))]
        )[0]
        entry[key if group == "names" else "value"] = value
    if "resourceName" in args:
        mask = ",".join(sorted(body))
        body["metadata"] = {
            "sources": [
                {
                    "type": "CONTACT",
                    "id": preview["sourceId"],
                    "etag": preview["revision"],
                }
            ]
        }
        response = await http.patch(
            contacts.ROOT + args["resourceName"] + ":updateContact",
            params={"updatePersonFields": mask},
            json=body,
        )
    else:
        response = await http.post(contacts.ROOT + "people:createContact", json=body)
    resource = response.raise_for_status().json()["resourceName"]
    if not re.fullmatch(contacts.RESOURCE, resource) or resource != args.get(
        "resourceName", resource
    ):
        raise ValueError("Contact change unverified")
    return {"resourceName": resource}
