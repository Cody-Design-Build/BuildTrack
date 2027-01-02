import { createHash } from "node:crypto";
import { fromGateway, priceLine, requestWorkspaceAction } from "./gate.ts";
import { activeView, sessionTitle, resolveSession, type SessionRead } from "./session-context.ts";
import { recordLinks, LinkError } from "./links.ts";
import { personalWorkflows, WorkflowError } from "./personal.ts";
import { loadCatalog } from "./catalog.ts";
import { prepareFiles, readFileReceipt, FileError } from "./files.ts";
import { createServer, get, type IncomingMessage } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { join } from "node:path";
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { openRuntime } from "./runtime.ts";

process.umask(0o077);
const offline = process.argv.includes("--offline");
const port = Number(process.env.PORT ?? 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw Error("Invalid PORT");
const host = "127.0.0.1:" + port;
const dir = join(
  process.env.BUILDTRACK_DATA ||
    join(homedir(), ".local/share/buildtrack-agent"),
  offline ? "demo" : "private",
);
mkdirSync(dir, { recursive: true, mode: 0o700 });
// Hold an operating-system backed lock for the life of this worker, including crash recovery.
const lock = new DatabaseSync(join(dir, "worker.sqlite"));
try {
  lock.exec("BEGIN EXCLUSIVE");
} catch {
  throw Error("This workspace is already running.");
}
const db = new DatabaseSync(join(dir, "sidebar.sqlite"));
db.exec(
  "CREATE TABLE IF NOT EXISTS sidebar(id TEXT PRIMARY KEY,title TEXT,updated INTEGER,started INTEGER,settled INTEGER,pinned INTEGER,unread INTEGER,running INTEGER) STRICT",
);
db.exec(
  "CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY, namespace TEXT NOT NULL) STRICT",
);
db.prepare("INSERT OR IGNORE INTO workspace VALUES(1,?)").run(
  crypto.randomUUID(),
);
const workspaceId = db
  .prepare("SELECT namespace FROM workspace WHERE id=1")
  .get()!.namespace;
// This database belongs to one verified reader. All their devices share one read cursor.
db.exec(
  "CREATE TABLE IF NOT EXISTS reading(id TEXT PRIMARY KEY, lastRead INTEGER NOT NULL) STRICT",
);
const read = db.prepare(
  "SELECT sidebar.*,reading.lastRead FROM sidebar LEFT JOIN reading USING(id) WHERE sidebar.id=?",
);
db.exec(
  "CREATE TABLE IF NOT EXISTS session_settings(id TEXT PRIMARY KEY, instructions TEXT NOT NULL) STRICT",
);
const preferences = db.prepare(
  "SELECT instructions FROM session_settings WHERE id=?",
);
const setPreferences = db.prepare(
  "INSERT OR REPLACE INTO session_settings VALUES(?,?)",
);
const instructionsFor = (id: string) =>
  String(preferences.get(id)?.instructions ?? "");
db.exec(
  "CREATE TABLE IF NOT EXISTS session_choices(id TEXT PRIMARY KEY, choices TEXT NOT NULL) STRICT",
);
const choices = db.prepare("SELECT choices FROM session_choices WHERE id=?");
const setChoices = db.prepare(
  "INSERT OR REPLACE INTO session_choices VALUES(?,?)",
);
const markRead = db.prepare("INSERT OR REPLACE INTO reading VALUES(?,?)");
const write = db.prepare(
  "INSERT OR REPLACE INTO sidebar VALUES(?,?,?,?,?,?,?,?)",
);

const worker = process.env.BUILDTRACK_WORKER === "yes";
const personal = personalWorkflows(db);
const links = recordLinks(db, worker, offline);
let generation = 0;
function workerCatalog(version = 0): ReturnType<typeof loadCatalog> & {
  pricing: boolean;
  connections: boolean;
  terminal: boolean;
} {
  const c = JSON.parse(
    readFileSync(
      version
        ? "/run/cdb/catalog-" + version + ".json"
        : "/run/cdb/catalog.json",
      "utf8",
    ),
  );
  return {
    ...c,
    instructions: new Map(c.instructions),
    references: new Map(c.references),
  };
}
const catalog = worker ? workerCatalog() : loadCatalog();
const runtime = await openRuntime(dir, offline, {
  terminal: worker && "terminal" in catalog && catalog.terminal === true,
  connected:
    worker && "connections" in catalog && catalog.connections === true
      ? requestWorkspaceAction
      : undefined,
  price:
    worker && "pricing" in catalog && catalog.pricing === true
      ? priceLine
      : undefined,
  personal,
  skills: catalog.skills,
  instructions: catalog.instructions,
  references: catalog.references,
  authorize: async () => {
    if (!worker) return true;
    await checkGate("/skill-access", 8000);
    return true;
  },
});
// The existing composer and transcript use one opaque selection per turn.
function revisionOf(workflow: unknown) {
  return parseInt(
    createHash("sha256")
      .update(JSON.stringify(workflow))
      .digest("hex")
      .slice(0, 12),
    16,
  );
}
function selections() {
  const options = new Map<string, string>(
    catalog.skills.map(({ id, title }) => [id, title]),
  );
  for (const { skill, skills } of catalog.workflows) {
    if (skill && skills)
      options.set(skill, skills.map((id) => options.get(id)).join(" + "));
  }
  return Array.from(options, ([id, title]) => {
    const skill = catalog.skills.find(s => s.id === id);
    return skill?.workflow ? { id, title, workflow: true, description: skill.description } : { id, title };
  });
}
let skillOptions = selections();
function authorize(req: IncomingMessage) {
  if (!worker) return Promise.resolve();
  const grant = req.headers["x-grant"];
  if (typeof grant !== "string" || !/^[a-f0-9-]{36}$/.test(grant))
    throw new InputError("Authorization required");
  const version = Number(req.headers["x-catalog"]);
  return checkGate("/" + grant, 3000).then(() => {
    if (!Number.isSafeInteger(version) || version < generation)
      throw new InputError("Catalog changed");
    if (version === generation) return;
    const next = workerCatalog(version);
    catalog.skills.splice(0, catalog.skills.length, ...next.skills);
    catalog.workflows = next.workflows;
    catalog.required = next.required;
    catalog.externalRequired = next.externalRequired;
    catalog.instructions.clear();
    catalog.references.clear();
    for (const [k, v] of next.instructions) catalog.instructions.set(k, v);
    for (const [k, v] of next.references) catalog.references.set(k, v);
    skillOptions = selections();
    generation = version;
  });
}
function checkGate(path: string, timeout: number) {
  return new Promise<void>((resolve, reject) => {
    const check = get(
      {
        socketPath: "/run/cdb/gate",
        agent: false,
        path,
        headers: { "x-catalog": String(generation) },
      },
      (res) => {
        res.resume();
        if (res.statusCode === 204) resolve();
        else reject(new InputError("Access revoked"));
      },
    );
    check.on("error", reject);
    check.setTimeout(timeout, () =>
      check.destroy(Error("Authorization expired")),
    );
  });
}
class InputError extends Error {}
function field(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new InputError("Enter between 1 and " + max + " characters.");
  return value.trim();
}
async function body(req: IncomingMessage) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json")
    throw new InputError("Expected JSON");
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const part of req) {
    bytes += part.length;
    if (bytes > (req.url === "/api/send" ? 17 * 1024 * 1024 : 200000))
      throw new InputError("Request too large");
    parts.push(part);
  }
  const value: unknown = JSON.parse(Buffer.concat(parts).toString());
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new InputError("Invalid input");
  return value as Record<string, unknown>;
}
function begin(id: string, text: string, page?: string) {
  const row = read.get(id);
  const now = Date.now();
  write.run(
    id,
    row?.title ?? sessionTitle(text, page),
    now,
    now,
    0,
    row?.pinned ?? 0,
    0,
    1,
  );
}
const finish = db.prepare(
  "UPDATE sidebar SET running=0,unread=1,updated=? WHERE id=?",
);
async function snapshot(
  directory?: Awaited<ReturnType<typeof links.directory>>,
) {
  const allowed = new Set(directory?.records.map((r) => r.id));
  const sessions = (await runtime.list()).map((s) => {
    let row = read.get(s.id);
    if (!row) {
      begin(s.id, s.messages[0]?.text || "New session");
      row = read.get(s.id)!;
    }
    if (row.running && !s.running) {
      row.updated = Date.now();
      row.unread = 1;
      finish.run(row.updated, s.id);
    }
    const run = personal.run(s.id);
    if (run && !run.finished && !s.running) {
      personal.finish(
        s.id,
        s.error === "Stopped"
          ? "stopped"
          : s.error
            ? "failed"
            : "reply finished",
      );
    }
    const { title, updated, started, settled, pinned, unread } = row;
    return {
      ...s,
      proposal: personal.proposal(s.id),
      workflowRun: run && personal.run(s.id),
      instructions: instructionsFor(s.id),
      links: directory ? links.visible(s.id, allowed) : undefined,
      title,
      updated,
      started,
      settled: !!settled,
      pinned: !!pinned,
      unread: !!unread,
      lastRead: row.lastRead,
    };
  });
  return {
    workspaceId,
    directory,
    skillDiscovery: catalog.skills.length > 0,
    skills: skillOptions,
    workflows: catalog.workflows.map((w) => ({
      ...w,
      companyRevision: revisionOf(w),
    })),
    personal: personal.list(),
    label: runtime.label,
    sessions,
  };
}
async function send(req: IncomingMessage, data: Record<string, unknown>) {
  const id = data.id === null ? null : field(data.id, 256);
  if (id !== null && !read.get(id)) throw new InputError("Unknown session");
  const text = field(data.text, 32000);
  if (id && (await runtime.list()).some((s) => s.id === id && s.running))
    throw new InputError("Wait for the current reply or stop it first.");
  const skill = data.skill === undefined ? undefined : field(data.skill, 80);
  const procedure = skill && catalog.instructions.get(skill);
  const delegated = req.headers["x-delegated"] === "1";
  const required = (delegated ? catalog.externalRequired : catalog.required)
    .map((id) => catalog.instructions.get(id))
    .join("\n\n");
  if (skill && !procedure) throw new InputError("That skill is unavailable.");
  const refs = await links.validate(req, data.links);
  const original = id ? links.saved(id) : [];
  const saved: string[] = refs ? JSON.parse(refs) : original;
  const directory = await links.directory(req);
  const pending = id
    ? JSON.parse(String(choices.get(id)?.choices ?? "[]"))
    : [];
  const resolved = resolveSession(directory.records, saved, text, pending);
  const linked: SessionRead = {
    delegated,
    surfaceEnabled: !delegated && data.surfaceEnabled === true,
    jobs: [],
    ask: resolved.ask,
    rename: (session, title) =>
      serial(async () => {
        // The authorized turn outlives the HTTP grant. Only its own sidebar row is writable.
        const name = field(title, 120);
        const result = db.prepare("UPDATE sidebar SET title=? WHERE id=?").run(name, session);
        if (!result.changes) throw new InputError("Unknown session");
        return name;
      }),
    turn: String(req.headers["x-grant"] ?? ""),
    permission:
      data.permission === "automatic" || data.permission === "read-only"
        ? data.permission
        : "ask",
  };
  if (linked.surfaceEnabled) linked.activeView = activeView(data.activeView);
  // Page evidence is supplied by the user. It never authorizes a record lookup.
  if (data.page !== undefined) {
    const page = data.page as NonNullable<SessionRead["page"]>;
    if (
      !page ||
      !Array.isArray(page.rows) ||
      page.rows.length > 10000 ||
      JSON.stringify(page).length > 600000
    )
      throw new InputError("Narrow the page selection.");
    linked.page = {
      label: field(page.label, 300),
      scope: field(page.scope, 6000),
      rows: page.rows.map((r) => field(r, 24000)),
    };
  }
  // Optional renderer metadata, never a grant. Ignore malformed or old clients.
  const design = data.design;
  if (!delegated && (linked.surfaceEnabled || linked.page?.label === "Agent workspace") &&
      design && typeof design === "object" && "screens" in design && Array.isArray(design.screens) &&
      JSON.stringify(design).length <= 16000 && design.screens.every(item =>
        typeof item?.to === "string" && /^\/[a-z-]*$/.test(item.to) && typeof item.label === "string")) {
    linked.design = { ...design, screens: linked.surfaceEnabled ? design.screens : [] };
  }
  const jobs = directory.records.filter(
    (r) => r.kind === "job" && resolved.ids.includes(r.id),
  );
  const mine =
    typeof data.workflow === "string" && data.workflow.startsWith("my:")
      ? personal.get(data.workflow)
      : undefined;
  let run: { id: string; title: string; revision: number } | undefined = mine;
  const submission =
    mine || (data.workflow !== undefined && data.submission !== undefined)
      ? field(data.submission, 64)
      : "";
  if (submission) {
    const existing = personal.submitted(submission);
    if (existing) return { id: existing };
  }
  function validateRevision() {
    if (
      mine &&
      (id !== null ||
        mine.revision !== data.revision ||
        personal.get(mine.id)?.revision !== mine.revision ||
        (mine.skill && mine.skill !== skill))
    )
      throw new InputError(
        "Workflow or required skill changed. Reopen it before starting.",
      );
  }
  if (mine) {
    validateRevision();
  } else if (data.workflow !== undefined) {
    const workflow = catalog.workflows.find((w) => w.id === data.workflow);
    if (!workflow)
      throw new InputError("Workflow unavailable. Refresh and try again.");
    const revision = revisionOf(workflow);
    if (data.revision !== undefined && data.revision !== revision)
      throw new InputError("Company workflow changed. Reopen it.");
    if (!id) run = { id: workflow.id, title: workflow.title, revision };
    if (workflow.requires && directory.status !== "live")
      throw new InputError("This workflow needs live BuildTrack access.");
    if (workflow.context && !jobs.length)
      throw new InputError(
        "Link an accessible job before starting this workflow.",
      );
  }
  // The visible page is a reference for this message, never a session filter.
  const scoped = resolved.focus
    ? jobs.filter((j) => j.id === resolved.focus)
    : jobs;
  if (scoped.length > 1) linked.ask = jobs.map((j) => j.name);
  else
    linked.jobs = await Promise.all(
      scoped.map(async (job) => ({
        name: job.name,
        details: await links.job(req, job.id).catch(() => null),
        linkedProposals: directory.records
          .filter(r => r.kind === "proposal" && r.related?.includes(job.id) && resolved.ids.includes(r.id))
          .map(r => r.name),
        linkedOrders: directory.records
          .filter(
            (r) =>
              r.kind === "change" &&
              r.related?.includes(job.id) &&
              resolved.ids.includes(r.id),
          )
          .map((r) => r.name),
      })),
    );
  const additions = resolved.ids.filter((key) => !saved.includes(key));
  const merged = [...saved, ...additions];
  if (merged.length > 20)
    throw new LinkError("Remove a link before adding another.");
  const instructions = id
    ? instructionsFor(id)
    : typeof data.instructions === "string"
      ? data.instructions.trim()
      : "";
  if (instructions.length > 2000)
    throw new InputError("Use at most 2000 characters.");
  const files = await prepareFiles(dir, data.files, worker ? req : undefined);
  return serial(async () => {
    await authorize(req);
    if (
      id &&
      (JSON.stringify(original) !== JSON.stringify(links.saved(id)) ||
        instructions !== instructionsFor(id))
    )
      throw new InputError("Session settings changed. Review and retry.");
    const defaults = worker && !delegated && "connections" in catalog && catalog.connections
      ? (await fromGateway(req, "memory")).toString()
      : "";
    validateRevision();
    const actual = await runtime.send(
      id,
      text,
      files,
      skill && procedure ? { id: skill, instructions: procedure } : undefined,
      linked,
      [defaults, instructions].filter(Boolean).join("\n"),
      required,
    );
    begin(actual, text, linked.page?.label);
    if (run) personal.record(actual, run, submission || crypto.randomUUID());
    setChoices.run(actual, JSON.stringify(resolved.pending));
    if (!id && instructions) setPreferences.run(actual, instructions);
    if (refs || additions.length) links.store(actual, JSON.stringify(merged));
    return { id: actual };
  });
}
async function command(
  path: string,
  data: Record<string, unknown>,
  refs?: string,
) {
  if (path === "/api/workflows") {
    if (data.action === "delete") {
      personal.remove(data);
      return {};
    }
    if (data.action !== "save")
      throw new WorkflowError("Unknown workflow action");
    if (data.skill && !catalog.instructions.has(field(data.skill, 80)))
      throw new WorkflowError("Unavailable skill.");
    const saved = personal.save(data);
    if (typeof data.proposal === "string") personal.dismiss(data.proposal);
    return saved;
  }
  const id = field(data.id, 256);
  if (!read.get(id)) throw new InputError("Unknown session");
  if (path === "/api/stop") {
    await runtime.stop(id);
    return {};
  }
  if (path === "/api/update") {
    const row = read.get(id)!;
    for (const key of Object.keys(data)) {
      if (key === "id" || key === "links") continue;
      if (
        key === "instructions" &&
        typeof data.instructions === "string" &&
        data.instructions.length <= 2000
      )
        continue;
      if (key === "title") row.title = field(data.title, 120);
      else if (
        (key === "pinned" ||
          key === "settled" ||
          (key === "unread" && data[key] === false)) &&
        typeof data[key] === "boolean"
      )
        row[key] = Number(data[key]);
      else throw new InputError("Invalid preference");
    }
    if (typeof data.instructions === "string")
      setPreferences.run(id, data.instructions.trim());
    if (refs) setChoices.run(id, "[]");
    links.store(id, refs);
    if (data.unread === false) markRead.run(id, Date.now());
    write.run(
      id,
      row.title,
      row.updated,
      row.started,
      row.settled,
      row.pinned,
      row.unread,
      row.running,
    );
    return {};
  }
  throw new InputError("Unknown command");
}
// Serialize admission and preference changes, never wait for model completion here.
let ready = Promise.resolve();
function serial<T>(fn: () => Promise<T>) {
  const result = ready.then(fn);
  ready = result.then(
    () => {},
    () => {},
  );
  return result;
}
const assets = new Map([
  ["/inter.woff2", "inter.woff2"],
  ["/", "index.html"],
  ["/app.js", "app.js"],
  ["/context.js", "context.js"],
  ["/style.css", "style.css"],
]);
let preparing = false;
const server = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Type", "application/json");
  const path = req.url ?? "";
  if (
    req.headers.host !== host ||
    (req.headers.origin && req.headers.origin !== "http://" + host) ||
    req.headers["sec-fetch-site"] === "cross-site"
  ) {
    res.writeHead(403).end();
    return;
  }
  try {
    if (path === "/favicon.ico") {
      res.writeHead(204).end();
      return;
    }
    const file = assets.get(path);
    if (req.method === "GET" && file) {
      res.setHeader(
        "Content-Type",
        file.endsWith("woff2")
          ? "font/woff2"
          : file.endsWith("js")
            ? "text/javascript"
            : file.endsWith("css")
              ? "text/css"
              : "text/html; charset=utf-8",
      );
      res.end(readFileSync(new URL("./web/" + file, import.meta.url)));
      return;
    }
    if (req.method === "GET" && (path === "/api" || path === "/api/activity")) {
      const directory =
        path === "/api" &&
        !(
          req.headers["x-defer-directory"] &&
          !worker &&
          !offline &&
          process.env.BUILDTRACK_PROFILES
        )
          ? await links.directory(req)
          : undefined;
      res.end(
        JSON.stringify(
          await serial(async () => {
            await authorize(req);
            return snapshot(directory);
          }),
        ),
      );
      return;
    }
    if (req.method === "POST" && path.startsWith("/api/")) {
      if (req.headers["x-workspace"] !== workspaceId) {
        res
          .writeHead(409)
          .end(
            JSON.stringify({ error: "Workspace changed. Reload to continue." }),
          );
        return;
      }
      const sending = path === "/api/send";
      if (sending && preparing)
        throw new InputError(
          "Another message is being prepared. Try again shortly.",
        );
      if (sending) preparing = true;
      try {
        const data = await body(req);
        await authorize(req);
        if (path === "/api/brief") {
          const result = await links.brief(req, field(data.id, 256));
          await authorize(req);
          res.end(JSON.stringify(result));
          return;
        }
        const refs =
          path === "/api/update"
            ? await links.validate(req, data.links)
            : undefined;
        if (path === "/api/file") {
          const session = (await runtime.list()).find((s) => s.id === data.id);
          const receipt = session?.messages
            .flatMap((m) => m.files ?? [])
            .find((f) => f.id === data.file);
          if (!receipt) {
            res
              .writeHead(404)
              .end(
                JSON.stringify({ error: "File not found in this session." }),
              );
            return;
          }
          const bytes = await readFileReceipt(dir, receipt.id);
          res.setHeader("Content-Type", "application/octet-stream");
          res.setHeader("Content-Disposition", "attachment");
          res.end(bytes);
          return;
        }
        if (res.destroyed) return;
        const result = sending
          ? await send(req, data)
          : await serial(async () => {
              await authorize(req);
              return command(path, data, refs);
            });
        res.end(JSON.stringify(result));
      } finally {
        if (sending) preparing = false;
      }
      return;
    }
    res.writeHead(404).end();
  } catch (e) {
    const input =
      e instanceof WorkflowError ||
      e instanceof InputError ||
      e instanceof FileError ||
      e instanceof LinkError;
    const bad = input || e instanceof SyntaxError;
    res.writeHead(bad ? 400 : 500).end(
      JSON.stringify({
        error: input
          ? e.message
          : bad
            ? "Invalid request"
            : "Could not complete the request. Refresh and try again.",
      }),
    );
  }
});
await snapshot({ status: "unavailable", records: [] });
if (worker) server.listen("/run/cdb/worker", () => console.log("ready"));
else if (process.env.BUILDTRACK_SOCKET) {
  const socket = process.env.BUILDTRACK_SOCKET;
  server.listen(socket, () => chmodSync(socket, 0o660));
} else
  server.listen(port, "127.0.0.1", () =>
    console.log(
      "BuildTrack Workspace — http://" + host + " — " + runtime.label,
    ),
  );
function shutdown() {
  server.close(async () => {
    await ready;
    await runtime.close();
    db.close();
    lock.close();
  });
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
