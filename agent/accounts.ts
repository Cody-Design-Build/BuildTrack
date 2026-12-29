import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const lifetime = 12 * 60 * 60 * 1000;
const windowMs = 5 * 60 * 1000;
const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");
function canonical(value: unknown) {
  return typeof value === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(value)
    ? value.toLowerCase()
    : null;
}
function validPassword(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 12 &&
    value.length <= 256 &&
    !/[\r\n\0]/.test(value)
  );
}

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(
      password,
      salt,
      32,
      { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)),
    );
  });
}

function connect(root: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = join(root, "accounts.sqlite");
  const db = new DatabaseSync(path, { timeout: 5000 });
  chmodSync(path, 0o600);
  db.exec(`
 CREATE TABLE IF NOT EXISTS employees (
  id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash BLOB NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 0
 ) STRICT;
 CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, employee TEXT NOT NULL REFERENCES employees(id), expires INTEGER NOT NULL
 ) STRICT;
 CREATE TABLE IF NOT EXISTS attempts (bucket TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
 CREATE TRIGGER IF NOT EXISTS revoke_sessions AFTER UPDATE OF revision ON employees BEGIN
  DELETE FROM sessions WHERE employee=NEW.id;
  DELETE FROM attempts WHERE bucket=NEW.id;
 END;
 `);
  return db;
}

export function openAccounts(root: string) {
  const db = connect(root);
  const dummySalt = randomBytes(16).toString("hex");
  let deriving = 0;
  return {
    async login(username: unknown, password: unknown): Promise<string | null> {
      const name = canonical(username);
      if (!name || !validPassword(password) || deriving >= 2) return null;
      const user = db
        .prepare("SELECT id,salt,hash,revision FROM employees WHERE username=?")
        .get(name);
      // Unknown names share one bucket to bound storage. Reserve before awaiting scrypt.
      const bucket = user?.id ?? "unknown";
      const now = Date.now();
      db.prepare("DELETE FROM attempts WHERE at<=?").run(now - windowMs);
      const admission = db
        .prepare(
          "INSERT INTO attempts SELECT ?,? WHERE (SELECT count(*) FROM attempts WHERE bucket=?)<5",
        )
        .run(bucket, now, bucket);
      if (!admission.changes) return null;
      deriving++;
      try {
        const key = await derive(password, String(user?.salt ?? dummySalt));
        const expected =
          user?.hash instanceof Uint8Array ? user.hash : Buffer.alloc(32);
        if (!timingSafeEqual(key, expected) || !user) return null;
        const token = randomBytes(32).toString("base64url");
        db.prepare("DELETE FROM sessions WHERE expires<=?").run(Date.now());
        // A concurrent reset or disable must invalidate even an in-flight password check.
        const result = db
          .prepare(
            "INSERT INTO sessions SELECT ?,id,? FROM employees WHERE id=? AND revision=? AND enabled=1",
          )
          .run(digest(token), Date.now() + lifetime, user.id, user.revision);
        if (!result.changes) return null;
        db.prepare("DELETE FROM attempts WHERE bucket=?").run(bucket);
        return token;
      } finally {
        deriving--;
      }
    },
    verify(token: string) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
      const user = db
        .prepare(
          "SELECT id,username FROM employees JOIN sessions ON employee=id WHERE token_hash=? AND expires>? AND enabled=1",
        )
        .get(digest(token), Date.now());
      return user
        ? { id: String(user.id), username: String(user.username) }
        : undefined;
    },
    active(id: string) {
      return !!db
        .prepare("SELECT 1 FROM employees WHERE id=? AND enabled=1")
        .get(id);
    },
    logout(token: string) {
      db.prepare("DELETE FROM sessions WHERE token_hash=?").run(digest(token));
    },
    close() {
      db.close();
    },
  };
}

async function passwordFromPipe() {
  if (process.stdin.isTTY) throw Error();
  let input = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    input += chunk;
    if (input.length > 258) throw Error();
  }
  const password = input.replace(/\r?\n$/, "");
  if (!validPassword(password)) throw Error();
  return password;
}

async function manage() {
  const [action, raw] = process.argv.slice(2);
  const username = canonical(raw);
  if (
    process.argv.length !== 4 ||
    !username ||
    !["add", "reset", "disable", "enable", "profile"].includes(action)
  )
    throw Error();
  const db = connect(
    process.env.BUILDTRACK_TEAM || join(homedir(), ".local/share/buildtrack-agent/team"),
  );
  try {
    if (action === "profile") {
      const row = db
        .prepare("SELECT id FROM employees WHERE username=? AND enabled=1")
        .get(username);
      if (!row) throw Error();
      const path = join(
        process.env.BUILDTRACK_TEAM || join(homedir(), ".local/share/buildtrack-agent/team"),
        "employees",
        String(row.id),
        ".pi",
        "agent",
      );
      mkdirSync(path, { recursive: true, mode: 0o700 });
      console.log(path);
      return;
    }
    if (action === "add" || action === "reset") {
      const salt = randomBytes(16).toString("hex");
      const hash = await derive(await passwordFromPipe(), salt);
      if (action === "add")
        db.prepare(
          "INSERT INTO employees (id,username,salt,hash) VALUES(?,?,?,?)",
        ).run(randomUUID(), username, salt, hash);
      else if (
        !db
          .prepare(
            "UPDATE employees SET salt=?,hash=?,revision=revision+1 WHERE username=?",
          )
          .run(salt, hash, username).changes
      )
        throw Error();
    } else {
      const enabled = action === "enable" ? 1 : 0;
      if (
        !db
          .prepare(
            "UPDATE employees SET enabled=?,revision=revision+1 WHERE username=? AND enabled<>?",
          )
          .run(enabled, username, enabled).changes
      )
        throw Error();
    }
    console.log("Account updated.");
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  process.umask(0o077);
  try {
    await manage();
  } catch {
    console.error(
      "Account unchanged. Use node accounts.ts add|reset|disable|enable|profile username. For add or reset, pipe one password of 12–256 characters via stdin.",
    );
    process.exitCode = 1;
  }
}
