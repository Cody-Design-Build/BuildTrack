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
                        json={"id": "sent", "threadId": "conversation"},
                    )
                    result = await gmail.write(
                        "token", account, "gmail_send_draft", send
                    )
                    self.assertEqual(result, {"messageId": "sent", "threadId": "conversation"})
                    http.post.assert_awaited_with(
                        gmail.ROOT + "drafts/send",
                        json={"id": "draft", "message": {"raw": raw}},
                    )

    async def test_reply_all_matches_review_and_preserves_thread(self):
        account = "me@example.test"
        headers = {
            "From": "one@example.test",
            "Reply-To": "Reply <two@example.test>",
            "To": "Me <ME@example.test>, three@example.test",
            "Cc": "Two <TWO@example.test>, four@example.test",
            "Bcc": "hidden@example.test",
            "Message-ID": "<parent@example.test>",
            "In-Reply-To": "<first@example.test>",
            "Subject": "Next steps",
        }
        original = {
            "id": "msg",
            "threadId": "thread",
            "payload": {
                "headers": [{"name": k, "value": v} for k, v in headers.items()]
            },
        }
        req = httpx.Request("GET", gmail.ROOT)
        http = AsyncMock()
        http.get.return_value = httpx.Response(200, request=req, json=original)
        http.post.return_value = httpx.Response(
            200, request=req, json={"id": "draft", "message": {"id": "version"}}
        )
        with (
            patch.object(gmail.httpx, "AsyncClient") as client,
            patch.object(gmail, "profile", AsyncMock(return_value=account)),
        ):
            client.return_value.__aenter__.return_value = http

            async def call(name, **args):
                return await gmail.write("token", account, name, args)

            single = await call("gmail_prepare_reply", messageId="msg", replyAll=False)
            self.assertEqual(single["cc"], [])
            reply = await call("gmail_prepare_reply", messageId="msg", replyAll=True)
            self.assertEqual(reply.pop("from"), account)
            self.assertEqual(reply["to"], ["two@example.test"])
            self.assertEqual(reply["cc"], ["three@example.test", "four@example.test"])
            self.assertEqual(reply["subject"], "Re: Next steps")
            reply["body"] = "Please confirm."
            with self.assertRaises(PermissionError):
                await call(
                    "gmail_create_draft", **{**reply, "to": ["changed@example.test"]}
                )
            http.post.assert_not_awaited()
            draft = await call("gmail_create_draft", **reply)
            message = http.post.call_args.kwargs["json"]["message"]
            self.assertEqual(message["threadId"], "thread")
            parsed = BytesParser(policy=policy.default).parsebytes(
                base64.urlsafe_b64decode(message["raw"])
            )
            self.assertEqual(parsed["In-Reply-To"], "<parent@example.test>")
            self.assertEqual(
                parsed["References"], "<first@example.test> <parent@example.test>"
            )
            self.assertIsNone(parsed["Bcc"])
            http.get.return_value = httpx.Response(
                200,
                request=req,
                json={"id": "draft", "message": {"id": "version", **message}},
            )
            await call(
                "gmail_send_draft", draftId=draft["draftId"], digest=draft["digest"]
            )
            self.assertEqual(http.post.call_args.kwargs["json"]["message"], message)

    async def test_plain_draft_cc_bcc(self):
        http = AsyncMock()
        http.post.return_value = httpx.Response(
            200,
            request=httpx.Request("POST", gmail.ROOT),
            json={"id": "draft", "message": {"id": "version"}},
        )
        account = "me@example.test"
        args = dict(
            to=["one@example.test"],
            cc=["two@example.test"],
            bcc=["three@example.test"],
            subject="Update",
            body="Hi",
        )
        with (
            patch.object(gmail.httpx, "AsyncClient") as client,
            patch.object(gmail, "profile", AsyncMock(return_value=account)),
        ):
            client.return_value.__aenter__.return_value = http
            draft = await gmail.write("token", account, "gmail_create_draft", args)
            self.assertEqual(draft["bcc"], args["bcc"])
            raw = http.post.call_args.kwargs["json"]["message"]["raw"]
            parsed = BytesParser(policy=policy.default).parsebytes(
                base64.urlsafe_b64decode(raw)
            )
            self.assertEqual(parsed["Bcc"], args["bcc"][0])
            self.assertEqual(parsed["Cc"], args["cc"][0])
            self.assertFalse(parsed.is_multipart())
