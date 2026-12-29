import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { personalWorkflows } from "./personal.ts";

test("personal workflow revisions survive restart and keep run history private", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "personal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "sidebar.sqlite");
  let db = new DatabaseSync(path);
  const other = new DatabaseSync(":memory:");
  t.after(() => {
    db.close();
    other.close();
  });
  const a = personalWorkflows(db),
    b = personalWorkflows(other);
  const input = {
    title: "Weekly Bid Follow-Up",
    prompt: "Group by trade after five business days.",
    inputs: ["Job"],
    review: "Review recipients",
    completion: "Stop at unsent drafts",
    favorite: true,
  };
  const first = a.save(input);
  assert.throws(() => a.save({ ...input, inputs: ["Job", "Job"] }));
  assert.throws(() => b.save(first));
  a.record("abc", first, "request1");
  const next = a.save({ ...first, title: "Weekly bids" });
  assert.equal(next.revision, 2);
  assert.throws(() => a.save(first));
  assert.throws(() => a.remove(first));
  assert.equal(b.list().length, 0);
  db.close();
  db = new DatabaseSync(path);
  const restored = personalWorkflows(db);
  assert.deepEqual(restored.list(), [next]);
  assert.equal(restored.run("abc")?.revision, 1);
  assert.equal(restored.submitted("request1"), "abc");
  restored.remove(next);
  assert.equal(restored.list().length, 0);
  assert.equal(restored.run("abc")?.title, input.title);
});
