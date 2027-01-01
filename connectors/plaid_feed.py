"""Import Plaid changes into a private Supabase schema."""
import argparse
import json
import os
import re
import psycopg
from psycopg.types.json import Jsonb
from uuid import UUID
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
    if str(UUID(cfg["company"])) != cfg["company"]:
        raise ValueError("Use the canonical company UUID")
    return cfg


def request(env, method, body):
    req = Request(f"https://{env}.plaid.com/{method}", json.dumps(body).encode(),
                  {"Content-Type": "application/json"})
    with urlopen(req, timeout=30) as response:
        return json.load(response)


def connect(cfg):
    dsn = private(cfg["database_url_file"]).read_text().strip()
    if not dsn:
        raise ValueError("Missing database URL")
    db = psycopg.connect(dsn, autocommit=True, connect_timeout=10, prepare_threshold=None)
    try:
        role = db.execute("select current_user").fetchone()[0]
        if role != f"plaid_{cfg['environment']}_{cfg['company']}":
            raise ValueError("Unexpected database role")
        return db
    except Exception:
        db.close()
        raise


def changes(auth, env, cursor):
    seen = set()
    while True:
        body = dict(auth, count=500)
        if cursor:
            body["cursor"] = cursor
        page = request(env, "transactions/sync", body)
        checkpoint = page["next_cursor"]
        if not isinstance(checkpoint, str) or (not checkpoint.strip() and (
                cursor or page["added"] or page["modified"] or page["removed"])):
            raise ValueError("Missing checkpoint")
        yield page
        if page["has_more"] is False:
            return
        if page["has_more"] is not True or not checkpoint or checkpoint in seen:
            raise ValueError("Invalid pagination")
        seen.add(checkpoint)
        cursor = checkpoint


def apply_page(db, key, page):
    with db.cursor() as cur:
        rows = []
        for tx in page["added"] + page["modified"]:
            if (not tx["transaction_id"] or not tx["account_id"] or type(tx["pending"]) is not bool
                    or type(tx["amount"]) not in (int, float)):
                raise ValueError("Invalid transaction")
            rows.append((*key, tx["transaction_id"], tx["account_id"], date.fromisoformat(tx["date"]),
                         tx["pending"], tx["amount"], tx.get("iso_currency_code"), Jsonb(tx)))
        # Historical activity can refer to accounts no longer returned by accounts/get.
        cur.executemany("""insert into plaid_private.accounts (company_id,environment,name,account_id,active) values (%s,%s,%s,%s,false)
                           on conflict do nothing""", [(*key, account) for account in {r[4] for r in rows}])
        cur.executemany("""insert into plaid_private.transactions
            (company_id,environment,name,transaction_id,account_id,posted_on,pending,amount,currency,details)
            values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            on conflict (company_id,environment,name,transaction_id) do update set
            account_id=excluded.account_id, posted_on=excluded.posted_on, pending=excluded.pending,
            amount=excluded.amount, currency=excluded.currency, details=excluded.details, removed=false""", rows)
        cur.executemany("""update plaid_private.transactions set removed=true where
            (company_id,environment,name,transaction_id)=(%s,%s,%s,%s)""",
            [(*key, tx["transaction_id"]) for tx in page["removed"]])


def account_label(account):
    # Some banks append a masked number to the product name. Render it only once.
    mask = account.get("mask") or ""
    last_four = mask if re.fullmatch("[0-9]{4}", mask) else None
    for field in ("official_name", "name"):
        label = (account.get(field) or "").strip()
        label = re.sub(r"\s*(?:[.·•*…]+|[xX]{2,})\s*\d{4}$", "", label).strip()
        if last_four and label.endswith(" " + last_four):
            label = label[:-4].strip()
        # Never present a longer account number embedded in a name.
        if label and not re.search(r"(?:\d[ -]?){5}", label):
            return label, last_four
    return None, last_four


def import_item(db, cfg, name, token_path):
    key = (cfg["company"], cfg["environment"], name)
    db.execute("""insert into plaid_private.feeds(company_id,environment,name)
                  values (%s,%s,%s) on conflict do nothing""", key)
    previous, cursor, revision = db.execute("""select item_id,cursor,revision from plaid_private.feeds
        where (company_id,environment,name)=(%s,%s,%s)""", key).fetchone()
    try:
        auth = {field: private(path).read_text().strip() for field, path in (
            ("client_id", cfg["client_id_file"]), ("secret", cfg["secret_file"]),
            ("access_token", token_path))}
        accounts = request(cfg["environment"], "accounts/get", auth)
        item = accounts["item"]["item_id"]
        if not item or (previous and previous != item):
            raise ValueError("Item changed")
        # Fetch outside the transaction. A concurrent winner invalidates this entire batch.
        pages = list(changes(auth, cfg["environment"], cursor))
        last = pages[-1]
        complete = last.get("transactions_update_status") == "HISTORICAL_UPDATE_COMPLETE"
        with db.transaction():
            updated = db.execute("""update plaid_private.feeds set item_id=%s,cursor=%s,
                last_success=now(),error=null,complete=%s,revision=revision+1
                where (company_id,environment,name,revision)=(%s,%s,%s,%s)""",
                (item, last["next_cursor"], complete, *key, revision))
            if not updated.rowcount:
                return
            db.execute("""update plaid_private.accounts set active=false
                where (company_id,environment,name)=(%s,%s,%s)""", key)
            with db.cursor() as cur:
                cur.executemany("""insert into plaid_private.accounts
                    (company_id,environment,name,account_id,active,display_name,last_four)
                    values (%s,%s,%s,%s,true,%s,%s)
                    on conflict (company_id,environment,name,account_id) do update set active=true,
                    display_name=excluded.display_name,last_four=excluded.last_four""",
                    [(*key, account["account_id"], *account_label(account)) for account in accounts["accounts"]])
            for page in pages:
                apply_page(db, key, page)
    except (OSError, HTTPException, ValueError, TypeError, KeyError, psycopg.Error):
        db.execute("""update plaid_private.feeds set error='SYNC_FAILED'
            where (company_id,environment,name,revision)=(%s,%s,%s,%s)""", (*key, revision))


