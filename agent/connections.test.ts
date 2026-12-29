import { test } from "node:test";
import assert from "node:assert/strict";
import { connectionRead } from "./connections.ts";

test("personal reads send only the current member session to the fixed read route", async (t) => {
  const calls: string[] = [];
  let active = true;
  const read = (tool: string) =>
    connectionRead(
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
              tools: [{ name: "sample_list", inputSchema: { type: "object" } }],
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
