import { test } from "node:test";
import assert from "node:assert/strict";
import { workspaceAction } from "./connections.ts";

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

import { approvals } from "./actions.ts";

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
  const writes: unknown[] = [];
  const run = (
    approve: boolean,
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
                {
                  name: "update",
                  inputSchema: {
                    type: "object",
                    properties: { confirmed: { type: "boolean" } },
                  },
                },
              ],
            }
          : { content: [] };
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
  await draft("automatic");
  assert.deepEqual(writes.splice(0), [
    { lines: [{ id: "line", quantity: 3, unitCost: 40 }] },
  ]);
  await assert.rejects(run(true, '{"confirmed":true}'));
  assert.match(await run(false), /declined/);
  assert.match(await run(false, "{}", false, "automatic"), /declined/);
  assert.deepEqual(writes, []);
  await run(true);
  await assert.rejects(run(true, "{}", true));
  assert.deepEqual(writes, [{ confirmed: true }]);
});
