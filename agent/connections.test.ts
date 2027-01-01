import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import assert from "node:assert/strict";
import { budgetChanges, workspaceAction } from "./connections.ts";

test("personal reads send only the current member session to the fixed read route", async (t) => {
  const calls: string[] = [];
  let active = true;
  const read = (tool: string) =>
    workspaceAction(
      "https://app.example.test",
      "alice",
      async (id) => {
        assert.equal(id, "alice");
        if (!active) throw Error("revoked");
        return { company: "one", token: "sample" };
      },
      { tool, params: "{}" },
    );
  t.mock.method(globalThis, "fetch", async (req: Request) => {
    assert.equal(req.url, "https://app.example.test/api/connections/reads");
    assert.equal(req.headers.get("authorization"), "Bearer sample");
    assert.equal(req.headers.get("x-buildtrack-company"), "one");
    const body = await req.json();
    calls.push(body.method);
    if (!body.id && body.id !== 0) return new Response(null, { status: 202 });
    const result =
      body.method === "initialize"
        ? {
            protocolVersion: body.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "sample", version: "1" },
          }
        : body.method === "tools/list"
          ? {
              tools: [
                { name: "update_budget", inputSchema: { type: "object" } },
                { name: "sample_list", inputSchema: { type: "object" } },
              ],
            }
          : { content: [{ type: "text", text: "sample result" }] };
    return Response.json({ jsonrpc: "2.0", id: body.id, result });
  });
  assert.match(await read("sample_list"), /sample result/);
  await assert.rejects(read("sample_write"));
  assert.equal(calls.filter((n) => n === "tools/call").length, 1);
  active = false;
  await assert.rejects(read("sample_list"));
});

import { approvals, reviewExpired } from "./actions.ts";

test("unanswered page reviews expire without reporting a denial", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const reviews = approvals();
  const result = workspaceAction(
    "https://app.example.com",
    "alice",
    async () => ({ token: "test", company: "test" }),
    { source: "page", tool: "controls", params: "{}", conversation: "chat" },
    reviews.ask,
  );
  await Promise.resolve();
  t.mock.timers.tick(90000);
  assert.equal(JSON.parse(await result).expired, true);
  assert.deepEqual(reviews.list("alice"), []);
});

test("reviews are private, one-use and cancelled when stopped", async () => {
  const reviews = approvals();
  const ask = () =>
    reviews.ask("alice", "chat", "buildtrack", "update", { name: "Example" });
  const pending = ask();
  const [{ id }] = reviews.list("alice");
  assert.deepEqual(reviews.list("bob"), []);
  assert.equal(reviews.answer("bob", id, true), false);
  assert.equal(reviews.answer("alice", id, true), true);
  assert.equal(reviews.answer("alice", id, true), false);
  assert.equal(await pending, true);
  const second = ask();
  reviews.cancel("alice", "chat");
  assert.equal(await second, false);
});

