import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { activityOutcome, openRuntime } from "./runtime.ts";

test("activity distinguishes unsent drafts, automatic actions and failed writes", () => {
  assert.equal(activityOutcome('{"drafted":true,"sent":false,"declined":true}'), "Draft saved, not sent");
  assert.equal(activityOutcome('{"drafted":true,"sent":true}'), "Sent after approval");
  assert.equal(activityOutcome('{"reviewCard":"not_required","error":false}'), "Automatic · No review required");
  assert.equal(activityOutcome('{"reviewCard":"approved","error":true}'), "Check result");
  assert.equal(activityOutcome('{"content":[{"reviewCard":"approved"}]}'), undefined);
});

test("SQLite restarts an interrupted stream and keeps stopped neighbors separate", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cdb-durable-"));
  let runtime = await openRuntime(dir, true);
  t.after(async () => {
    await runtime.close();
    await rm(dir, { force: true, recursive: true });
  });
  const first = await runtime.send(null, "Permit status");
  const other = await runtime.send(null, "Siding estimate");
  await assert.rejects(runtime.send(first, "conflicting"), /busy/);
  await assert.rejects(runtime.send("999999", "missing"), /Unknown/);
  await runtime.stop(other);
  async function get(id: string) {
    const session = (await runtime.list()).find((s) => s.id === id);
    assert.ok(session);
    return session;
  }
  await delay(600);
  const partial = await get(first);
  assert.equal(partial.running, true);
  assert.match(partial.messages[1]?.text ?? "", /^Offline/);
  assert.equal((await get(other)).running, false);
  await runtime.close();
  runtime = await openRuntime(dir, true);
  for (let i = 0; i < 100 && (await get(first)).running; i++) await delay(100);
  const done = await get(first);
  assert.equal(done.running, false);
  assert.deepEqual(
    done.messages.map((m) => m.role),
    ["user", "assistant"],
  );
  assert.match(done.messages[1].text, /Permit status/);
  assert.doesNotMatch(done.messages[1].text, /Siding estimate/);
  assert.equal((await get(other)).error, "Stopped");
  const res = await Promise.allSettled([
    runtime.send(first, "next"),
    runtime.send(first, "repeat"),
  ]);
  assert.equal(res.filter((r) => r.status === "fulfilled").length, 1);
  await runtime.stop(first);
});
test("field submissions recover original prompts and receipts without exposing hidden instructions", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cdb-field-"));
  let r = await openRuntime(dir, true);
  t.after(async () => {
    await r.close();
    await rm(dir, { recursive: true, force: true });
  });
  const image = {
    type: "image" as const,
    mimeType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  };
  const receipt = { id: "a".repeat(64), name: "A101.pdf", page: 2 };
  await r.send(null, "Check revision", [{ ...receipt, image }], {
    id: "humanizer",
    instructions: "private test instructions",
  });
  for (let i = 0; i < 100 && (await r.list())[0]?.running; i++)
    await delay(100);
  await r.close();
  r = await openRuntime(dir, true);
  const [s] = await r.list();
  assert.deepEqual(s.messages[0], {
    role: "user",
    text: "Check revision",
    files: [receipt],
    skill: "humanizer",
  });
  assert.match(s.messages[1].text, /A101.pdf.*page 2/);
  assert.doesNotMatch(JSON.stringify(s), /private test instructions|iVBOR/);
});

test("a real durable tool round sees only the submitting conversation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cdb-linked-"));
  const r = await openRuntime(dir, true);
  t.after(async () => {
    await r.close();
    await rm(dir, { force: true, recursive: true });
  });
  const linked = await r.send(null, "Who are the homeowners?", [], undefined, {
    ask: [],
    jobs: [
      { name: "Cedar", details: { contacts: ["Rowan Lee"] }, linkedOrders: [] },
    ],
  });
  const blank = await r.send(null, "Who are the homeowners?", [], undefined, {
    ask: [],
    jobs: [],
  });
  for (let i = 0; i < 100 && (await r.list()).some((s) => s.running); i++)
    await delay(100);
  const all = await r.list();
  assert.match(
    all.find((s) => s.id === linked)!.messages.at(-1)!.text,
    /Rowan Lee/,
  );
  assert.match(
    all.find((s) => s.id === blank)!.messages.at(-1)!.text,
    /Unavailable/,
  );
});

