import json
import unittest

import httpx
from jsonschema import ValidationError

import workspace_people_edits as edits

TIMES = {"start": "2026-12-31T08:00:00-08:00", "end": "2026-12-31T09:00:00-08:00"}
EVENT = {
    "id": "event1",
    "etag": '"v1"',
    "organizer": {"self": True},
    "summary": "Walk",
    **{k: {"dateTime": v} for k, v in TIMES.items()},
}
SOURCE = {"type": "CONTACT", "id": "123", "etag": "contact-v1"}
PERSON = {
    "resourceName": "people/c123",
    "metadata": {"sources": [SOURCE]},
    "names": [{"givenName": "Jo", "familyName": "Smith", "middleName": "B"}],
    "emailAddresses": [{"type": "work", "value": "jo@example.test"}],
}


class EditTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.calls = []
        self.current = EVENT
        self.status = 200

        def handler(req):
            if req.method == "GET":
                return httpx.Response(200, json=self.current)
            self.calls.append(req)
            return httpx.Response(self.status, json=self.current)

        self.http = await self.enterAsyncContext(
            httpx.AsyncClient(transport=httpx.MockTransport(handler))
        )

    async def execute(self, name, args):
        card = await edits.preview(self.http, name, args)
        self.assertFalse(self.calls)
        await edits.apply(self.http, name, args, card)
        self.assertEqual(len(self.calls), 1)
        return self.calls[0], card

    async def test_new_event_without_invitations(self):
        req, card = await self.execute(
            "calendar_create_event", {"summary": "Walk", **TIMES}
        )
        self.assertEqual(req.method, "POST")
        self.assertEqual(req.url.params["sendUpdates"], "none")
        self.assertEqual(json.loads(req.content)["start"]["dateTime"], TIMES["start"])
        self.assertIn("Walk", json.dumps(card))

    async def test_invalid_input_rejected_before_network(self):
        for name, args in [
            ("calendar_create_event", dict(summary="Walk", **TIMES, attendees=[])),
            ("calendar_update_event", {"eventId": "../other", "summary": "Walk"}),
            ("calendar_update_event", {"eventId": "abc", "start": TIMES["start"]}),
            (
                "calendar_create_event",
                {"summary": "Walk", "start": TIMES["end"], "end": TIMES["start"]},
            ),
            ("contacts_update", {"resourceName": "people/../", "givenName": "Test"}),
            ("contacts_update", {"resourceName": "people/a", "email": ""}),
            ("contacts_create", {"givenName": "  "}),
            ("contacts_delete", {}),
        ]:
            with self.assertRaises((ValueError, ValidationError)):
                await edits.preview(None, name, args)

    async def test_attendees_and_recurring_events_blocked(self):
        for extra in [
            {"attendees": [{}]},
            {"attendeesOmitted": True},
            {"recurrence": ["weekly"]},
            {"recurringEventId": "series"},
            {"organizer": {}},
        ]:
            self.current = {**EVENT, **extra}
            with self.assertRaises(ValueError):
                await edits.preview(
                    self.http,
                    "calendar_update_event",
                    {"eventId": "event1", "summary": "Visit"},
                )
        self.assertFalse(self.calls)

    async def test_if_match_and_no_retry(self):
        self.status = 412
        with self.assertRaises(httpx.HTTPStatusError):
            await self.execute(
                "calendar_update_event", {"eventId": "event1", "summary": "Visit"}
            )
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.calls[0].headers["If-Match"], EVENT["etag"])
        self.assertEqual(json.loads(self.calls[0].content), {"summary": "Visit"})

    async def test_contact_create(self):
        self.current = PERSON
        req, _ = await self.execute(
            "contacts_create", {"givenName": "Jo", "phone": "555 0100"}
        )
        self.assertEqual(req.url.path, "/v1/people:createContact")
        self.assertEqual(
            json.loads(req.content)["phoneNumbers"], [{"value": "555 0100"}]
        )

    async def test_contact_partial_update(self):
        self.current = PERSON
        req, card = await self.execute(
            "contacts_update",
            {
                "resourceName": "people/c123",
                "givenName": "Jane",
                "email": "new@example.test",
            },
        )
        self.assertIn("jo@example.test", json.dumps(card))
        payload = json.loads(req.content)
        self.assertEqual(payload["metadata"]["sources"], [SOURCE])
        self.assertEqual(
            payload["names"], [{**PERSON["names"][0], "givenName": "Jane"}]
        )
        self.assertEqual(
            payload["emailAddresses"], [{"type": "work", "value": "new@example.test"}]
        )
        self.assertEqual(
            set(req.url.params["updatePersonFields"].split(",")),
            {"names", "emailAddresses"},
        )

    async def test_ambiguous_contact_and_missing_revision(self):
        for extra in [
            {"emailAddresses": [{}] * 2},
            {"metadata": {}},
            {"metadata": {"sources": [SOURCE, SOURCE]}},
        ]:
            self.current = {**PERSON, **extra}
            with self.assertRaises(ValueError):
                await edits.preview(
                    self.http,
                    "contacts_update",
                    {"resourceName": "people/c123", "email": "new@example.test"},
                )
        self.assertFalse(self.calls)