test("writes require review and a fresh credential before dispatch", async (t) => {
  let active = true;
  let fail = false;
  const writes: unknown[] = [];
  const run = (
    approve: boolean | typeof reviewExpired,
    params = "{}",
    revoke = false,
    permission: "automatic" | "ask" = "ask",
  ) =>
    workspaceAction(
      "https://app.example.test",
      "alice",
      async () => {
        if (!active) throw Error("revoked");
        return { company: "one", token: "sample" };
      },
      { source: "buildtrack", tool: "update", conversation: "chat", params },
      async (user, chat, source, tool, args) => {
        assert.deepEqual(
          [user, chat, source, tool, args],
          ["alice", "chat", "buildtrack", "update", {}],
        );
        if (revoke) active = false;
        return approve;
      },
      false,
      permission,
    );
  t.mock.method(globalThis, "fetch", async (req: Request) => {
    assert.equal(req.url, "https://app.example.test/mcp");
    const { method, params, id } = await req.json();
    if (id === undefined) return new Response(null, { status: 202 });
    if (method === "tools/call") writes.push(params.arguments);
    const result =
      method === "initialize"
        ? {
            protocolVersion: params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "sample", version: "1" },
          }
        : method === "tools/list"
          ? {
              tools: [
                { name: "update_budget", inputSchema: { type: "object" } },
                { name: "create_budget", inputSchema: { type: "object" } },
                { name: "clone_budget", inputSchema: { type: "object" } },
                {
                  name: "update",
                  inputSchema: {
                    type: "object",
                    properties: { confirmed: { type: "boolean" } },
                  },
                },
              ],
            }
          : { content: [], isError: fail };
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  const draft = (permission: "automatic" | "read-only" | "ask") =>
    workspaceAction(
      "https://app.example.test",
      "alice",
      async () => ({ company: "one", token: "sample" }),
      {
        source: "buildtrack",
        tool: "update_budget",
        conversation: "chat",
        params: JSON.stringify({
          lines: [{ id: "line", quantity: 3, unitCost: 40 }],
        }),
      },
      async () => false,
      false,
      permission,
    );
  assert.match(await draft("read-only"), /readOnly/);
  assert.match(await draft("ask"), /declined/);
  assert.deepEqual(writes, []);
  assert.equal(JSON.parse(await draft("automatic")).reviewCard, "not_required");
  assert.deepEqual(writes.splice(0), [
    { lines: [{ id: "line", quantity: 3, unitCost: 40 }] },
  ]);
  const reason = { internalReason: "Owner reduced the scope after a site meeting." };
  for (const [tool, fields] of [
    ["create_budget", reason],
    ["clone_budget", reason],
    ["update_budget", reason],
    ["create_budget", { skipReason: true }],
    ["clone_budget", { skipReason: true }],
  ] as const) {
    const result = await workspaceAction(
      "https://app.example.test",
      "alice",
      async () => ({ company: "one", token: "sample" }),
      { source: "buildtrack", tool, conversation: "chat", params: JSON.stringify(fields) },
      async (_user, _chat, _source, _name, args) => {
        assert.deepEqual(args, fields);
        return false;
      },
      false,
      "automatic",
    );
    assert.equal(JSON.parse(result).reviewCard, "not_required");
    assert.deepEqual(writes.splice(0), [fields]);
  }
  await assert.rejects(run(true, '{"confirmed":true}'));
  assert.match(await run(false), /declined/);
  assert.match(await run(false, "{}", false, "automatic"), /declined/);
  assert.deepEqual(writes, []);
  assert.equal(JSON.parse(await run(reviewExpired)).expired, true);
  assert.deepEqual(writes, []);
  assert.equal(JSON.parse(await run(true)).reviewCard, "approved");
  assert.deepEqual(writes.splice(0), [{ confirmed: true }]);
  fail = true;
  assert.deepEqual(JSON.parse(await run(true, "{}", false, "automatic")), {
    reviewCard: "approved", error: true, content: [],
  });
  await assert.rejects(run(true, "{}", true));
  assert.deepEqual(writes, [{ confirmed: true }]);
});

test("remembered access respects chat, owner, company, permission and operation", async () => {
  const db = new DatabaseSync(":memory:");
  const reviews = approvals(db, "sample");
  const ask = (chat: string, tool = "gmail_read", automatic = true) =>
    reviews.ask(
      "member",
      chat,
      "provider",
      tool,
      {},
      automatic,
      "a".repeat(32),
    );
  const first = ask("one");
  const pending = reviews.list("member")[0];
  assert.equal(pending.rememberable, true);
  assert.equal(reviews.answer("other", pending.id, true, "chat"), false);
  assert.equal(reviews.answer("member", pending.id, true, "chat"), true);
  assert.equal(await first, true);
  assert.equal(await ask("one"), true);
  const second = ask("two");
  assert.equal(reviews.list("member").length, 1);
  reviews.answer("member", reviews.list("member")[0].id, true, "always");
  await second;
  assert.equal(
    await approvals(db, "sample").ask(
      "member",
      "three",
      "provider",
      "gmail_read",
      {},
      true,
      "a".repeat(32),
    ),
    true,
  );
  const replaced = reviews.ask(
    "member",
    "three",
    "provider",
    "gmail_read",
    {},
    true,
    "b".repeat(32),
  );
  assert.equal(reviews.list("member").length, 1);
  reviews.cancel("member");
  assert.equal(await replaced, false);
  assert.equal(approvals(db, "second").rules("member").length, 0);
  assert.equal(reviews.rules("other").length, 0);
  for (const request of [
    () => ask("one", "gmail_send"),
    () => ask("one", "gmail_read", false),
    () => reviews.ask("member", "one", "page", "click", {}, true),
  ]) {
    const result = request();
    const action = reviews.list("member")[0];
    assert.equal(action.rememberable, false);
    assert.equal(reviews.answer("member", action.id, true, "always"), false);
    reviews.cancel("member");
    assert.equal(await result, false);
  }
  reviews.forget("member");
  assert.equal(reviews.rules("member").length, 0);
  db.close();
});

test("budget comparisons require the same revision and line", () => {
  const current = {
    budget: { id: "sample", updated: "v1" },
    lines: [{ id: "one", name: "Finish", unitCost: 12 }],
  };
  const patch = {
    budgetId: "sample",
    expectedUpdated: "v1",
    lines: [{ id: "one", unitCost: 15 }],
  };
  assert.deepEqual(budgetChanges(patch, current), [
    { label: "Finish · unit cost", before: "12", after: "15" },
  ]);
  assert.equal(
    budgetChanges({ ...patch, expectedUpdated: "v0" }, current),
    undefined,
  );
  assert.equal(
    budgetChanges({ ...patch, lines: [{ id: "other" }] }, current),
    undefined,
  );
});

test("a saved label grant still requires the browser and revocation cancels pending sharing", async () => {
  const db = new DatabaseSync(":memory:");
  const reviews = approvals(db, "sample");
  const ask = () => reviews.ask("member", "chat", "page", "controls", {}, true);
  const first = ask();
  const [action] = reviews.list("member");
  assert.equal(reviews.answer("member", action.id, true, "always"), false);
  assert.ok(reviews.answer("member", action.id, { controls: [] }, "always"));
  await first;
  const next = ask();
  const [automatic] = reviews.list("member");
  assert.equal(automatic.preapproved, true);
  reviews.forget("member");
  assert.equal(await next, false);
  assert.equal(reviews.answer("member", automatic.id, { controls: [] }), false);
  db.close();
});

test("terminal checks membership again after one-time review, even in automatic mode", async () => {
  const db = new DatabaseSync(":memory:");
  const reviews = approvals(db, "acme");
  const command = "cat > report.py <<'PY'\nprint(42)\nPY\npython3 report.py";
  const ran: string[] = [];
  let active = true;
  const execute = (
    mode: "automatic" | "ask" | "read-only",
    enabled = true,
    script = command,
  ) =>
    workspaceAction(
      "https://app.example.test",
      "alice",
      async () => {
        if (!active) throw Error("revoked");
        return { company: "acme", token: "sample" };
      },
      {
        source: "terminal",
        tool: "run",
        conversation: "chat",
        params: JSON.stringify({ command: script }),
      },
      reviews.ask,
      false,
      mode,
      enabled
        ? async (text) => {
            ran.push(text);
            return "42";
          }
        : undefined,
    );

  assert.match(await execute("read-only"), /readOnly/);
  await assert.rejects(execute("automatic", false));
  await assert.rejects(execute("ask", true, "echo test\u202e"));
  assert.deepEqual(reviews.list("alice"), []);

  for (const reply of [false, { approved: true }, true]) {
    const result = execute("automatic");
    await Promise.resolve();
    const [card] = reviews.list("alice");
    assert.deepEqual(card.args, { command });
    assert.equal(card.rememberable, false);
    assert.equal(reviews.answer("bob", card.id, true), false);
    assert.equal(reviews.answer("alice", card.id, true, "always"), false);
    assert.equal(reviews.answer("alice", card.id, reply), true);
    assert.match(await result, reply === true ? /42/ : /declined/);
  }
  const revoked = execute("ask");
  await Promise.resolve();
  active = false;
  reviews.answer("alice", reviews.list("alice")[0].id, true);
  await assert.rejects(revoked, /revoked/);
  assert.deepEqual(ran, [command]);
  db.close();
});

test("personal sidebar tools always ask once and respect read-only mode", async () => {
  const reviews = approvals(new DatabaseSync(":memory:"), "sample");
  const run = (tool: string, params: string, permission: "automatic" | "read-only") =>
    workspaceAction(
      "https://app.example.com",
      "alice",
      async () => ({ token: "test", company: "sample" }),
      { source: "page", tool, params, conversation: "chat" },
      reviews.ask,
      false,
      permission,
    );
  const id = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const definition = { name: "Morning", pages: [{ id: "start", title: "Start", blocks: [] }] };
  for (const [tool, args] of Object.entries({
    sidebar_list: {},
    sidebar_read: { id },
    sidebar_create: { definition },
    sidebar_update: { id, revision, definition },
    sidebar_duplicate: { id, revision, name: "Copy" },
    sidebar_undo: { id, revision },
  })) {
    const read = tool === "sidebar_list" || tool === "sidebar_read";
    if (!read) {
      assert.equal(JSON.parse(await run(tool, JSON.stringify(args), "read-only")).readOnly, true);
      assert.deepEqual(reviews.list("alice"), []);
    }
    const pending = run(tool, JSON.stringify(args), read ? "read-only" : "automatic");
    await Promise.resolve();
    const [action] = reviews.list("alice");
    assert.equal(action.tool, tool);
    assert.deepEqual(action.args, args);
    assert.equal(action.automatic, false);
    assert.equal(action.rememberable, false);
    assert.equal(action.preapproved, false);
    const result = read ? { id, revision, definition } : { approved: true, verifyResult: true, id };
    assert.equal(reviews.answer("alice", action.id, result, "always"), false);
    assert.ok(reviews.answer("alice", action.id, result));
    assert.deepEqual(JSON.parse(await pending), result);
  }
  const preset = run("sidebar_create", JSON.stringify({ preset: "project-manager", name: "PM" }), "automatic");
  await Promise.resolve();
  const [review] = reviews.list("alice");
  const claim = reviews.claimSurface("alice", review.id);
  assert.ok(claim);
  const receipt = { approved: true, id, revision, saved: true, opened: true };
  assert.ok(reviews.answer("alice", review.id, receipt, undefined, claim));
  assert.deepEqual(JSON.parse(await preset), receipt);
  assert.deepEqual(reviews.list("alice"), []);
  await assert.rejects(run("sidebar_delete", "{}", "automatic"));
  await assert.rejects(run("sidebar_create", " ".repeat(8192) + "{}", "automatic"));
});

test("Workspace discovery and reads stay on the member read route in read-only mode", async (t) => {
  const tools = [
    "drive_search",
    "calendar_events",
    "contacts_search",
    "docs_read",
    "sheets_read",
    "slides_read",
  ];
  t.mock.method(globalThis, "fetch", async (req: Request) => {
    assert.equal(req.url, "https://app.example.test/api/connections/reads");
    assert.equal(req.headers.get("authorization"), "Bearer member-token");
    assert.equal(req.headers.get("x-buildtrack-company"), "company");
    assert.equal(req.headers.has("x-buildtrack-gmail-review"), false);
    const rpc = await req.json();
    if (rpc.method === "server/discover")
      return Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        error: { code: -32601, message: "unknown" },
      });
    if (rpc.id === undefined) return new Response(null, { status: 202 });
    const result =
      rpc.method === "initialize"
        ? {
            protocolVersion: rpc.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "sample", version: "1" },
          }
        : rpc.method === "tools/list"
          ? {
              tools: tools.map((name) => ({
                name,
                inputSchema: { type: "object" },
              })),
            }
          : { content: [{ type: "text", text: rpc.params.name }] };
    return Response.json({ jsonrpc: "2.0", id: rpc.id, result });
  });
  const run = (tool: string) =>
    workspaceAction(
      "https://app.example.test",
      "member",
      async () => ({ company: "company", token: "member-token" }),
      { source: "reads", tool, params: "{}" },
      undefined,
      true,
      "read-only",
    );
  assert.deepEqual(
    JSON.parse(await run("list")).map((t: { name: string }) => t.name),
    tools,
  );
  for (const name of tools) assert.match(await run(name), new RegExp(name));
  await assert.rejects(run("calendar_delete"));
});

