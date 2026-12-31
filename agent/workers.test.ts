import { loadCatalog } from "./catalog.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  renameSync,
  existsSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { workers } from "./workers.ts";
import { openAccounts } from "./accounts.ts";
import { teamLock, transfer } from "./backup.ts";

test("authorization is rechecked at admission and a stopped backup restores only private workspace data", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "cdb3-"));
  const root = join(base, "root");
  const archive = join(base, "archive");
  const password = crypto.randomUUID();
  assert.equal(
    spawnSync(process.execPath, ["accounts.ts", "add", "test"], {
      input: password,
      env: { ...process.env, BUILDTRACK_TEAM: root },
    }).status,
    0,
  );
  const accounts = openAccounts(root);
  const token = await accounts.login("test", password);
  assert(token);
  const id = accounts.verify(token)!.id;
  let pool = workers(root, true, accounts.active);
  t.after(async () => {
    await pool.close();
    accounts.close();
    rmSync(base, { recursive: true, force: true });
  });
  const get = async () =>
    JSON.parse(
      (
        await pool
          .get(id)
          .forward("/api", "GET", "", Buffer.alloc(0), () => true)
      ).bytes.toString(),
    );
  const { workspaceId } = await get();
  let reads = 0;
  const stale = await pool
    .get(id)
    .forward("/api", "GET", "", Buffer.alloc(0), () => ++reads === 1);
  assert.equal(stale.status, 400);
  assert(!stale.bytes.toString().includes("workspaceId"));
  const send = () =>
    Buffer.from(JSON.stringify({ id: null, text: "Synthetic field note" }));
  let checks = 0;
  const refused = await pool
    .get(id)
    .forward("/api/send", "POST", workspaceId, send(), () => ++checks < 3);
  assert.equal(checks, 3);
  assert.equal(refused.status, 400);
  assert.deepEqual((await get()).sessions, []);
  const preview = await pool
    .get(id)
    .forward(
      "/api/brief",
      "POST",
      workspaceId,
      Buffer.from(JSON.stringify({ id: "demo-job-1" })),
      () => true,
    );
  assert.equal(preview.status, 200);
  assert.match(preview.bytes.toString(), /Cedar House/);
  const sent = await pool
    .get(id)
    .forward("/api/send", "POST", workspaceId, send(), () => true);
  assert.equal(sent.status, 200);
  for (let i = 0; i < 80 && (await get()).sessions[0].running; i++)
    await delay(100);
  const created = await pool
    .get(id)
    .forward(
      "/api/workflows",
      "POST",
      workspaceId,
      Buffer.from(
        JSON.stringify({
          action: "save",
          title: "Weekly bids",
          prompt: "Wait five business days",
          inputs: ["Job"],
        }),
      ),
      () => true,
    );
  assert.equal(created.status, 200);
  const before = await get();
  assert.equal(before.personal[0].title, "Weekly bids");
  assert.equal(before.sessions[0].messages.length, 2);
  await pool.close();
  const keyPath = join(root, "employees", id, ".pi");
  mkdirSync(keyPath, { recursive: true });
  writeFileSync(join(keyPath, "synthetic-secret"), "outside backup");
  const lock = teamLock(root);
  assert.throws(() => transfer(root, "backup", archive), /Stop/);
  lock.close();
  transfer(root, "backup", archive);
  assert(!existsSync(join(archive, id, ".pi")));
  assert.throws(() => transfer(root, "restore", archive), /already exists/);
  renameSync(join(root, "employees"), join(root, "original"));
  transfer(root, "restore", archive);
  assert.equal(accounts.verify(token), undefined);
  pool = workers(root, true, accounts.active);
  const after = await get();
  assert.deepEqual(after.sessions, before.sessions);
  assert.deepEqual(after.personal, before.personal);
  assert.equal(after.workspaceId, workspaceId);
});

