import json
import unittest

import httpx

import workspace_file_edits as files


class FileEdits(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.calls = []
        self.results = []

        def respond(request):
            self.calls.append(request)
            return httpx.Response(200, json=self.results.pop(0))

        self.http = httpx.AsyncClient(transport=httpx.MockTransport(respond))
        self.addAsyncCleanup(self.http.aclose)

    def meta(self, kind):
        return {
            "id": "demo",
            "name": "Example",
            "version": "3",
            "mimeType": files.MIME + kind,
        }

    async def run_edit(self, name, args):
        preview = await files.preview(self.http, name, args)
        self.assertFalse(any(r.method != "GET" for r in self.calls))
        result = await files.apply(self.http, name, args, preview)
        return preview, json.loads(self.calls[-1].content), result

    async def test_create_in_an_existing_folder(self):
        self.results = [self.meta("folder"), {"id": "new", "name": "Notes"}]
        preview, request, result = await self.run_edit(
            "drive_create", {"parentId": "demo", "kind": "document", "name": "Notes"}
        )
        self.assertEqual(
            request,
            {"name": "Notes", "parents": ["demo"], "mimeType": files.MIME + "document"},
        )
        self.assertEqual(preview["folder"], "Example")
        self.assertEqual(result["id"], "new")

    async def test_folder_privacy_requires_positive_evidence(self):
        for fields, private in [
            ({}, False),
            ({"ownedByMe": True, "shared": True}, False),
            ({"ownedByMe": True, "shared": False, "driveId": "team"}, False),
            ({"ownedByMe": True, "shared": False}, True),
        ]:
            self.results = [{**self.meta("folder"), **fields}]
            card = await files.preview(self.http, "drive_create", {
                "parentId": "demo", "kind": "folder", "name": "Example",
            })
            self.assertIs(card["privateFolder"], private)

    async def test_move_only_between_private_locations(self):
        source = dict(self.meta("document"), parents=["old"], ownedByMe=True, shared=False)
        target = dict(self.meta("folder"), id="new", ownedByMe=True, shared=False)
        args = {"id": "demo", "parentId": "new"}
        for bad_source, bad_target in [
            (dict(source, shared=True), target),
            (dict(source, mimeType=files.MIME + "folder"), target),
            (source, dict(target, shared=True)),
            (source, dict(target, ownedByMe=False)),
            (source, dict(target, trashed=True)),
        ]:
            self.results = [bad_source, bad_target]
            with self.assertRaises(ValueError):
                await files.preview(self.http, "drive_move", args)
        self.results = [source, target, {"id": "demo", "parents": ["new"]}]
        await self.run_edit("drive_move", args)
        req = self.calls[-1]
        self.assertEqual(req.method, "PATCH")
        self.assertEqual(req.url.params["removeParents"], "old")
        self.assertEqual(req.url.params["addParents"], "new")

    async def test_rename(self):
        self.results = [self.meta("folder"), {"id": "demo", "name": "New"}]
        preview, request, _ = await self.run_edit(
            "drive_rename", {"id": "demo", "name": "New"}
        )
        self.assertEqual(request, {"name": "New"})
        self.assertEqual(preview["currentName"], "Example")
        self.assertEqual(self.calls[-1].method, "PATCH")

    async def test_sheet_is_literal_and_target_is_exact(self):
        self.results = [
            self.meta("spreadsheet"),
            {"values": [["=1+1"]]},
            {"updatedCells": 2},
        ]
        args = {
            "id": "demo",
            "sheet": "May's",
            "startRow": 2,
            "startColumn": 26,
            "values": [["=1", False]],
        }
        preview, request, _ = await self.run_edit("sheets_write", args)
        get, put = self.calls[-2:]
        self.assertEqual(preview["currentValues"], [["=1+1"]])
        self.assertEqual(get.url.params["valueRenderOption"], "FORMULA")
        self.assertEqual(put.url.path, get.url.path)
        self.assertTrue(put.url.path.endswith("/'May''s'!Z2:AA2"))
        self.assertEqual(put.url.params["valueInputOption"], "RAW")
        self.assertEqual(request["values"], args["values"])

    async def test_uses_reviewed_revision(self):
        for kind, name, args, key in [
            ("document", "docs_append", {"text": "New"}, "insertText"),
            (
                "document",
                "docs_replace_text",
                {"find": "A", "replace": "B"},
                "replaceAllText",
            ),
            (
                "presentation",
                "slides_replace_text",
                {"find": "A", "replace": "B"},
                "replaceAllText",
            ),
            (
                "presentation",
                "slides_add",
                {"title": "Title", "body": "Text"},
                "createSlide",
            ),
        ]:
            self.calls.clear()
            self.results = [
                self.meta(kind),
                {"revisionId": "revision"},
                {"replies": [{key: {"occurrencesChanged": 1}}]},
            ]
            preview, request, _ = await self.run_edit(name, dict(id="demo", **args))
            self.assertEqual(
                request["writeControl"], {"requiredRevisionId": "revision"}
            )
            self.assertIn(key, request["requests"][0])
            self.assertEqual(preview["currentName"], "Example")

    async def test_rejects_mismatched_types_and_unsafe_edits(self):
        for name, args in [
            ("drive_rename", {"id": "../x", "name": "X"}),
            ("drive_create", {"kind": "folder", "name": "X", "owners": ["other"]}),
            (
                "sheets_write",
                {
                    "id": "demo",
                    "sheet": "X",
                    "startRow": 1,
                    "startColumn": 1,
                    "values": [[1], [1, 2]],
                },
            ),
            ("docs_append", {"id": "demo", "text": "\u202ehidden"}),
            ("drive_delete", {"id": "demo"}),
        ]:
            with self.assertRaises(ValueError):
                await files.preview(self.http, name, args)
        self.assertFalse(self.calls)
        self.results = [self.meta("folder")]
        with self.assertRaises(ValueError):
            await files.preview(
                self.http, "docs_append", {"id": "demo", "text": "Example"}
            )