test("Workspace cards survive a missed notification without extending other provider reviews", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const reviews = approvals();
  const edit = reviews.ask("alice", "doc", "provider", "drive_create", {});
  const mail = reviews.ask("alice", "mail", "provider", "gmail_search", {});
  const [card] = reviews.list("alice");
  assert.equal(card.expires, Date.now() + 15 * 60_000);
  t.mock.timers.tick(90_000);
  assert.equal(await mail, reviewExpired);
  t.mock.timers.tick(12 * 60_000);
  assert.equal(reviews.open("alice", card.id), Date.now() + 5 * 60_000);
  t.mock.timers.tick(5 * 60_000);
  assert.equal(await edit, reviewExpired);
  assert.equal(reviews.answer("alice", card.id, true), false);
});

test("delegated reviews wait for the member and extend only on first display", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const reviews = approvals();
  const ask = () => reviews.askDelegated("alice", "chat", "buildtrack", "update_task", {});
  const minute = 60_000;
  const pending = ask();
  const [{id}] = reviews.list("alice");
  t.mock.timers.tick(14 * minute);
  assert.equal(reviews.open("bob", id), undefined);
  assert.equal(reviews.open("alice", id), Date.now() + 5 * minute);
  t.mock.timers.tick(4 * minute);
  assert.equal(reviews.open("alice", id), Date.now() + minute);
  assert.equal(reviews.answer("alice", id, true), true);
  assert.equal(await pending, true);
  const unopened = ask();
  t.mock.timers.tick(15 * minute);
  assert.equal(await unopened, reviewExpired);
  const late = ask();
  const [card] = reviews.list("alice");
  t.mock.timers.tick(14 * minute);
  reviews.open("alice", card.id);
  t.mock.timers.tick(5 * minute);
  assert.equal(await late, reviewExpired);
  assert.equal(reviews.answer("alice",card.id,true),false);
});

