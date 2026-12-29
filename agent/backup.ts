import { DatabaseSync } from "node:sqlite";
import {
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  statSync,
  existsSync,
  renameSync,
  rmSync,
  mkdtempSync,
} from "node:fs";
import { resolve, join, dirname } from "node:path";
import { homedir } from "node:os";

// One writer per team root. An OS-managed lock disappears even after a hard stop.
export function teamLock(root: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(root, "team.lock.sqlite"));
  try {
    db.exec("BEGIN EXCLUSIVE");
  } catch {
    db.close();
    throw Error("Stop the team service before opening this workspace again.");
  }
  return db;
}
export function transfer(root: string, action: string, archive: string) {
  if (!["backup", "restore"].includes(action) || !archive)
    throw Error("Expected backup or restore and a new archive path");
  const target = resolve(archive);
  if (target.startsWith(resolve(root) + "/") || target === resolve(root))
    throw Error("Use a backup location outside the team directory.");
  const lock = teamLock(root);
  const out = action === "backup" ? target : join(root, "employees");
  if (existsSync(out)) {
    lock.close();
    throw Error(
      "Destination already exists. Never overwrite an existing workspace.",
    );
  }
  const stage = mkdtempSync(join(dirname(out), ".cdb-copy-"));
  try {
    const input = action === "backup" ? join(root, "employees") : target;
    const source = new DatabaseSync(
      join(action === "backup" ? root : target, "accounts.sqlite"),
      { readOnly: true },
    );
    try {
      const users = source.prepare("SELECT id,username FROM employees").all();
      if (action === "backup") {
        // Only immutable identity bindings, no password verifier, login cookies or provider keys.
        const index = new DatabaseSync(join(stage, "accounts.sqlite"));
        index.exec(
          "CREATE TABLE employees(id TEXT PRIMARY KEY,username TEXT UNIQUE)",
        );
        for (const u of users)
          index
            .prepare("INSERT INTO employees VALUES(?,?)")
            .run(u.id, u.username);
        index.close();
      } else {
        const current = new DatabaseSync(join(root, "accounts.sqlite"));
        try {
          for (const u of users)
            if (
              !current
                .prepare("SELECT 1 FROM employees WHERE id=? AND username=?")
                .get(u.id, u.username)
            )
              throw Error("Employee binding changed");
          current.exec("DELETE FROM sessions");
        } finally {
          current.close();
        }
      }
      for (const { id } of users) {
        if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id))
          throw Error("Invalid employee binding");
        const data = join(input, id, "data");
        if (!existsSync(data)) continue;
        if (statSync(data).isDirectory() === false)
          throw Error("Invalid workspace");
        const destination = join(stage, id, "data");
        cpSync(data, destination, {
          recursive: true,
          filter: (path) => {
            const s = lstatSync(path);
            if (!s.isFile() && !s.isDirectory())
              throw Error("Unexpected workspace file");
            return true;
          },
        });
        for (const f of readdirSync(destination, {
          recursive: true,
          encoding: "utf8",
        })) {
          if (!f.endsWith(".sqlite")) continue;
          const check = new DatabaseSync(join(destination, f), {
            readOnly: true,
          });
          try {
            if (
              check.prepare("PRAGMA integrity_check").get()?.integrity_check !==
              "ok"
            )
              throw Error("Damaged database");
          } finally {
            check.close();
          }
        }
      }
    } finally {
      source.close();
    }
    renameSync(stage, out);
  } finally {
    lock.close();
    rmSync(stage, { force: true, recursive: true });
  }
}
if (import.meta.main) {
  process.umask(0o077);
  transfer(
    process.env.BUILDTRACK_TEAM || join(homedir(), ".local/share/buildtrack-agent/team"),
    process.argv[2],
    process.argv[3],
  );
}
