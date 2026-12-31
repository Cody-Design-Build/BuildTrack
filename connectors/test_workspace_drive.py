import unittest

import httpx

import workspace_drive as drive


class DriveTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.calls = []
        self.results = []

        def handler(request):
            self.assertEqual(request.method, "GET")
            self.calls.append(request.url)
            return self.results.pop(0)

        self.http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        self.addAsyncCleanup(self.http.aclose)

    async def test_search_and_folder(self):
        page = {"files": [{"id": "abc"}], "nextPageToken": "next"}
        self.results = [httpx.Response(200, json=page) for _ in range(2)]
        result = await drive.read(self.http, "drive_search", {"query": "Joe's \\files"})
        self.assertEqual(result, page)
        self.assertIn(r"name contains 'Joe\'s \\files'", self.calls[0].params["q"])
        await drive.read(
            self.http, "drive_list_folder", {"id": "root", "pageToken": "next"}
        )
        self.assertEqual(
            self.calls[1].params["q"], "trashed = false and 'root' in parents"
        )
        self.assertEqual(self.calls[1].params["pageToken"], "next")

    async def test_native_text(self):
        for kind, name in [("document", "docs_read"), ("presentation", "slides_read")]:
            self.results = [
                httpx.Response(
                    200,
                    json={
                        "id": "abc",
                        "mimeType": "application/vnd.google-apps." + kind,
                    },
                ),
                httpx.Response(200, text="a" * 30000),
            ]
            result = await drive.read(self.http, name, {"id": "abc", "offset": 2})
            self.assertEqual(result["nextOffset"], len(result["text"]) + 2)
            self.assertEqual(self.calls[-1].path, "/drive/v3/files/abc/export")
            self.assertEqual(self.calls[-1].params["mimeType"], "text/plain")

    async def test_bounded_range_and_tab(self):
        self.results = [
            httpx.Response(200, json={"sheets": [{"properties": {"title": "Jim's"}}]}),
            httpx.Response(200, json={"values": [["101"]]}),
        ]
        tabs = await drive.read(self.http, "sheets_list_tabs", {"id": "xyz"})
        self.assertEqual(tabs["tabs"][0]["title"], "Jim's")
        data = await drive.read(
            self.http,
            "sheets_read",
            {
                "id": "xyz",
                "sheet": "Jim's",
                "startColumn": 26,
                "rows": 2,
                "columns": 2,
            },
        )
        self.assertEqual(
            self.calls[-1].path, "/v4/spreadsheets/xyz/values/'Jim''s'!Z1:AA2"
        )
        self.assertEqual(data["values"], [["101"]])

    async def test_reject_unsafe_input_before_request(self):
        for name, args in [
            ("drive_metadata", {"id": "../other"}),
            ("drive_search", {"query": "sample", "url": "https://example.test"}),
            ("sheets_read", {"id": "abc", "sheet": "Budget", "rows": 9999}),
            ("drive_delete", {"id": "abc"}),
        ]:
            with self.assertRaises(ValueError):
                await drive.read(self.http, name, args)
        self.assertFalse(self.calls)

    async def test_mismatch_and_redirect(self):
        self.results = [
            httpx.Response(200, json={"mimeType": "application/pdf"}),
            httpx.Response(302, headers={"Location": "https://example.test"}),
        ]
        with self.assertRaises(ValueError):
            await drive.read(self.http, "docs_read", {"id": "abc"})
        with self.assertRaises(httpx.HTTPStatusError):
            await drive.read(self.http, "drive_metadata", {"id": "abc"})
        self.assertEqual(len(self.calls), 2)