test("Workspace edits bind previews in every mode and review sensitive destinations", async (t) => {
  const key = "k".repeat(40),
    binding = "a".repeat(32);
  const previous = process.env.BUILDTRACK_GMAIL_REVIEW_KEY;
  process.env.BUILDTRACK_GMAIL_REVIEW_KEY = key;
  t.after(() => {
    if (previous === undefined) delete process.env.BUILDTRACK_GMAIL_REVIEW_KEY;
    else process.env.BUILDTRACK_GMAIL_REVIEW_KEY = previous;
  });
  let edit = "docs_append";
  const prepare = "workspace_preview_edit";
  let args: Record<string, unknown> = { id: "sample", text: "Updated" };
  let preview: Record<string, unknown> = { account: "member@example.test", action: edit, title: "Sample doc", append: args.text };
  const calls: string[] = [];
  let otherAccount = false;
  t.mock.method(globalThis, "fetch", async (req: Request) => {
    const rpc = await req.json();
    if (rpc.method === "server/discover")
      return Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        error: { code: -32601, message: "unknown" },
      });
    if (rpc.id === undefined) return new Response(null, { status: 202 });
    const reply = (result: unknown) =>
      Response.json({ jsonrpc: "2.0", id: rpc.id, result });
    if (rpc.method === "initialize")
      return reply({
        protocolVersion: rpc.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "sample", version: "1" },
      });
    if (rpc.method === "tools/list")
      return reply({
        tools: [prepare, edit].map((name) => ({
          name,
          inputSchema: {
            type: "object",
            properties: {
              text: { type: "string" },
              reviewRevision: { type: "string" },
            },
            required: ["text", "reviewRevision"],
          },
          _meta: {
            "buildtrack/connection":
              otherAccount && name === prepare ? "b".repeat(32) : binding,
            "buildtrack/workspaceEdit": name === edit,
          },
        })),
      });
    assert.equal(req.url, "https://app.example.test/api/connections/mcp");
    assert.equal(req.headers.get("x-buildtrack-gmail-review"), key);
    assert.equal(req.headers.get("x-buildtrack-connection"), binding);
    const { name, arguments: data } = rpc.params;
    calls.push(name);
    assert.deepEqual(
      data,
      name === prepare
        ? { name: edit, args }
        : { ...args, reviewRevision: "b".repeat(64) },
    );
    return reply({
      content: [
        {
          type: "text",
          text: JSON.stringify(
            name === prepare
              ? { preview, revision: "b".repeat(64) }
              : { saved: true },
          ),
        },
      ],
    });
  });
  let decision: unknown = false;
  const run = (
    tool: string,
    params: object = args,
    source = "provider",
    mode: "automatic" | "read-only" | "ask" = "ask",
  ) =>
    workspaceAction(
      "https://app.example.test",
      "member",
      async () => ({ company: "company", token: "member-token" }),
      { source, tool, params: JSON.stringify(params), conversation: "chat" },
      async (_id, _chat, _source, name, shown, automatic) => {
        calls.push("review");
        assert.equal(name, edit);
        assert.deepEqual(shown, { ...preview, requested: args });
        assert.ok(!automatic);
        return decision;
      },
      true,
      mode,
    );
  assert.deepEqual(JSON.parse(await run("list")), [
    { name: edit, review: true, blocked: false },
  ]);
  assert.doesNotMatch(await run("describe", { name: edit }), /reviewRevision/);
  assert.match(await run(edit, args, "provider", "read-only"), /readOnly/);
  await assert.rejects(run(prepare));
  await assert.rejects(run(edit, { ...args, reviewRevision: "fake" }));
  await assert.rejects(run(edit, args, "reads"));
  otherAccount = true;
  await assert.rejects(run(edit));
  otherAccount = false;
  assert.deepEqual(calls, []);
  assert.equal(JSON.parse(await run("list", {}, "provider", "automatic"))[0].review, false);
  assert.equal(JSON.parse(await run(edit, args, "provider", "automatic")).reviewCard, "not_required");
  assert.deepEqual(calls.splice(0), [prepare, edit]);
  assert.match(await run(edit), /declined/);
  decision = reviewExpired;
  assert.match(await run(edit), /expired/);
  decision = true;
  assert.match(await run(edit), /saved/);
  assert.deepEqual(calls, [
    prepare,
    "review",
    prepare,
    "review",
    prepare,
    "review",
    edit,
  ]);
  decision = false;
  for (const [name, fields, privateFolder, automatic] of [
    ["drive_create", {kind:"document", name:"Sample"}, undefined, true],
    ["drive_create", {kind:"folder", name:"Sample", parentId:"a"}, true, true],
    ["drive_create", {kind:"folder", name:"Sample", parentId:"a"}, false, false],
    ["drive_create", {kind:"document", name:"Sample", parentId:"a"}, undefined, false],
    ["drive_move", {id:"a", parentId:"b"}, undefined, true],
    ["drive_rename", {id:"a", name:"Sample"}, undefined, true],
    ["docs_replace_text", {}, undefined, true],
    ["slides_add", {}, undefined, true],
    ["slides_replace_text", {}, undefined, true],
    ["sheets_write", {}, undefined, true],
    ["calendar_create_event", {}, undefined, true],
    ["calendar_update_event", {}, undefined, false],
    ["contacts_create", {}, undefined, false],
    ["contacts_update", {}, undefined, false],
  ] as const) {
    calls.length = 0;
    edit = name;
    args = fields;
    preview = {account:"member@example.test", action:edit, ...(privateFolder === undefined ? {} : {privateFolder})};
    const result = JSON.parse(await run(edit, args, "provider", "automatic"));
    assert.deepEqual(calls, [prepare, automatic ? edit : "review"], edit);
    assert.equal(automatic ? result.reviewCard : result.declined, automatic ? "not_required" : true);
  }
});

