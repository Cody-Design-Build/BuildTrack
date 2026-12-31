import json
import unittest

import httpx

import workspace_calendar as calendar

WINDOW = {
    "timeMin": "2026-01-01T08:00:00-08:00",
    "timeMax": "2026-01-02T08:00:00-08:00",
}


class CalendarTests(unittest.IsolatedAsyncioTestCase):
    async def run_tool(self, name, args, data):
        calls = []

        def handler(req):
            calls.append(req)
            return httpx.Response(200, json=data)

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            result = await calendar.read(client, name, args)
        self.assertEqual(len(calls), 1)
        req = calls[0]
        self.assertEqual(req.url.host, "www.googleapis.com")
        return result, req

    async def test_list_and_search(self):
        result, req = await self.run_tool(
            "calendar_list",
            {"pageToken": "next"},
            {"items": [{"id": "sample"}], "nextPageToken": "two"},
        )
        self.assertEqual(req.url.path, "/calendar/v3/users/me/calendarList")
        self.assertEqual(req.url.params["pageToken"], "next")
        self.assertEqual(result["nextPageToken"], "two")
        result, req = await self.run_tool(
            "calendar_events",
            {
                **WINDOW,
                "query": "site + visit",
                "calendarId": "team#calendar@example.test",
            },
            {"items": [{"id": "sample", "start": {"date": "2026-01-01"}}]},
        )
        self.assertEqual(
            req.url.path, "/calendar/v3/calendars/team#calendar@example.test/events"
        )
        self.assertEqual(req.url.params["timeMin"], WINDOW["timeMin"])
        self.assertEqual(req.url.params["singleEvents"], "true")
        self.assertEqual(req.url.params["q"], "site + visit")
        self.assertEqual(result["items"][0]["start"]["date"], "2026-01-01")

    async def test_event(self):
        _, req = await self.run_tool(
            "calendar_event", {"eventId": "abc_123"}, {"id": "abc_123"}
        )
        self.assertEqual(req.url.path, "/calendar/v3/calendars/primary/events/abc_123")

    async def test_availability(self):
        data = {"calendars": {"primary": {"busy": []}}}
        result, req = await self.run_tool("calendar_free_busy", WINDOW, data)
        self.assertEqual(req.url.path, "/calendar/v3/freeBusy")
        self.assertEqual(
            json.loads(req.content), {**WINDOW, "items": [{"id": "primary"}]}
        )
        self.assertEqual(result, data)
        with self.assertRaises(ValueError):
            await self.run_tool(
                "calendar_free_busy",
                WINDOW,
                {"calendars": {"primary": {"errors": [{"reason": "notFound"}]}}},
            )

    async def test_invalid_inputs_do_not_call_google(self):
        for tool, args in [
            ("calendar_events", {**WINDOW, "timeMin": "2026-01-01T00:00:00"}),
            ("calendar_free_busy", {**WINDOW, "timeMax": WINDOW["timeMin"]}),
            ("calendar_events", {**WINDOW, "timeMax": "2027-01-01T00:00:00Z"}),
            ("calendar_event", {"eventId": "../../other"}),
            ("calendar_events", {**WINDOW, "calendarId": ".."}),
            ("calendar_delete", {}),
        ]:
            with self.assertRaises(ValueError):
                await calendar.read(None, tool, args)
