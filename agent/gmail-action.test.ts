import test from "node:test";
import assert from "node:assert/strict";
import { emailProposal } from "./gmail-action.ts";
import { reviewExpired } from "./actions.ts";

const attachment = {
  url: "https://example.test/file",
  filename: "Proposal.pdf",
  pdf: "private",
  to: ["owner@example.test"],
};
const args = {
  subject: "Proposal",
  body: "Please review.",
  budgetId: "example",
  send: true,
};
for (const answer of [false, reviewExpired, true]) {
  test("send requires its own review: " + String(answer), async () => {
    const calls: string[] = [];
    const result = await emailProposal(
      args,
      async () => attachment,
      async (tool, preview) => {
        assert.ok(!JSON.stringify(preview).includes("private"));
        calls.push("review " + tool);
        return calls.length === 1 || answer;
      },
      async (tool, data) => {
        calls.push(tool);
        return tool === "gmail_create_draft"
          ? {
              ...data,
              from: "member@example.test",
              draftId: "123",
              digest: "abc",
            }
          : { messageId: "456" };
      },
    );
    assert.equal(result.sent, answer === true);
    assert.deepEqual(calls, [
      "review gmail_create_draft",
      "gmail_create_draft",
      "review gmail_send_draft",
      ...(answer === true ? ["gmail_send_draft"] : []),
    ]);
  });
}
test("reject model supplied recipients or bytes", async () => {
  for (const extra of [{ to: ["other@example.test"] }, { pdf: "other" }])
    await assert.rejects(
      emailProposal(
        { ...args, ...extra },
        async () => attachment,
        async () => true,
        async () => assert.fail(),
      ),
    );
});

import { workspaceAction } from "./connections.ts";
import { createHash } from "node:crypto";

test("Automatic mode exposes only the reviewed action and binds both writes to one mailbox", async (t) => {
  const key = "k".repeat(40),
    binding = "a".repeat(32);
  process.env.BUILDTRACK_GMAIL_REVIEW_KEY = key;
  const bytes = Buffer.from("%PDF-1.7");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const app = "https://sample.example.test";
  process.env.BUILDTRACK_SUPABASE_URL = app;
  const url =
    app + "/storage/v1/object/sign/files/company/pdf-" + sha256 + "?token=test";
  const events: string[] = [];
  t.mock.method(globalThis, "fetch", async (req: Request | URL) => {
    if (req instanceof URL) {
      assert.equal(req.href, url);
      return new Response(bytes);
    }
    const rpc = await req.json();
    if (rpc.method === "server/discover")
      return Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        error: { code: -32601, message: "unknown" },
      });
    if (rpc.id === undefined) return new Response(null, { status: 202 });
    const provider = req.url === app + "/api/connections/mcp";
    if (!provider)
      assert.equal(req.headers.has("x-buildtrack-gmail-review"), false);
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
        tools: (provider
          ? ["gmail_create_draft", "gmail_send_draft"]
          : ["get_record", "list_records", "download_pdf"]
        ).map((name) => ({
          name,
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: !provider },
          _meta: { "buildtrack/connection": binding },
        })),
      });
    const { name, arguments: data } = rpc.params;
    const response = (value: unknown) =>
      reply({ content: [{ type: "text", text: JSON.stringify(value) }] });
    if (provider) {
      assert.equal(req.headers.get("x-buildtrack-gmail-review"), key);
      assert.equal(req.headers.get("x-buildtrack-connection"), binding);
      events.push(name);
      return response(
        name === "gmail_create_draft"
          ? { ...data, from: "me@example.test", draftId: "abc", digest: "123" }
          : { messageId: "sent" },
      );
    }
    if (name === "get_record")
      return response({
        id: "example",
        jobId: "job",
        kind: "Proposal",
        number: "1",
      });
    if (name === "download_pdf")
      return response({ url, sha256, bytes: bytes.length });
    const records =
      data.collection === "jobLinks"
        ? [{ partyId: "owner" }]
        : data.collection === "people"
          ? [{ id: "owner", email: "owner@example.test" }]
          : [];
    return response({ records, total: records.length });
  });
  const call = (
    tool: string,
    params: object,
    mode: "automatic" | "read-only" = "automatic",
  ) =>
    workspaceAction(
      app,
      "member",
      async () => ({ token: "test", company: "company" }),
      {
        source: "provider",
        tool,
        params: JSON.stringify(params),
        conversation: "chat",
      },
      async (_id, _chat, _source, name) => {
        events.push("review " + name);
        return true;
      },
      true,
      mode,
    );
  await assert.rejects(call("gmail_send_draft", {}));
  assert.match(
    await call("gmail_email_proposal", args, "read-only"),
    /readOnly/,
  );
  assert.deepEqual(
    JSON.parse(await call("list", {})).map((t: { name: string }) => t.name),
    ["gmail_email_proposal"],
  );
  assert.equal(
    JSON.parse(await call("gmail_email_proposal", { ...args, send: false }))
      .sent,
    false,
  );
  assert.equal(JSON.parse(await call("gmail_email_proposal", args)).sent, true);
  assert.deepEqual(events, [
    "review gmail_create_draft",
    "gmail_create_draft",
    "review gmail_create_draft",
    "gmail_create_draft",
    "review gmail_send_draft",
    "gmail_send_draft",
  ]);
});
