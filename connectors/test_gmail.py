import base64
import unittest
from email import policy
from email.parser import BytesParser
from unittest.mock import AsyncMock, patch

import httpx

import gmail


class GmailTests(unittest.IsolatedAsyncioTestCase):
    async def test_draft_and_send(self):
        args = dict(
            to=["one@example.test", "two@example.test"],
            subject="Proposal – review",
            body="Hi,\nPlease review.",
            filename="Proposal.pdf",
            pdf=base64.b64encode(b"%PDF-1.5").decode(),
        )
        account = "me@example.test"
        http = AsyncMock()
        http.post.return_value = httpx.Response(
            200,
            request=httpx.Request("POST", gmail.ROOT),
            json={"id": "draft", "message": {"id": "original"}},
        )
        with (
            patch.object(gmail.httpx, "AsyncClient") as client,
            patch.object(gmail, "profile", AsyncMock(return_value=account)),
        ):
            client.return_value.__aenter__.return_value = http
            draft = await gmail.write("token", account, "gmail_create_draft", args)
            raw = http.post.call_args.kwargs["json"]["message"]["raw"]
            parsed = BytesParser(policy=policy.default).parsebytes(
                base64.urlsafe_b64decode(raw)
            )
            self.assertEqual(str(parsed["To"]), ", ".join(args["to"]))
            self.assertEqual(str(parsed["Subject"]), args["subject"])
            self.assertEqual(
                next(parsed.iter_attachments()).get_payload(decode=True), b"%PDF-1.5"
            )
            self.assertNotIn("pdf", draft)
            send = dict(draftId=draft["draftId"], digest=draft["digest"])
            for revision in ["edited", "original"]:
                http.get.return_value = httpx.Response(
                    200,
                    request=httpx.Request("GET", gmail.ROOT),
                    json={"id": "draft", "message": {"id": revision, "raw": raw}},
                )
                if revision == "edited":
                    with self.assertRaises(PermissionError):
                        await gmail.write("token", account, "gmail_send_draft", send)
                    self.assertEqual(http.post.await_count, 1)
                else:
                    http.post.return_value = httpx.Response(
                        200,
                        request=httpx.Request("POST", gmail.ROOT),
                        json={"id": "sent"},
                    )
                    result = await gmail.write(
                        "token", account, "gmail_send_draft", send
                    )
                    self.assertEqual(result, {"messageId": "sent"})
                    http.post.assert_awaited_with(
                        gmail.ROOT + "drafts/send",
                        json={"id": "draft", "message": {"raw": raw}},
                    )
