"""Private, single-workspace Plaid transaction mirror. Only status leaves this host."""
import argparse
import json
import os
import sqlite3
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from http.client import HTTPException
from pathlib import Path
from urllib.request import Request, urlopen


def private(path):
    path = Path(path)
    info = path.lstat()
    if (not path.is_absolute() or path.is_symlink() or info.st_uid != os.getuid()
            or info.st_mode & 0o077 or Path(__file__).resolve().parents[1] in path.resolve().parents):
        raise ValueError("Expected a private path outside the checkout")
    return path


def config(path, production):
    private(path.parent)
    cfg = json.loads(private(path).read_text())
    env = "production" if production else "sandbox"
    if (not isinstance(cfg, dict) or cfg["environment"] != env or not isinstance(cfg["company"], str)
            or not cfg["company"].strip() or not isinstance(cfg["items"], dict)
            or not cfg["items"] or not all(name.strip() for name in cfg["items"])):
        raise ValueError("Check environment, company and items")
    db = path.parent / f"plaid-{env}.sqlite3"
    if db.exists() or db.is_symlink():
        private(db)
    return cfg, db


def request(env, method, body):
    req = Request(f"https://{env}.plaid.com/{method}", json.dumps(body).encode(),
                  {"Content-Type": "application/json"})
    with urlopen(req, timeout=30) as response:
        return json.load(response)


def check_owner(db, cfg):
    if db.execute("SELECT company, environment FROM owner").fetchall() != [
        (cfg["company"], cfg["environment"])
    ]:
        raise ValueError("Database belongs to another workspace or environment")


def initialize(db, cfg):
    with db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS owner(company TEXT, environment TEXT)")
        if not db.execute("SELECT 1 FROM owner").fetchone():
            db.execute("INSERT INTO owner VALUES (?, ?)", (cfg["company"], cfg["environment"]))
        check_owner(db, cfg)
        db.execute("""CREATE TABLE IF NOT EXISTS feeds(
            name TEXT PRIMARY KEY, item TEXT UNIQUE, cursor TEXT, accounts INTEGER DEFAULT 0,
            last_success TEXT, error TEXT, complete INTEGER DEFAULT 0)""")
        db.execute("""CREATE TABLE IF NOT EXISTS linked_accounts(
            feed TEXT, account TEXT NOT NULL, PRIMARY KEY(feed,account))""")
        db.execute("""CREATE TABLE IF NOT EXISTS transactions(
            feed TEXT, id TEXT, account TEXT NOT NULL, day TEXT NOT NULL, pending INTEGER NOT NULL,
            removed INTEGER DEFAULT 0, details TEXT NOT NULL, PRIMARY KEY(feed,id))""")


def apply_page(db, name, page):
    for tx in page["added"] + page["modified"]:
        if (not tx["transaction_id"] or not tx["account_id"] or type(tx["pending"]) is not bool
                or type(tx["amount"]) not in (int, float)):
            raise ValueError("Invalid transaction")
        db.execute("""INSERT OR REPLACE INTO transactions(feed,id,account,day,pending,details)
                      VALUES (?,?,?,?,?,?)""", (name, tx["transaction_id"], tx["account_id"],
                   date.fromisoformat(tx["date"]).isoformat(), tx["pending"], json.dumps(tx, allow_nan=False)))
    # Retain superseded pending rows and reversals without counting them as active.
    for tx in page["removed"]:
        db.execute("UPDATE transactions SET removed=1 WHERE feed=? AND id=?",
                   (name, tx["transaction_id"]))


