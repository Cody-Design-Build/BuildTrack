import unittest
from unittest.mock import AsyncMock, patch

import httpx

import gmail_modify as m


class GmailModifyTests(unittest.IsolatedAsyncioTestCase):
    async def test_review_and_apply(self):
        def reply(**data):
            return httpx.Response(
                200, request=httpx.Request("GET", m.gmail.ROOT), json=data
            )

        http = AsyncMock()
        account = "me@example.test"
        with (
            patch.object(m.httpx, "AsyncClient") as client,
            patch.object(
                m.gmail, "profile", AsyncMock(return_value=account)
            ) as profile,
        ):
            client.return_value.__aenter__.return_value = http
            args = dict(id="123", action="add_label", labelId="Label_123")
            http.get.side_effect = [
                reply(
                    id="123",
                    payload={
                        "headers": [
                            {"name": "Subject", "value": "Sample"},
                            {"name": "From", "value": account},
                        ]
                    },
                ),
                reply(id="Label_123", name="Work"),
            ]
            preview = await m.run("token", account, "gmail_preview_modify", args)
            self.assertEqual(
                preview,
                {
                    **args,
                    "account": account,
                    "subject": "Sample",
                    "from": account,
                    "labelName": "Work",
                },
            )
            for invalid in [
                dict(id="../x", action="trash"),
                dict(id="123", action="delete"),
                dict(id="123", action="add_label"),
                {**args, "labelId": "TRASH"},
                {**args, "action": "archive"},
            ]:
                with self.assertRaises(ValueError):
                    await m.run("token", account, "gmail_modify_message", invalid)
            http.post.assert_not_awaited()
            for action, verb, labels, body in [
                ("archive", "modify", [], {"removeLabelIds": ["INBOX"]}),
                ("move_to_inbox", "modify", ["INBOX"], {"addLabelIds": ["INBOX"]}),
                ("mark_read", "modify", [], {"removeLabelIds": ["UNREAD"]}),
                ("mark_unread", "modify", ["UNREAD"], {"addLabelIds": ["UNREAD"]}),
                ("trash", "trash", ["TRASH"], None),
                ("restore", "untrash", [], None),
                ("add_label", "modify", ["Label_123"], {"addLabelIds": ["Label_123"]}),
                ("remove_label", "modify", [], {"removeLabelIds": ["Label_123"]}),
            ]:
                params = dict(id="123", action=action)
                if action.endswith("_label"):
                    params["labelId"] = "Label_123"
                http.post.return_value = reply(id="123", labelIds=labels)
                result = await m.run("token", account, "gmail_modify_message", params)
                self.assertEqual(result["id"], "123")
                http.post.assert_awaited_with(
                    m.gmail.ROOT + "messages/123/" + verb, json=body
                )
            http.post.return_value = reply(id="123", labelIds=["INBOX"])
            with self.assertRaises(ValueError):
                await m.run(
                    "token",
                    account,
                    "gmail_modify_message",
                    dict(id="123", action="archive"),
                )
            profile.return_value = "other@example.test"
            with self.assertRaises(PermissionError):
                await m.run("token", account, "gmail_modify_message", args)
            self.assertEqual(http.post.await_count, 9)
