import base64
import unittest

import httpx

import gmail_reads as mail


def part(kind, text):
    return {
        "mimeType": kind,
        "body": {"data": base64.urlsafe_b64encode(text.encode()).decode().rstrip("=")},
    }


def message(payload):
    return {"id": "m", "threadId": "t", "payload": payload, "labelIds": ["INBOX"]}


class GmailReads(unittest.IsolatedAsyncioTestCase):
    async def get(self, tool, args, path, result, params=None):
        def handler(request):
            self.assertEqual(request.method, "GET")
            self.assertEqual(str(request.url).split("?")[0], mail.ROOT + path)
            self.assertEqual(dict(request.url.params), params or {})
            return httpx.Response(200, json=result)

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            return await mail.read(http, tool, args)

    async def test_nested_attachment_and_plain_alternative(self):
        attachment = dict(
            part("text/plain", "should stay private"), filename="test.txt"
        )
        attachment["body"].update(attachmentId="file", size=19)
        msg = message(
            {
                "parts": [
                    {
                        "parts": [
                            part("text/html", "duplicate"),
                            part("text/plain", "Café"),
                        ]
                    },
                    attachment,
                ]
            }
        )
        view = await self.get("gmail_read", {"id": "m"}, "messages/m", msg)
        self.assertEqual(view["text"], "Café")
        self.assertEqual(
            view["attachments"],
            [
                {
                    "filename": "test.txt",
                    "mimeType": "text/plain",
                    "size": 19,
                    "attachmentId": "file",
                }
            ],
        )
        self.assertNotIn("should stay private", str(view))

    async def test_html_draft(self):
        draft = {
            "id": "d",
            "message": message(
                part(
                    "text/html",
                    "<style>secret</style><p>Hi &amp; bye</p><div>Next</div>",
                )
            ),
        }
        view = await self.get("gmail_read_draft", {"id": "d"}, "drafts/d", draft)
        self.assertEqual(view["draftId"], "d")
        self.assertEqual(view["text"], "Hi & bye\nNext")

    async def test_thread_and_continuation(self):
        msg = message(part("text/plain", "a" * 30000 + "end"))
        thread = await self.get(
            "gmail_read_thread",
            {"id": "t"},
            "threads/t",
            {"id": "t", "messages": [msg]},
        )
        first = thread["messages"][0]
        self.assertTrue(first["partial"])
        rest = await self.get(
            "gmail_read", {"id": "m", "offset": first["nextOffset"]}, "messages/m", msg
        )
        last = await self.get(
            "gmail_read", {"id": "m", "offset": rest["nextOffset"]}, "messages/m", msg
        )
        self.assertEqual(
            first["text"] + rest["text"] + last["text"], "a" * 30000 + "end"
        )
        self.assertFalse(last["partial"])

    async def test_lists(self):
        drafts = {"drafts": [{"id": "d"}], "nextPageToken": "more"}
        self.assertEqual(
            await self.get(
                "gmail_list_drafts",
                {"pageToken": "p"},
                "drafts",
                drafts,
                {"pageToken": "p", "maxResults": "25"},
            ),
            drafts,
        )
        labels = [{"id": str(i)} for i in range(101)]
        page = await self.get("gmail_list_labels", {}, "labels", {"labels": labels})
        self.assertEqual(page["labels"], labels[: page["nextOffset"]])

    async def test_invalid_path(self):
        for tool in [
            "gmail_read",
            "gmail_read_thread",
            "gmail_read_draft",
            "gmail_send",
        ]:
            with self.assertRaises(PermissionError):
                await mail.read(None, tool, {"id": "../other"})