test("Gusto is isolated and requires a fresh account-bound approval even in Automatic", async (t) => {
  const key = "k".repeat(40);
  const previous = process.env.BUILDTRACK_GMAIL_REVIEW_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.BUILDTRACK_GMAIL_REVIEW_KEY;
    else process.env.BUILDTRACK_GMAIL_REVIEW_KEY = previous;
  });
  const binding = "a".repeat(32);
  let offered = binding;
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const cards = approvals(db, "company");
  let name = "gusto_get_pay_schedules";
  let request = {};
  let dispatched = 0;
  let reviews = 0;
  let decision: unknown = false;
  let active = true;
  let revokeOnApproval = false;
  t.mock.method(globalThis, "fetch", async (req: Request) => {
    const rpc = await req.json();
    if (new URL(req.url).pathname === "/api/connections/gusto") {
      assert.equal(req.headers.get("x-buildtrack-gmail-review"), key);
      assert.equal(req.headers.get("x-buildtrack-company"), "company");
      assert.equal(req.headers.get("authorization"), "Bearer sample");
    }
    if (rpc.method === "server/discover")
      return Response.json({ jsonrpc: "2.0", id: rpc.id, error: { code: -32601, message: "unknown" } });
    if (rpc.id === undefined) return new Response(null, { status: 202 });
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: rpc.id, result });
    if (rpc.method === "initialize")
      return reply({
        protocolVersion: rpc.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "sample", version: "1" },
      });
    if (rpc.method === "tools/list")
      return reply({
        tools: [name, "truss_sample"].map((tool) => ({
          name: tool,
          annotations: { readOnlyHint: true },
          inputSchema: { type: "object" },
          _meta: { "buildtrack/connection": offered },
        })),
      });
    assert.equal(rpc.method, "tools/call");
    assert.equal(req.url, "https://app.example.test/api/connections/gusto");
    assert.equal(req.headers.get("x-buildtrack-connection"), binding);
    assert.deepEqual(rpc.params, { name, arguments: request });
    dispatched++;
    return reply({ content: [{ type: "text", text: "sample result" }] });
  });
  const run = (tool = name, source = "gusto", mode: "ask" | "automatic" | "read-only" = "automatic") =>
    workspaceAction(
      "https://app.example.test",
      "alice",
      async () => {
        if (!active) throw Error("revoked");
        return { company: "company", token: "sample" };
      },
      { source, tool, params: JSON.stringify(request), conversation: "chat" },
      async (user, chat, source, tool, args, automatic, account) => {
        assert.deepEqual([user, chat, source, tool, args, automatic, account],
          ["alice", "chat", "gusto", name, request, false, binding]);
        reviews++;
        if (revokeOnApproval) active = false;
        const pending = cards.ask(user, chat, source, tool, args, automatic, account);
        const [card] = cards.list("alice");
        assert.deepEqual(card.args, request);
        assert.equal(card.rememberable, false);
        assert.equal(card.preapproved, false);
        assert.equal(cards.answer("bob", card.id, true), false);
        assert.equal(cards.answer("alice", card.id, true, "always"), false);
        assert.equal(cards.answer("alice", card.id, decision), true);
        assert.equal(cards.answer("alice", card.id, true), false);
        return pending;
      },
      true,
      mode,
    );
  delete process.env.BUILDTRACK_GMAIL_REVIEW_KEY;
  await assert.rejects(run("list"));
  process.env.BUILDTRACK_GMAIL_REVIEW_KEY = key;
  assert.deepEqual(JSON.parse(await run("list")), [{ name, review: true, blocked: false }]);
  for (const other of ["provider", "reads"]) {
    assert.doesNotMatch(await run("list", other), /gusto_/);
    await assert.rejects(run(name, other));
  }
  assert.match(await run(name, "gusto", "read-only"), /readOnly/);
  offered = "";
  await assert.rejects(run());
  offered = binding;
  assert.equal(reviews, 0);
  assert.match(await run(), /declined/);
  decision = reviewExpired;
  assert.match(await run(), /expired/);
  assert.equal(dispatched, 0);
  decision = true;
  assert.equal(JSON.parse(await run()).reviewCard, "approved");
  assert.match(await run(name, "gusto", "ask"), /sample result/);
  name = "gusto_update_payroll";
  request = { payroll_uuid: "sample", confirmed: true };
  await assert.rejects(run(), /Unavailable/);
  request = { payroll_uuid: "sample" };
  assert.match(await run(), /sample result/);
  assert.equal(reviews, 5);
  assert.deepEqual(cards.rules("alice"), []);
  revokeOnApproval = true;
  await assert.rejects(run(), /revoked/);
  assert.equal(dispatched, 3);
});

