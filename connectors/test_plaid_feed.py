import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.conninfo import make_conninfo

import plaid_feed as feed

TEST_DSN = os.getenv("PLAID_TEST_DSN")
MIGRATION = Path(__file__).resolve().parents[1] / "supabase/migrations/20270101210000_plaid.sql"


def page(cursor, *, added=(), modified=(), removed=(), more=False):
    return dict(next_cursor=cursor, added=list(added), modified=list(modified),
                removed=[{"transaction_id": key} for key in removed], has_more=more,
                transactions_update_status="HISTORICAL_UPDATE_COMPLETE")


def charge(key, pending=False):
    return dict(transaction_id=key, account_id="checking", date="2020-02-12",
                pending=pending, amount=8.01, name="Sample", iso_currency_code="USD")


@unittest.skipUnless(TEST_DSN, "Set PLAID_TEST_DSN to a disposable PostgreSQL server")
class Feed(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Use a new database and non-owner roles so the tests exercise real RLS.
        dbname = "plaid_test_" + uuid4().hex
        database = sql.Identifier(dbname)
        admin = cls.enterClassContext(psycopg.connect(TEST_DSN, autocommit=True))
        cls.company = str(uuid4())
        cls.other = str(uuid4())
        cls.role = "plaid_sandbox_" + cls.company
        for name in ("anon", "authenticated", "service_role", cls.role):
            if not admin.execute("SELECT 1 FROM pg_roles WHERE rolname=%s", (name,)).fetchone():
                admin.execute(sql.SQL("CREATE ROLE {}").format(sql.Identifier(name)))
                cls.addClassCleanup(admin.execute, sql.SQL("DROP ROLE {}").format(sql.Identifier(name)))
        admin.execute(sql.SQL("CREATE DATABASE {}").format(database))
        cls.addClassCleanup(admin.execute, sql.SQL("DROP DATABASE {}").format(database))
        cls.dsn = make_conninfo(TEST_DSN, dbname=dbname)
        cls.db = cls.enterClassContext(psycopg.connect(cls.dsn, autocommit=True))
        cls.db.execute("CREATE TABLE public.companies (id uuid PRIMARY KEY)")
        cls.db.execute("INSERT INTO public.companies VALUES (%s),(%s)", (cls.company, cls.other))
        cls.db.execute(MIGRATION.read_text())
        cls.db.execute(MIGRATION.with_name("20270101213000_plaid_labels.sql").read_text())
        cls.db.execute(sql.SQL("GRANT USAGE ON SCHEMA plaid_private TO {}").format(sql.Identifier(cls.role)))
        cls.db.execute(sql.SQL("GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA plaid_private TO {}")
                       .format(sql.Identifier(cls.role)))

    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.config = root / "config.json"
        self.db.execute("TRUNCATE plaid_private.feeds, plaid_private.accounts, plaid_private.transactions")
        url = root / "database"
        url.write_text(make_conninfo(self.dsn, options="-c role=" + self.role))
        url.chmod(0o600)
        self.key = root / "key"
        self.key.write_text("test-secret")
        self.key.chmod(0o600)
        self.cfg = dict(company=self.company, environment="sandbox", database_url_file=str(url),
                        client_id_file=str(self.key),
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
        return feed.status(self.config, False, self.company)["items"][0]

    def test_pages_and_replay(self):
        self.assertTrue(self.read()["stale"])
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
        for table in ("feeds", "accounts", "transactions"):
            rows = self.db.execute(sql.SQL("SELECT to_jsonb(t) FROM plaid_private.{} t")
                                   .format(sql.Identifier(table))).fetchall()
            self.assertNotIn("test-secret", json.dumps(rows))
        self.assertNotIn("Sample", json.dumps(info))
        self.assertEqual(self.db.execute("""SELECT transaction_id, amount::text, removed
            FROM plaid_private.transactions ORDER BY transaction_id""").fetchall(),
            [("new", "8.01", False), ("other", "9", False), ("p", "8.01", True)])

    def test_slower_import_cannot_replace_newer_commit(self):
        self.sync(page("base", added=[charge("paid")]))

        def slow_request(env, method, body):
            if method == "accounts/get":
                return self.accounts
            self.assertEqual(body["cursor"], "base")
            # Commit another worker's update before returning the older response.
            self.assertEqual(self.sync(page("winner", added=[charge("new")])), ["base"])
            return page("late", removed=["paid"])

        with patch.object(feed, "request", side_effect=slow_request):
            feed.sync(self.config, False)
        self.assertEqual(self.read()["posted"], 2)
        self.assertEqual(self.sync(page("final")), ["winner"])

    def test_invalid_second_page_rolls_back_writes_and_cursor(self):
        self.sync(page("base", added=[charge("paid")]))
        self.sync(page("mid", removed=["paid"], more=True),
                  page("invalid", added=[dict(charge("invalid"), date="bad")]))
        self.assertEqual(self.read()["error"], "SYNC_FAILED")
        self.assertEqual(self.read()["posted"], 1)
        self.assertEqual(self.sync(page("final")), ["base"])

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
            feed.status(self.config, False, self.other)
        self.cfg["company"] = self.other
        self.save()
        with self.assertRaises(ValueError):
            feed.status(self.config, False, self.other)
        with self.assertRaises(ValueError):
            feed.sync(self.config, True)

    def test_database_role_cannot_cross_workspace_or_environment(self):
        self.sync(page("base", added=[charge("paid")]))
        self.db.execute("""INSERT INTO plaid_private.feeds(company_id,environment,name)
                           VALUES (%s,'production','Demo'),(%s,'sandbox','Demo')""",
                        (self.company, self.other))
        self.db.execute("""INSERT INTO plaid_private.accounts
                           SELECT company_id,environment,name,'test',true FROM plaid_private.feeds
                           WHERE item_id IS NULL""")
        self.db.execute("""INSERT INTO plaid_private.transactions
              (company_id,environment,name,account_id,transaction_id,posted_on,pending,amount,details)
              SELECT company_id,environment,name,account_id,'test',current_date,false,1,'{}'
              FROM plaid_private.accounts WHERE account_id='test'""")
        with psycopg.connect(self.dsn, options="-c role=" + self.role, autocommit=True) as db:
            for table in ("feeds", "accounts", "transactions"):
                rows = db.execute(sql.SQL("SELECT company_id::text, environment FROM plaid_private.{}")
                                  .format(sql.Identifier(table))).fetchall()
                self.assertEqual(rows, [(self.company, "sandbox")])
            for company, environment in [(self.other, "sandbox"), (self.company, "production")]:
                with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                    db.execute("""INSERT INTO plaid_private.feeds(company_id,environment,name)
                                  VALUES (%s,%s,'Other')""", (company, environment))
            with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                db.execute("DELETE FROM plaid_private.transactions")
        for name in ("anon", "authenticated", "service_role"):
            with psycopg.connect(self.dsn, options="-c role=" + name) as db:
                with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                    db.execute("SELECT * FROM plaid_private.transactions")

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

    def test_status_without_plaid_credentials_or_plaid_requests(self):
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

    def test_register_only_configured_visible_rows_and_stable_pages(self):
        posted = dict(charge("private-tx"), merchant_name="Store", original_description="Invoice",
                      extra="confidential", amount=-1.23)
        self.sync(page("a", added=[posted, dict(charge("hold", True), account_id="old"),
                                   charge("cancelled")], removed=["cancelled"]))
        self.key.unlink()
        with patch.object(feed, "REGISTER_LIMIT", 1):
            first = feed.register(self.config, False, self.company)
            second = feed.register(self.config, False, self.company, first["next"])
            self.assertEqual(first, feed.register(self.config, False, self.company))
        self.assertIsNone(second["next"])
        rows = first["items"] + second["items"]
        self.assertEqual(len(rows), 2)
        self.assertEqual(len({row["id"] for row in rows}), 2)
        entry, hold = sorted(rows, key=lambda r: r["pending"])
        self.assertEqual(entry, dict(id=entry["id"], bank="Demo", account="Account 1",
                         date="2020-02-12", amount="-1.23", currency="USD", merchant="Store",
                         description="Invoice", pending=False))
        self.assertEqual((hold["account"], hold["description"], hold["pending"]),
                         ("Account 2", "Sample", True))
        for value in ("private-tx", "confidential", "checking"):
            self.assertNotIn(value, json.dumps([first, second]))
        with self.assertRaises(ValueError):
            feed.register(self.config, False, self.other)
        self.cfg["items"] = {"New": str(self.key)}
        self.save()
        self.assertEqual(feed.register(self.config, False, self.company), {"items": [], "next": None})

    def test_labels_refresh_without_new_transactions(self):
        self.sync(page("a", added=[charge("old")]))
        self.accounts["accounts"][0].update(name="Sample", official_name="Business ...0012", mask="0012")
        self.sync(page("b"))
        def label():
            return feed.register(self.config, False, self.company)["items"][0]["account"]
        self.assertEqual(label(), "Business •••• 0012")
        self.accounts["accounts"][0].update(official_name=None, mask=None)
        self.sync(page("c"))
        self.assertEqual(label(), "Sample")
        self.assertEqual(feed.account_label(dict(name="Card 1234 5678", mask="12345678")), (None, None))

    def test_duplicate_labels_remain_filterable(self):
        self.accounts["accounts"] = [dict(account_id=k, name="Card") for k in ("checking", "second")]
        self.sync(page("a", added=[charge("one"), dict(charge("two"), account_id="second")]))
        rows = feed.register(self.config, False, self.company)["items"]
        self.assertEqual({r["account"] for r in rows}, {"Card 1", "Card 2"})
