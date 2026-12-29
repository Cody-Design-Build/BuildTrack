import type { DatabaseSync } from "node:sqlite";
export class WorkflowError extends Error {}
function text(value: unknown, max: number, required = false) {
  if (value === undefined && !required) return "";
  if (
    typeof value !== "string" ||
    value.length > max ||
    value.includes("\0") ||
    (required && !value.trim())
  )
    throw new WorkflowError("Check the workflow fields and length.");
  return value.trim();
}
export function definition(data: Record<string, unknown>) {
  const fields = data.inputs ?? [];
  if (!Array.isArray(fields) || fields.length > 8)
    throw new WorkflowError("Use up to eight inputs.");
  const inputs = fields.map((label) => text(label, 80, true));
  if (
    inputs.some((s) => /[\x00-\x1f]/.test(s)) ||
    new Set(inputs.map((s) => s.toLowerCase())).size !== inputs.length
  )
    throw new WorkflowError("Use distinct input labels.");
  return {
    title: text(data.title, 100, true),
    description: text(data.description, 300),
    prompt: text(data.prompt, 4000, true),
    inputs,
    skill: text(data.skill, 80),
    review: text(data.review, 500),
    completion: text(data.completion, 500),
    favorite: data.favorite === true,
    source: text(data.source, 150),
  };
}
type Workflow = ReturnType<typeof definition> & {
  id: string;
  revision: number;
};
export function personalWorkflows(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS personal(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL) STRICT;
 CREATE TABLE IF NOT EXISTS workflow_proposals(session TEXT PRIMARY KEY,body TEXT) STRICT;
 CREATE TABLE IF NOT EXISTS workflow_runs(session TEXT PRIMARY KEY,request TEXT UNIQUE,workflow TEXT,revision INTEGER,title TEXT,started INTEGER,outcome TEXT,finished INTEGER) STRICT`);
  const all = db.prepare("SELECT body FROM personal ORDER BY rowid DESC");
  const byId = db.prepare("SELECT body FROM personal WHERE id=?");
  const lookup = db.prepare(
    "SELECT session FROM workflow_runs WHERE request=?",
  );
  const history = db.prepare(
    "SELECT workflow,revision,title,started,outcome,finished FROM workflow_runs WHERE session=?",
  );
  const done = db.prepare(
    "UPDATE workflow_runs SET outcome=?,finished=? WHERE session=? AND finished IS NULL",
  );
  function get(id: string): Workflow | undefined {
    const row = byId.get(id);
    return row ? JSON.parse(String(row.body)) : undefined;
  }
  function check(data: Record<string, unknown>) {
    const prev = get(text(data.id, 80, true));
    if (!prev || prev.revision !== data.revision)
      throw new WorkflowError("Workflow changed. Reopen it before continuing.");
    return prev;
  }
  const proposed = db.prepare(
    "SELECT body FROM workflow_proposals WHERE session=?",
  );
  return {
    proposal(session: string): Partial<Workflow> | undefined {
      const row = proposed.get(session);
      return row ? JSON.parse(String(row.body)) : undefined;
    },
    dismiss(session: string) {
      db.prepare("DELETE FROM workflow_proposals WHERE session=?").run(session);
    },
    propose(session: string, data: Record<string, unknown>, update: boolean) {
      const prev = update ? check(data) : undefined;
      const item = {
        ...prev,
        ...definition({ ...prev, ...data, source: prev?.source }),
      };
      if (
        /https?:|@|bearer |password|secret|api[_ -]?key|sk-[a-z0-9]{12}|\d{7}/i.test(
          JSON.stringify({ ...item, id: undefined, source: undefined }),
        )
      )
        throw new WorkflowError("Remove private details.");
      db.prepare("INSERT OR REPLACE INTO workflow_proposals VALUES(?,?)").run(
        session,
        JSON.stringify(item),
      );
    },
    get,
    list: (): Workflow[] =>
      all.all().map((row) => JSON.parse(String(row.body))),
    save(data: Record<string, unknown>) {
      const prev = data.id === undefined ? undefined : check(data);
      if (!prev && all.all().length >= 64)
        throw new WorkflowError("Limit of 64 personal workflows reached.");
      const item = {
        ...definition(data),
        id: prev?.id ?? "my:" + crypto.randomUUID(),
        revision: (prev?.revision ?? 0) + 1,
      };
      db.prepare("INSERT OR REPLACE INTO personal VALUES(?,?,?)").run(
        item.id,
        item.revision,
        JSON.stringify(item),
      );
      return item;
    },
    remove(data: Record<string, unknown>) {
      db.prepare("DELETE FROM personal WHERE id=?").run(check(data).id);
    },
    submitted: (request: string) => lookup.get(request)?.session,
    record(
      session: string,
      item: Pick<Workflow, "id" | "title" | "revision">,
      request: string,
    ) {
      db.prepare(
        "INSERT INTO workflow_runs VALUES(?,?,?,?,?,?,'running',NULL)",
      ).run(session, request, item.id, item.revision, item.title, Date.now());
    },
    finish(session: string, outcome: string) {
      done.run(outcome, Date.now(), session);
    },
    run: (id: string) => history.get(id),
  };
}