test("page evidence belongs to one turn and is not a durable job link", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cdb-page-"));
  const r = await openRuntime(dir, true);
  t.after(async () => {
    await r.close();
    await rm(dir, { recursive: true, force: true });
  });
  const ask = async (
    id: string | null,
    page?: { label: string; scope: string; rows: string[] },
    view?: { surfaceEnabled: boolean; activeView: { id: string; page: string }; delegated?: boolean },
  ) => {
    const key = await r.send(id, "What page is this?", [], undefined, {
      ask: [],
      jobs: [],
      ...view,
      page,
    });
    for (let i = 0; i < 100 && (await r.list()).some((s) => s.running); i++)
      await delay(100);
    return (await r.list()).find((s) => s.id === key)!;
  };
  const first = await ask(null, {
    label: "Base jobs",
    scope: "Filtered",
    rows: ["sample"],
  });
  assert.match(first.messages.at(-1)!.text, /Base jobs/);
  const view = { surfaceEnabled: true, activeView: { id: crypto.randomUUID(), page: "late" } };
  const personal = await ask(first.id, undefined, view);
  assert.match(personal.messages.at(-1)!.text, /Personal view/);
  assert.doesNotMatch(JSON.stringify(personal.messages), new RegExp(view.activeView.id));
  for (const hint of [undefined, { ...view, surfaceEnabled: false }, { ...view, delegated: true }])
    assert.match((await ask(first.id, undefined, hint)).messages.at(-1)!.text, /Unavailable/);
});

test("Durable discovers skills, loads only named procedures and rechecks access", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "skill-round-"));
  let allowed = true;
  let checks = 0;
  const runtime = await openRuntime(dir, true, {
    connected: async () => "{}",
    skills: [
      {id:"design-views",title:"Design Surfaces and Views",description:"Design",workflow:true,references:[]},
      {id:"design-actions",title:"Design Actions and Workflows",description:"Actions",workflow:true,references:[]},
      {id:"design-data",title:"Design Data and Relationships",description:"Data",workflow:true,references:[]},
      {id:"private-flow",title:"Selected only",description:"Other",workflow:true,references:[]},
      {
        id: "humanizer",
        title: "Natural writing",
        description: "Write plainly",
        references: ["references/style.md"],
      },
    ],
    references: new Map([
      ["humanizer/references/style.md", "private guidance"],
    ]),
    instructions: new Map([
      ["humanizer", "private guidance"],
      ["design-views", "Ask about the goal"],
      ["design-actions", "Confirm task actions"],
      ["design-data", "Confirm relationships"],
      ["private-flow", "Selected only"],
      ["other", "unlisted"],
    ]),
    authorize: async () => {
      checks++;
      return allowed;
    },
  });
  t.after(async () => {
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  });
  async function ask(text: string) {
    const id = await runtime.send(null, text);
    for (let i = 0; i < 100; i++) {
      const s = (await runtime.list()).find((s) => s.id === id);
      if (s && !s.running && s.messages.length === 2) return s.messages[1].text;
      await delay(100);
    }
    throw Error("No tool reply");
  }
  assert.equal(await ask("List available skills"), "Design Surfaces and Views, Design Actions and Workflows, Design Data and Relationships, Natural writing, Crew scheduling and hours");
  assert.equal(await ask("Load skill design-views"), "Loaded design-views");
  assert.equal(await ask("Load skill design-actions"), "Loaded design-actions");
  assert.equal(await ask("Load skill design-data"), "Loaded design-data");
  assert.equal(await ask("Load skill private-flow"), "Unavailable");
  assert.equal(await ask("Load skill buildtrack-crew"), "Loaded buildtrack-crew");
  assert.equal(await ask("Load skill humanizer"), "Loaded humanizer");
  assert.equal(await ask("Load skill other"), "Unavailable");
  assert.equal(await ask("Load skill ../humanizer"), "Unavailable");
  assert.equal(
    await ask("Load skill humanizer references/style.md"),
    "Loaded references/style.md",
  );
  assert.equal(
    await ask("Load skill humanizer references/other.md"),
    "Unavailable",
  );
  allowed = false;
  assert.equal(
    await ask("Load skill humanizer references/style.md"),
    "Unavailable",
  );
  assert.equal(await ask("Load skill humanizer"), "Unavailable");
  assert.equal(await ask("Load skill buildtrack-crew"), "Unavailable");
  assert.equal(await ask("List available skills"), "Unavailable");
  assert.ok(checks >= 4);
  assert.doesNotMatch(
    JSON.stringify(await runtime.list()),
    /private guidance|unlisted/,
  );
});

