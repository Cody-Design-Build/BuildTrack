import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

export function openDrafts(root: string, company: string) {
  const db = new DatabaseSync(join(root, "skill-drafts.sqlite"));
  db.exec(`CREATE TABLE IF NOT EXISTS drafts (
 company TEXT NOT NULL, owner TEXT NOT NULL, id TEXT NOT NULL,
 revision INTEGER NOT NULL, updated INTEGER NOT NULL, markdown TEXT NOT NULL,
 PRIMARY KEY(company,owner,id,revision)) STRICT`);
  const list =
    db.prepare(`SELECT id, max(revision) AS revision, updated FROM drafts
 WHERE company=? AND owner=? GROUP BY id ORDER BY updated DESC,id`);
  const read = db.prepare(
    "SELECT id,revision,updated,markdown FROM drafts WHERE company=? AND owner=? AND id=? AND revision=?",
  );
  // Compare and append in one statement so stale tabs cannot overwrite newer work.
  const append = db.prepare(`INSERT INTO drafts SELECT ?,?,?,?,?,?
 WHERE ?=(SELECT coalesce(max(revision),0) FROM drafts WHERE company=? AND owner=? AND id=?)`);
  db.exec(
    `CREATE TABLE IF NOT EXISTS reviews(company TEXT,owner TEXT,id TEXT PRIMARY KEY,created INTEGER,body TEXT,status TEXT,feedback TEXT,reviewer TEXT) STRICT`,
  );
  const pending = db.prepare(
    "SELECT id,created,body FROM reviews WHERE company=? AND status='pending' ORDER BY created LIMIT 100",
  );
  return {
    propose(owner: string, body: string) {
      const id = crypto.randomUUID();
      const inserted = db
        .prepare(
          "INSERT INTO reviews SELECT ?,?,?,?,?,'pending','','' WHERE (SELECT count(*) FROM reviews WHERE company=? AND owner=? AND status='pending')<10",
        )
        .run(company, owner, id, Date.now(), body, company, owner);
      return inserted.changes ? id : null;
    },
    pending: () =>
      pending
        .all(company)
        .map((r) => ({
          id: String(r.id),
          created: r.created,
          workflow: JSON.parse(String(r.body)),
        })),
    decisions: (owner: string) =>
      db
        .prepare(
          "SELECT id,created,status,feedback,json_extract(body,'$.title') AS title FROM reviews WHERE company=? AND owner=? ORDER BY created DESC LIMIT 30",
        )
        .all(company, owner),
    decide(id: string, actor: string, status: string, feedback: string) {
      db.prepare(
        "UPDATE reviews SET status=?,reviewer=?,feedback=? WHERE company=? AND id=? AND status='pending'",
      ).run(status, actor, feedback, company, id);
    },
    list: (owner: string) => list.all(company, owner),
    read: (owner: string, id: string, revision: number) =>
      read.get(company, owner, id, revision),
    save(owner: string, input: unknown) {
      if (
        !input ||
        typeof input !== "object" ||
        Object.keys(input).length !== 3 ||
        !("id" in input) ||
        !("revision" in input) ||
        !("markdown" in input)
      )
        return "invalid";
      const { id, revision, markdown } = input;
      if (
        typeof id !== "string" ||
        id.length > 64 ||
        !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id) ||
        typeof revision !== "number" ||
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        typeof markdown !== "string" ||
        !markdown.trim() ||
        markdown.includes("\0") ||
        Buffer.byteLength(markdown) > 65536
      )
        return "invalid";
      return append.run(
        company,
        owner,
        id,
        revision + 1,
        Date.now(),
        markdown,
        revision,
        company,
        owner,
        id,
      ).changes === 1
        ? "saved"
        : "conflict";
    },
    close: () => db.close(),
  };
}
