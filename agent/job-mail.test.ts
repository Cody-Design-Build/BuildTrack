import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { jobMail, jobQuery } from "./job-mail.ts";

test("proposal threads survive restart, deduplicate and stay scoped to one connection", () => {
  const dir = mkdtempSync(join(tmpdir(), "job-mail-"));
  try {
    const path = join(dir, "links.sqlite");
    const scope = { company: "co", member: "m", connection: "a".repeat(32) };
    const first = jobMail(path);
    first.save(scope, "job", "p", "thread");
    first.close();
    const again = jobMail(path);
    again.save(scope, "job", "p", "thread");
    assert.deepEqual(again.list(scope, "job"), [
      { budgetId: "p", threadId: "thread" },
    ]);
    assert.deepEqual(again.list(scope, "job", "other"), []);
    assert.deepEqual(again.list(scope, "other"), []);
    for (const patch of [
      { member: "other" },
      { company: "other" },
      { connection: "b".repeat(32) },
    ])
      assert.deepEqual(again.list({ ...scope, ...patch }, "job"), []);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("job search quotes record values and drops generic terms", () => {
  assert.equal(
    jobQuery("Oak Remodel", "123 Oak St, Austin", "P-123"),
    '{"Oak Remodel" "123 Oak St" "P-123"}',
  );
  assert.equal(
    jobQuery('x" } in:anywhere { "', "", "1").includes("in:"),
    false,
  );
  assert.equal(jobQuery("AB", "", ""), "");
});

import { findJobMail } from "./job-mail.ts";
test("verify job and document before search and keep confirmed links on search failure", async () => {
  const links = jobMail(":memory:");
  const scope = { company: "co", member: "a", connection: "a".repeat(32) };
  links.save(scope, "j", "p", "sent");
  let searches = 0;
  const lookup = (id: string, jobId: string) =>
    findJobMail(
      links,
      scope,
      { jobId: "j", budgetId: "p" },
      async (collection) =>
        collection === "jobs" ? { id, name: "Oak House" } : { id: "p", jobId },
      async () => {
        searches++;
        throw Error("offline");
      },
    );
  await assert.rejects(lookup("other", "j"));
  await assert.rejects(lookup("j", "other"));
  assert.equal(searches, 0);
  const result = await lookup("j", "j");
  assert.deepEqual(result.linked, [{ budgetId: "p", threadId: "sent" }]);
  assert.match(result.search ?? "", /Unavailable/);
  links.close();
});