test("deferred snapshots, record connectors, and uploads are private per worker", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "cdb-team-fixture-"));
  const calls: string[] = [];
  const pool = workers(
    base,
    true,
    () => true,
    (id) => ({
      async directory() {
        calls.push(id);
        return { status: "live", records: [{ id, kind: "job", name: id }] };
      },
      async job() {
        throw Error();
      },
      async brief(record) {
        if (record !== id) throw Error();
        return { text: id };
      },
    }),
  );
  t.after(async () => {
    await pool.close();
    rmSync(base, { recursive: true, force: true });
  });
  const a = crypto.randomUUID(),
    b = crypto.randomUUID();
  const get = async (id: string, defer = false) =>
    JSON.parse(
      (
        await pool
          .get(id)
          .forward("/api", "GET", "", Buffer.alloc(0), () => true, defer)
      ).bytes.toString(),
    );
  assert.throws(() => pool.get("../outside"), /Invalid worker id/);
  const first = await get(a, true);
  assert(!Object.hasOwn(first, "directory"));
  assert.deepEqual(calls, []);
  const second = await get(b);
  assert.equal(second.directory.records[0].id, b);
  assert.equal((await get(a)).directory.records[0].id, a);
  assert.deepEqual(calls, [b, a]);
  const post = (id: string, workspace: string, path: string, data: unknown) =>
    pool
      .get(id)
      .forward(
        path,
        "POST",
        workspace,
        Buffer.from(JSON.stringify(data)),
        () => true,
      );
  assert.equal(
    (await post(b, second.workspaceId, "/api/brief", { id: a })).status,
    400,
  );
  const pixel = {
    name: "Private.png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  };
  const result = await post(a, first.workspaceId, "/api/send", {
    id: null,
    text: "test",
    files: [pixel],
  });
  assert.equal(result.status, 200, result.bytes.toString());
  const [session] = (await get(a, true)).sessions;
  const receipt = { id: session.id, file: session.messages[0].files[0].id };
  assert.equal(
    (await post(a, first.workspaceId, "/api/file", receipt)).bytes.toString(
      "base64",
    ),
    pixel.data,
  );
  assert.equal(
    (await post(b, second.workspaceId, "/api/file", receipt)).status,
    404,
  );
  assert.deepEqual((await get(b, true)).sessions, []);
});