def import_item(db, cfg, name, token_path):
    auth = {key: private(path).read_text().strip() for key, path in (
        ("client_id", cfg["client_id_file"]), ("secret", cfg["secret_file"]),
        ("access_token", token_path))}
    env = cfg["environment"]
    accounts = request(env, "accounts/get", auth)
    item = accounts["item"]["item_id"]
    previous, cursor = db.execute("SELECT item,cursor FROM feeds WHERE name=?", (name,)).fetchone()
    if not item or (previous and previous != item):
        raise ValueError("Item changed")
    # Never advance the checkpoint on a partial response. A retry starts from the
    # committed cursor, including after a provider-side mutation during pagination.
    db.execute("DELETE FROM linked_accounts WHERE feed=?", (name,))
    db.executemany("INSERT INTO linked_accounts VALUES (?,?)",
                   [(name, account["account_id"]) for account in accounts["accounts"]])
    seen = set()
    while True:
        body = dict(auth, count=500)
        if cursor:
            body["cursor"] = cursor
        page = request(env, "transactions/sync", body)
        apply_page(db, name, page)
        checkpoint = page["next_cursor"]
        if not isinstance(checkpoint, str) or (not checkpoint.strip() and (
                cursor or page["added"] or page["modified"] or page["removed"])):
            raise ValueError("Missing checkpoint")
        cursor = checkpoint
        if page["has_more"] is False:
            break
        if page["has_more"] is not True or not cursor or cursor in seen:
            raise ValueError("Invalid pagination")
        seen.add(cursor)
    complete = page.get("transactions_update_status") == "HISTORICAL_UPDATE_COMPLETE"
    db.execute("""UPDATE feeds SET item=?,cursor=?,accounts=?,last_success=?,error=NULL,
                  complete=? WHERE name=?""", (item, cursor, len(accounts["accounts"]),
               datetime.now(timezone.utc).isoformat(), complete, name))


def sync(config_path, production):
    cfg, path = config(config_path, production)
    path.touch(mode=0o600, exist_ok=True)
    with closing(sqlite3.connect(path)) as db:
        initialize(db, cfg)
        for name, token_path in cfg["items"].items():
            try:
                with db:
                    db.execute("INSERT OR IGNORE INTO feeds(name) VALUES (?)", (name,))
                    import_item(db, cfg, name, token_path)
            except (OSError, HTTPException, ValueError, TypeError, KeyError, sqlite3.IntegrityError):
                with db:
                    db.execute("""INSERT INTO feeds(name,error) VALUES (?, 'SYNC_FAILED')
                                  ON CONFLICT(name) DO UPDATE SET error=excluded.error""", (name,))


def status(config_path, production, company):
    cfg, path = config(config_path, production)
    if cfg["company"] != company:
        raise ValueError("Wrong workspace")
    items = {name: dict(name=name, accounts=0, last_success=None, latest_posted=None,
                        posted=0, pending=0, quiet_accounts=0, stale=True, error=None) for name in cfg["items"]}
    if path.exists():
        now = datetime.now(timezone.utc)
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
            check_owner(db, cfg)
            for name, info in items.items():
                row = db.execute("""SELECT accounts,last_success,error,complete,
                    max(CASE WHEN pending=0 THEN day END),count(CASE WHEN pending=0 THEN 1 END),
                    count(CASE WHEN pending=1 THEN 1 END) FROM feeds LEFT JOIN transactions
                    ON feed=name AND removed=0 WHERE name=? GROUP BY name""", (name,)).fetchone()
                if row:
                    accounts, last, error, complete, latest, posted, pending = row
                    cutoff = (now.date() - timedelta(days=7)).isoformat()
                    quiet, = db.execute("""SELECT count(*) FROM linked_accounts a
                        WHERE a.feed=? AND NOT EXISTS (
                            SELECT 1 FROM transactions t WHERE t.feed=a.feed AND t.account=a.account
                            AND t.removed=0 AND t.pending=0 AND t.day>=?)""", (name, cutoff)).fetchone()
                    stale = (bool(error) or quiet > 0 or not complete or not last or not latest
                             or now - datetime.fromisoformat(last) > timedelta(days=1)
                             or now.date() - date.fromisoformat(latest) > timedelta(days=7))
                    info.update(accounts=accounts, quiet_accounts=quiet, last_success=last, error=error, stale=stale,
                                latest_posted=latest, posted=posted, pending=pending)
    return {"items": list(items.values())}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True, type=Path)
    parser.add_argument("--production", action="store_true")
    parser.add_argument("--status", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        cfg, _ = config(args.config, args.production)
        if not args.status:
            sync(args.config, args.production)
        result = status(args.config, args.production, cfg["company"])
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError):
        parser.error("Check private configuration, environment, workspace and database")
    print(json.dumps(result))
    return int(not args.status and any(item["error"] for item in result["items"]))


if __name__ == "__main__":
    raise SystemExit(main())
