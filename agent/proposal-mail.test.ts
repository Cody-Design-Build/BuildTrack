import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { proposalMail } from "./proposal-mail.ts";

const bytes = Buffer.from("%PDF-1.7\nexample");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const storage = "https://storage.example.test";
const url =
  storage +
  "/storage/v1/object/sign/files/company/pdf-" +
  sha256 +
  "?token=example";

test("prepare only customer contacts and the exact authorized proposal packet", async (t) => {
  process.env.BUILDTRACK_SUPABASE_URL = storage;
  const budget = {
    id: "b",
    jobId: "j",
    kind: "Proposal",
    number: "P-1",
    partyId: "p",
  };
  const packet = { sha256, bytes: bytes.length, url, warnings: [] as string[] };
  const links = ["p", "a", "q"].map((partyId) => ({
    partyId,
    jobId: "j",
    role: "Customer",
  }));
  const people = [
    { id: "p", email: "one@example.test" },
    { id: "q", email: "two@example.test" },
  ];
  const accounts = [{ id: "a", email: "ONE@example.test" }];
  const read = async ({ tool, params }: { tool: string; params: string }) => {
    const { collection, where, id, document, kind } = JSON.parse(params);
    function result(data: unknown) {
      return JSON.stringify({
        error: false,
        content: [{ type: "text", text: JSON.stringify(data) }],
      });
    }
    if (tool === "get_record") {
      assert.deepEqual([collection, id], ["budgets", "b"]);
      return result(budget);
    }
    if (tool === "download_pdf") {
      assert.deepEqual([document, kind], ["b", "proposal"]);
      return result(packet);
    }
    assert.equal(tool, "list_records");
    if (collection === "jobLinks")
      assert.deepEqual(where, { jobId: "j", role: "Customer" });
    const records =
      collection === "jobLinks"
        ? links
        : (collection === "people" ? people : accounts).filter(
            (x) => x.id === where.id,
          );
    return result({ records, total: records.length });
  };
  t.mock.method(globalThis, "fetch", async (target: URL, init: RequestInit) => {
    assert.equal(String(target), url);
    assert.equal(init.redirect, "error");
    assert.equal(init.headers, undefined);
    return new Response(bytes);
  });
  const go = () =>
    proposalMail(
      "https://app.example.test",
      async () => ({ token: "sample", company: "company" }),
      "b",
      read,
    );
  assert.deepEqual(await go(), {
    jobId: "j",
    to: ["one@example.test", "two@example.test"],
    filename: "Proposal P-1.pdf",
    url,
    sha256,
    pdf: bytes.toString("base64"),
  });
  packet.warnings = ["Missing attachment"];
  await assert.rejects(go, /incomplete/);
  packet.warnings = [];
  packet.url = "https://other.example.test/file";
  await assert.rejects(go, /PDF/);
  packet.url = url;
  bytes[10]++;
  await assert.rejects(go, /PDF/);
  budget.partyId = "other";
  await assert.rejects(go, /customer/i);
  budget.partyId = "p";
  people[1].email = "";
  await assert.rejects(go, /email/i);
  budget.kind = "Change Order";
  await assert.rejects(go, /proposal/i);
});