test("worker sends a vetted combination without echoing procedure text", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cdb-skill-worker-"));
  const ops = join(root, "ops");
  const previous = process.env.BUILDTRACK_OPERATIONS;
  process.env.BUILDTRACK_OPERATIONS = ops;
  let published: ReturnType<typeof loadCatalog>;
  let allowed = true;
  const employee = crypto.randomUUID();
  const calls: string[] = [];
  const pool = workers(
    root,
    true,
    () => true,
    undefined,
    async (id) => {
      calls.push(id);
      return allowed;
    },
    () => published,
  );
  t.after(async () => {
    if (previous === undefined) delete process.env.BUILDTRACK_OPERATIONS;
    else process.env.BUILDTRACK_OPERATIONS = previous;
    await pool.close();
    rmSync(root, { recursive: true, force: true });
  });
  for (const id of ["humanizer", "company-help"]) {
    mkdirSync(join(ops, "skills", id), { recursive: true });
    writeFileSync(join(ops, "skills", id, "SKILL.md"), "PRIVATE " + id);
  }
  mkdirSync(join(ops, "skills/humanizer/references"));
  writeFileSync(
    join(ops, "skills/humanizer/references/style.md"),
    "PRIVATE example",
  );
  writeFileSync(
    join(ops, "skills/inventory.json"),
    JSON.stringify({
      version: 1,
      skills: [
        { id: "humanizer", references: ["references/style.md"] },
        { id: "company-help", dependsOn: ["humanizer"] },
      ],
    }),
  );
  mkdirSync(join(ops, "workflows"));
  writeFileSync(
    join(ops, "workflows/catalog.json"),
    JSON.stringify({
      version: 1,
      workflows: [
        {
          id: "guide",
          title: "Guide",
          prompt: "Explain",
          skills: ["humanizer", "company-help"],
        },
      ],
    }),
  );
  published = loadCatalog(ops);
  const worker = pool.get(employee);
  const get = async () =>
    JSON.parse(
      (
        await worker.forward("/api", "GET", "", Buffer.alloc(0), () => true)
      ).bytes.toString(),
    );
  const initial = await get();
  const skill = initial.workflows[0].skill;
  assert.equal(skill, "humanizer+company-help");
  const send = await worker.forward(
    "/api/send",
    "POST",
    initial.workspaceId,
    Buffer.from(JSON.stringify({ id: null, text: "Explain", skill })),
    () => true,
  );
  assert.equal(send.status, 200);
  for (let i = 0; i < 100 && (await get()).sessions[0].running; i++)
    await delay(100);
  const snapshot = await get();
  assert.equal(snapshot.sessions[0].messages[0].skill, skill);
  assert.match(snapshot.sessions[0].messages[1].text, /Explain/);
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE/);
  async function load(text = "Load skill humanizer") {
    const result = await worker.forward(
      "/api/send",
      "POST",
      initial.workspaceId,
      Buffer.from(JSON.stringify({ id: null, text })),
      () => true,
    );
    assert.equal(result.status, 200);
    const { id } = JSON.parse(result.bytes.toString());
    for (let i = 0; i < 100; i++) {
      const session = (await get()).sessions.find(
        (s: { id: string }) => s.id === id,
      );
      if (session?.messages.length === 2 && !session.running)
        return session.messages[1].text;
      await delay(100);
    }
    throw Error("Worker failed to answer");
  }
  assert.equal(await load(), "Loaded humanizer");
  assert.equal(
    await load("Load skill humanizer references/style.md"),
    "Loaded references/style.md",
  );
  assert.doesNotMatch(JSON.stringify(await get()), /PRIVATE/);
  allowed = false;
  assert.equal(await load(), "Unavailable");
  assert.deepEqual(calls, [employee, employee, employee]);
  allowed = true;
  published = loadCatalog(ops, new Map([["humanizer", null]]));
  assert.deepEqual((await get()).skills, []);
  assert.deepEqual((await get()).workflows, []);
  assert.equal((await get()).sessions.length, snapshot.sessions.length + 3);
  published = loadCatalog(ops);
  assert.equal((await get()).workflows[0].skill, skill);
  assert.equal(await load(), "Loaded humanizer");
});

test("only an employee's own chat receives fresh defaults, separate from session instructions", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "memory-worker-"));
  const reads: string[] = [];
  const id = crypto.randomUUID();
  const pool = workers(
    root,
    true,
    () => true,
    undefined,
    undefined,
    undefined,
    async () => "{}",
    (member) => {
      reads.push(member);
      return "SAMPLE PRIVATE DEFAULT";
    },
  );
  t.after(async () => {
    await pool.close();
    rmSync(root, { recursive: true, force: true });
  });
  const worker = pool.get(id);
  const get = async () =>
    JSON.parse(
      (
        await worker.forward("/api", "GET", "", Buffer.alloc(0), () => true)
      ).bytes.toString(),
    );
  const { workspaceId } = await get();
  for (const delegated of [undefined, "delegated", undefined]) {
    const reply = await worker.forward(
      "/api/send",
      "POST",
      workspaceId,
      Buffer.from(
        JSON.stringify({
          id: null,
          text: "Hello",
          instructions: "Only for this conversation",
        }),
      ),
      () => true,
      false,
      delegated,
    );
    assert.equal(reply.status, 200, reply.bytes.toString());
    assert.doesNotMatch(JSON.stringify(await get()), /SAMPLE PRIVATE DEFAULT/);
  }
  assert.deepEqual(reads, [id, id]);
});