test("Durable workflow tools leave a private proposal for explicit review", async (t) => {
  const { personalWorkflows } = await import("./personal.ts");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  const personal = personalWorkflows(db);
  let access = true;
  const dir = await mkdtemp(join(tmpdir(), "cdb-recipe-"));
  const runtime = await openRuntime(dir, true, {
    personal,
    skills: [],
    instructions: new Map(),
    references: new Map(),
    authorize: async () => access,
  });
  t.after(async () => {
    await runtime.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  async function propose() {
    const id = await runtime.send(null, "Preview workflow proposal");
    for (let i = 0; i < 100; i++) {
      const s = (await runtime.list()).find((s) => s.id === id);
      if (s && !s.running && s.messages.length === 2) return id;
      await delay(60);
    }
    throw Error("No reply");
  }
  const first = await propose();
  assert.equal(personal.proposal(first)?.title, "Weekly bids");
  assert.deepEqual(personal.list(), []);
  access = false;
  assert.equal(personal.proposal(await propose()), undefined);
});

test("temporary tab suggestions follow full Agent for this turn only", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cdb-tab-"));
  const runtime = await openRuntime(dir, true);
  t.after(async () => {
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  });
  let id: string | null = null;
  async function suggest(label: string, delegated = false) {
    id = await runtime.send(id, "Preview overdue tasks tab", [], undefined, {
      ask: [], jobs: [], delegated, permission: "read-only",
      page: { label, scope: "{}", rows: [] },
    });
    for (let i = 0; i < 100 && (await runtime.list()).some(s => s.running); i++) await delay(100);
    return (await runtime.list()).find(s => s.id === id)?.messages.at(-1)?.text ?? "";
  }
  assert.match(await suggest("Agent workspace"), /```agent-view\n.*"due":"overdue"/);
  assert.doesNotMatch(await suggest("Surface"), /```agent-view/);
  assert.doesNotMatch(await suggest("Agent workspace", true), /```agent-view/);
});

test("collection previews require a current writable owner catalog and a direct chat", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cdb-collection-"));
  const runtime = await openRuntime(dir, true);
  t.after(async () => {
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  });
  let id: string | null = null;
  async function propose(permission: "automatic" | "ask" | "read-only", owner = true, delegated = false) {
    id = await runtime.send(id, "Preview equipment collection", [], undefined, {
      ask: [], jobs: [], delegated, permission,
      page: { label: "Agent workspace", scope: "{}", rows: [] },
      design: { screens: [], canDesignCollections: owner },
    });
    for (let i = 0; i < 100 && (await runtime.list()).some(s => s.running); i++) await delay(100);
    return (await runtime.list()).find(s => s.id === id)?.messages.at(-1)?.text ?? "";
  }
  assert.match(await propose("ask"), /\x60{3}collection-proposal\n.*"name":"Equipment"/);
  assert.doesNotMatch(await propose("read-only"), /collection-proposal/);
  assert.doesNotMatch(await propose("automatic", false), /collection-proposal/);
  assert.doesNotMatch(await propose("automatic", true, true), /collection-proposal/);
});
