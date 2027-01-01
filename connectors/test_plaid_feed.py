import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import plaid_feed as feed


def page(cursor, *, added=(), modified=(), removed=(), more=False):
    return dict(next_cursor=cursor, added=list(added), modified=list(modified),
                removed=[{"transaction_id": key} for key in removed], has_more=more,
                transactions_update_status="HISTORICAL_UPDATE_COMPLETE")


def charge(key, pending=False):
    return dict(transaction_id=key, account_id="checking", date="2020-02-12",
                pending=pending, amount=8.01, name="Sample", iso_currency_code="USD")


class Feed(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.config = root / "config.json"
        self.db = root / "plaid-sandbox.sqlite3"
        self.key = root / "key"
        self.key.write_text("test-secret")
        self.key.chmod(0o600)
        self.cfg = dict(company="team", environment="sandbox", client_id_file=str(self.key),
                        secret_file=str(self.key), items={"Demo": str(self.key)})
        self.save()
        self.accounts = dict(item={"item_id": "one"}, accounts=[dict(account_id="checking")])

    def save(self):
        self.config.write_text(json.dumps(self.cfg))
        self.config.chmod(0o600)

    def sync(self, *pages):
        with patch.object(feed, "request", side_effect=[self.accounts, *pages]) as rpc:
            feed.sync(self.config, False)
        self.assertEqual(rpc.call_count, 1 + len(pages))
        return [c.args[-1].get("cursor") for c in rpc.call_args_list[1:]]

    def read(self):
        return feed.status(self.config, False, "team")["items"][0]

    def test_pages_and_replay(self):
        self.assertTrue(self.read()["stale"])
        self.assertFalse(self.db.exists())
        self.assertEqual(self.sync(page("a", added=[charge("p", True)], more=True),
                                   page("b", added=[charge("other")])), [None, "a"])
        self.assertEqual(self.read()["pending"], 1)
        posted = dict(charge("new"), pending_transaction_id="p")
        delta = page("c", added=[posted], removed=["p"], modified=[dict(charge("other"), amount=9)])
        self.assertEqual(self.sync(delta), ["b"])
        self.assertEqual(self.sync(delta), ["c"])
        info = self.read()
        self.assertEqual((info["posted"], info["pending"], info["accounts"]), (2, 0, 1))
        self.assertTrue(info["stale"])
        self.assertEqual(self.db.stat().st_mode & 0o777, 0o600)
        self.assertNotIn(b"test-secret", self.db.read_bytes())
        self.assertNotIn("Sample", json.dumps(info))

    def test_interruption_restarts_with_original_cursor(self):
        self.sync(page("base", added=[charge("paid")]))
        self.sync(page("temp", removed=["paid"], more=True), OSError("test-secret"))
        self.assertEqual(self.read()["posted"], 1)
        self.assertEqual(self.read()["error"], "SYNC_FAILED")
        self.assertEqual(self.sync(page("final")), ["base"])
        self.assertIsNone(self.read()["error"])

    def test_workspace_and_environment_binding(self):
        self.sync(page("base"))
        with self.assertRaises(ValueError):
            feed.status(self.config, False, "other")
        self.cfg["company"] = "other"
        self.save()
        with self.assertRaises(ValueError):
            feed.status(self.config, False, "other")
        with self.assertRaises(ValueError):
            feed.sync(self.config, True)

    def test_reassigned_alias_refuses_new_item(self):
        self.sync(page("base", added=[charge("old")]))
        self.accounts["item"]["item_id"] = "other"
        self.sync()
        self.assertTrue(self.read()["error"])
        self.assertEqual(self.read()["posted"], 1)

    def test_stale_and_failed_reads_do_not_clear_history(self):
        from datetime import datetime, timezone

        today = datetime.now(timezone.utc).date().isoformat()
        self.sync(page("a", added=[dict(charge("id"), date=today)]))
        self.assertFalse(self.read()["stale"])
        self.key.chmod(0o644)
        with patch.object(feed, "request") as rpc:
            feed.sync(self.config, False)
            rpc.assert_not_called()
        self.assertTrue(self.read()["stale"])
        self.assertEqual(self.read()["posted"], 1)

    def test_incomplete_page_does_not_advance(self):
        self.sync(page("start"))
        self.sync(page(None, added=[charge("new")]))
        self.assertEqual(self.read()["posted"], 0)
        self.assertEqual(self.sync(page("done")), ["start"])

    def test_status_without_credentials_or_network(self):
        self.key.unlink()
        with patch.object(feed, "request") as rpc:
            self.assertIsNone(self.read()["last_success"])
            rpc.assert_not_called()
        self.config.chmod(0o644)
        with self.assertRaises(ValueError):
            self.read()

    def test_empty_checkpoint_cannot_reset_existing_feed(self):
        self.sync(page("start", added=[charge("old")]))
        self.sync(page("", removed=["old"]))
        self.assertEqual(self.read()["posted"], 1)
        self.assertEqual(self.sync(page("done")), ["start"])

    def test_quiet_account_is_visible_alongside_recent_activity(self):
        self.accounts["accounts"].append(dict(account_id="card"))
        today = feed.datetime.now(feed.timezone.utc).date().isoformat()
        self.sync(page("a", added=[dict(charge("recent"), date=today), dict(charge("old"), account_id="card")]))
        self.assertTrue(self.read()["stale"])
        self.assertEqual(self.read()["quiet_accounts"], 1)