test("only the browser claiming an active surface creation can finish its receipt", async () => {
  const reviews = approvals();
  const pending = reviews.ask("alice", "chat", "page", "sidebar_create", {});
  const [{ id }] = reviews.list("alice");
  assert.equal(reviews.claimSurface("bob", id), undefined);
  const claim = reviews.claimSurface("alice", id);
  assert.ok(claim);
  assert.equal(reviews.claimSurface("alice", id), undefined);
  assert.equal(reviews.answer("alice", id, false), false);
  assert.equal(reviews.answer("alice", id, true, undefined, "wrong"), false);
  const receipt = { saved: true, opened: true };
  assert.ok(reviews.answer("alice", id, receipt, undefined, claim));
  assert.deepEqual(await pending, receipt);
  assert.equal(reviews.claimSurface("alice", id), undefined);
  const read = reviews.ask("alice", "chat", "page", "sidebar_list", {});
  const [other] = reviews.list("alice");
  assert.equal(reviews.claimSurface("alice", other.id), undefined);
  reviews.cancel("alice");
  await read;
});

test("lost surface receipt leaves the save unconfirmed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const reviews = approvals();
  const result = reviews.ask("alice", "chat", "page", "sidebar_create", {});
  const [action] = reviews.list("alice");
  assert.ok(reviews.claimSurface("alice", action.id));
  t.mock.timers.tick(90_000);
  assert.deepEqual(await result, { unconfirmed: true, next: "The browser did not confirm the save. Check the switcher before retrying." });
});