def sync(config_path, production):
    cfg = config(config_path, production)
    with connect(cfg) as db:
        for name, token_path in cfg["items"].items():
            import_item(db, cfg, name, token_path)


REGISTER_LIMIT = 250


def register(config_path, production, company, cursor=None):
    """Read one page of the owner's register without exposing Plaid IDs or raw JSON."""
    cfg = config(config_path, production)
    if cfg["company"] != company:
        raise ValueError("Wrong workspace")
    before = None
    key = None
    if cursor is not None:
        if not isinstance(cursor, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}:[0-9a-f]{64}", cursor):
            raise ValueError("Invalid cursor")
        before = date.fromisoformat(cursor[:10])
        key = cursor[11:]
    with connect(cfg) as db:
        # Include inactive accounts in the numbering so closing one doesn't rename others.
        rows = db.execute("""
            with labels as (
                select name, account_id, concat_ws(' ', coalesce(display_name, 'Account'),
                    '•••• ' || last_four) as label
                from plaid_private.accounts
                where company_id=%s and environment=%s and name=any(%s)
            ), accounts as (
                select name, account_id, case when label='Account' or
                    count(*) over (partition by name,label)>1
                    then label || ' ' || row_number() over (partition by name,label order by account_id)
                    else label end as account_label
                from labels
            ), entries as (
                select t.name, a.account_label, t.posted_on, t.amount, t.currency, t.pending,
                    coalesce(nullif(t.details->>'original_description',''), t.details->>'name','') as description,
                    t.details->>'merchant_name' as merchant,
                    encode(sha256(convert_to(jsonb_build_array(t.name,t.transaction_id)::text,'UTF8')), 'hex') as key
                from plaid_private.transactions t join accounts a using (name,account_id)
                where t.company_id=%s and t.environment=%s and not t.removed
            )
            select key,name,account_label,posted_on,description,merchant,amount,currency,pending
            from entries where %s::date is null or (posted_on,key)<(%s::date,%s::text)
            order by posted_on desc,key desc limit %s
        """, (company, cfg["environment"], list(cfg["items"]), company, cfg["environment"],
              before, before, key, REGISTER_LIMIT + 1)).fetchall()
    items = [dict(id=row_id, bank=bank, account=label, date=day.isoformat(),
                  description=description, merchant=merchant, amount=format(amount, "f"),
                  currency=currency, pending=pending)
             for row_id, bank, label, day, description, merchant, amount, currency, pending
             in rows[:REGISTER_LIMIT]]
    after = f"{items[-1]['date']}:{items[-1]['id']}" if len(rows) > REGISTER_LIMIT else None
    return {"items": items, "next": after}


def status(config_path, production, company):
    cfg = config(config_path, production)
    if cfg["company"] != company:
        raise ValueError("Wrong workspace")
    items = []
    now = datetime.now(timezone.utc)
    with connect(cfg) as db:
        for name in cfg["items"]:
            row = db.execute("""select f.last_success,f.error,f.complete,
                count(*) filter (where active), count(*) filter (where active and
                    (latest is null or latest < %s)), max(latest),
                coalesce(sum(posted),0)::bigint, coalesce(sum(pending_count),0)::bigint
                from plaid_private.feeds f left join plaid_private.accounts a
                    using (company_id,environment,name)
                left join lateral (
                    select max(posted_on) filter (where not pending) as latest,
                        count(*) filter (where not pending) as posted,
                        count(*) filter (where pending) as pending_count
                    from plaid_private.transactions t where
                    (t.company_id,t.environment,t.name,t.account_id)=
                    (a.company_id,a.environment,a.name,a.account_id) and not t.removed
                ) activity on true
                where (f.company_id,f.environment,f.name)=(%s,%s,%s)
                group by f.company_id,f.environment,f.name""",
                (now.date() - timedelta(days=7), company, cfg["environment"], name)).fetchone()
            last, error, complete, accounts, quiet, latest, posted, pending = row or (
                None, None, False, 0, 0, None, 0, 0)
            stale = (bool(error) or not complete or not accounts or quiet > 0 or not last
                     or now - last > timedelta(days=1))
            items.append(dict(name=name, accounts=accounts, quiet_accounts=quiet, stale=stale,
                              last_success=last.isoformat() if last else None, error=error,
                              latest_posted=latest.isoformat() if latest else None,
                              posted=posted, pending=pending))
    return {"items": items}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True, type=Path)
    parser.add_argument("--production", action="store_true")
    parser.add_argument("--status", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        cfg = config(args.config, args.production)
        if not args.status:
            sync(args.config, args.production)
        result = status(args.config, args.production, cfg["company"])
    except (OSError, psycopg.Error, ValueError, KeyError, TypeError):
        parser.error("Check private configuration, environment, workspace and database")
    print(json.dumps(result))
    return int(not args.status and any(item["error"] for item in result["items"]))


if __name__ == "__main__":
    raise SystemExit(main())
