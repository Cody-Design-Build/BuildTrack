import unittest

import httpx

import workspace_contacts as contacts


class ContactTests(unittest.IsolatedAsyncioTestCase):
    async def test_search_warms_then_reads_saved_contacts(self):
        calls = []

        def handler(req):
            calls.append(req)
            self.assertEqual(req.url.host, "people.googleapis.com")
            self.assertEqual(req.url.path, "/v1/people:searchContacts")
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "person": {
                                "resourceName": "people/c123",
                                "names": [{"displayName": "Sample"}],
                                "photos": [{"url": "hidden"}],
                            }
                        }
                    ]
                },
            )

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            result = await contacts.read(client, "contacts_search", {"query": "Sample"})
        self.assertEqual([c.url.params["query"] for c in calls], ["", "Sample"])
        self.assertEqual(result["contacts"][0]["resourceName"], "people/c123")
        self.assertNotIn("hidden", str(result))

    async def test_details(self):
        def handler(req):
            self.assertEqual(req.url.path, "/v1/people/c123")
            self.assertEqual(req.url.params["sources"], "READ_SOURCE_TYPE_CONTACT")
            return httpx.Response(
                200,
                json={
                    "resourceName": "people/c123",
                    "emailAddresses": [{"value": "one@example.test"}],
                },
            )

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            result = await contacts.read(
                client, "contacts_get", {"resourceName": "people/c123"}
            )
        self.assertIn("one@example.test", str(result))

    async def test_invalid_resource_and_empty_search(self):
        for name, args in [
            ("contacts_get", {"resourceName": "people/../other"}),
            ("contacts_search", {"query": " "}),
            ("contacts_delete", {}),
        ]:
            with self.assertRaises(ValueError):
                await contacts.read(None, name, args)
