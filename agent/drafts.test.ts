import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDrafts } from "./drafts.ts";
import { loadCatalog } from "./catalog.ts";

test("draft revisions survive restart, remain private and never become procedures", (t) => {
  const root = mkdtempSync(join(tmpdir(), "cdb-drafts-"));
  let store = openDrafts(root, "one");
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const input = {
    id: "change-orders",
    revision: 0,
    markdown: "# Scope\nReview changes.",
  };
  assert.equal(store.save("a", input), "saved");
  assert.equal(store.save("a", input), "conflict");
  assert.equal(
    store.save("a", { ...input, revision: 1, markdown: "Second" }),
    "saved",
  );
  store.close();
  store = openDrafts(root, "one");
  assert.equal(store.list("a")[0].revision, 2);
  assert.equal(store.read("a", input.id, 1)?.markdown, input.markdown);
  assert.equal(store.read("a", input.id, 2)?.markdown, "Second");
  const prior = store.read("a", input.id, 1)!;
  assert.equal(
    store.save("a", { id: input.id, revision: 2, markdown: prior.markdown }),
    "saved",
  );
  assert.equal(store.read("a", input.id, 3)?.markdown, input.markdown);
  assert.equal(store.read("a", input.id, 2)?.markdown, "Second");
  assert.equal(store.read("b", input.id, 1), undefined);
  assert.deepEqual(store.list("b"), []);
  assert.equal(store.save("b", input), "saved");
  assert.equal(loadCatalog(root).instructions.size, 0);
  store.close();
  store = openDrafts(root, "other");
  assert.deepEqual(store.list("a"), []);
  for (const change of [
    { id: "../outside" },
    { id: "x/y" },
    { revision: -1 },
    { revision: 0.2 },
    { markdown: " " },
    { markdown: "x\0" },
    { markdown: "é".repeat(33000) },
    { publish: true },
    { owner: "a" },
  ])
    assert.equal(store.save("a", { ...input, ...change }), "invalid");
});
