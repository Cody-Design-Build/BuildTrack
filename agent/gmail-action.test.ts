import test from "node:test";
import assert from "node:assert/strict";
import { jobMail } from "./job-mail.ts";
import { emailProposal } from "./gmail-action.ts";
import { reviewExpired } from "./actions.ts";

const attachment = {
  jobId: "job",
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
          : { messageId: "456", threadId: "ok" };
      },
      () => {
        calls.push("index");
        throw Error("disk full");
      },
    );
    assert.equal(result.sent, answer === true);
    assert.deepEqual(calls, [
      "review gmail_create_draft",
      "gmail_create_draft",
      "review gmail_send_draft",
      ...(answer === true ? ["gmail_send_draft", "index"] : []),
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

test("Automatic saves drafts directly but reviews delivery and mailbox changes", async (t) => {
  const links = jobMail(":memory:");
  t.after(() => links.close());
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
  let expanded = false;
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
    const reads = req.url === app + "/api/connections/reads";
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
          ? [
              "gmail_create_draft",
              "gmail_send_draft",
              ...(expanded
                ? [
                    "gmail_prepare_reply",
                    "gmail_preview_modify",
                    "gmail_modify_message",
                  ]
                : []),
            ]
          : reads
            ? ["gmail_search", "gmail_read_thread"]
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
      if (name === "gmail_preview_modify")
        return response({
          ...data,
          account: "me@example.test",
          subject: "Sample",
          from: "other@example.test",
        });
      if (name === "gmail_modify_message")
        return response({ ...data, verified: true });
      return response(
        name === "gmail_create_draft"
          ? { ...data, from: "me@example.test", draftId: "abc", digest: "123" }
          : { messageId: "sent", threadId: "verified" },
      );
    }
    if (reads) {
      assert.equal(req.headers.get("x-buildtrack-connection"), binding);
      assert.equal(name, "gmail_search");
      assert.equal(data.query, '{"Oak House" "123 Oak St"}');
      return response({
        messages: [
          { threadId: "verified" },
          { threadId: "possible" },
          { threadId: "possible" },
        ],
      });
    }
    if (name === "get_record" && data.collection === "jobs")
      return response({ id: "job", name: "Oak House", address: "123 Oak St" });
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
    mode: "automatic" | "read-only" | "ask" = "automatic",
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
      undefined,
      links,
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
  const scope = { company: "company", member: "member", connection: binding };
  assert.deepEqual(links.list(scope, "job"), []);
  const delivered = JSON.parse(await call("gmail_email_proposal", args));
  assert.equal(delivered.sent, true);
  assert.equal(delivered.threadLinked, true);
  const lookup = JSON.parse(
    await workspaceAction(
      app,
      "member",
      async () => ({ company: "company", token: "test" }),
      {
        source: "reads",
        tool: "job_mail",
        params: JSON.stringify({ jobId: "job", budgetId: "example" }),
      },
      undefined,
      true,
      "read-only",
      undefined,
      links,
    ),
  );
  assert.deepEqual(lookup.linked, [
    { budgetId: "example", threadId: "verified" },
  ]);
  assert.deepEqual(lookup.unverifiedThreadIds, ["possible"]);
  assert.deepEqual(links.list(scope, "job"), lookup.linked);
  assert.deepEqual(events, [
    "gmail_create_draft",
    "gmail_create_draft",
    "review gmail_send_draft",
    "gmail_send_draft",
  ]);
  events.length = 0;
  await call("gmail_email_proposal", { ...args, send: false }, "ask");
  assert.deepEqual(events, ["review gmail_create_draft", "gmail_create_draft"]);
  expanded = true;
  events.length = 0;
  assert.deepEqual(
    JSON.parse(await call("list", {})).map((t: { name: string }) => t.name),
    [
      "gmail_email_proposal",
      "gmail_compose",
      "gmail_reply",
      "gmail_modify_message",
    ],
  );
  await assert.rejects(call("gmail_prepare_reply", {}));
  assert.match(
    await call(
      "gmail_modify_message",
      { id: "id", action: "archive" },
      "read-only",
    ),
    /readOnly/,
  );
  assert.equal(
    JSON.parse(
      await call("gmail_modify_message", { id: "id", action: "archive" }),
    ).verified,
    true,
  );
  assert.equal(
    JSON.parse(
      await call("gmail_compose", {
        to: ["one@example.test"],
        bcc: ["two@example.test"],
        subject: "Test",
        body: "Sample",
        send: true,
      }),
    ).sent,
    true,
  );
  assert.deepEqual(events, [
    "gmail_preview_modify",
    "review gmail_modify_message",
    "gmail_modify_message",
    "gmail_create_draft",
    "review gmail_send_draft",
    "gmail_send_draft",
  ]);
});

import { mailboxAction } from "./gmail-action.ts";
test("reply-all uses only connector recipients and never sends on preview mismatch", async () => {
  const calls: string[] = [];
  const result = await mailboxAction(
    "gmail_reply",
    { messageId: "abc", replyAll: true, body: "Thanks", send: true },
    async (name, data) => {
      calls.push(name);
      assert.deepEqual(data.to, ["sender@example.test"]);
      return true;
    },
    async (name, data) => {
      calls.push(name);
      if (name === "gmail_prepare_reply")
        return {
          from: "me@example.test",
          to: ["sender@example.test"],
          cc: [],
          subject: "Re: Project",
          replyTo: "abc",
          replyAll: true,
          threadId: "def",
        };
      return {
        ...data,
        cc: ["other@example.test"],
        draftId: "a",
        digest: "b",
        from: "me@example.test",
      };
    },
  );
  assert.ok("error" in result);
  assert.deepEqual(calls, [
    "gmail_prepare_reply",
    "gmail_create_draft",
    "gmail_create_draft",
  ]);
});
test("declining a mailbox change leaves the message untouched", async () => {
  const data = { action: "trash", id: "abc" };
  const result = await mailboxAction(
    "gmail_modify_message",
    data,
    async (_, preview) => {
      assert.equal(preview.subject, "Example");
      return false;
    },
    async (name) => {
      assert.equal(name, "gmail_preview_modify");
      return {
        ...data,
        account: "me@example.test",
        subject: "Example",
        from: "sender@example.test",
      };
    },
  );
  assert.equal("declined" in result && result.declined, true);
});
