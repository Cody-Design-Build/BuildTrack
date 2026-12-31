import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvals } from "./actions.ts";
import { personalMemory } from "./memory.ts";

test("only enabled guidance follows a member across sessions and restarts", (t) => {
  const root = mkdtempSync(join(tmpdir(), "memory-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const initial = personalMemory(root, "one");
  const value = {
    revision: 0,
    enabled: true,
    instructions: "Prefer concise answers",
    memories: ["Group reports by trade"],
  };
  assert.equal(initial.read("a").enabled, false);
  assert.equal(initial.save("a", value), 200);
  assert.equal(initial.save("a", value), 409);
  assert.equal(initial.guidance("b"), "");
  initial.close();
  const db = personalMemory(root, "one");
  const other = personalMemory(root, "two");
  t.after(() => {
    db.close();
    other.close();
  });
  assert.equal(other.guidance("a"), "");
  assert.match(db.guidance("a"), /Prefer concise answers/);
  assert.match(db.guidance("a"), /Group reports by trade/);
  for (const memories of [
    ["a", " a "],
    [""],
    ["a\nb"],
    ["a".repeat(301)],
    Array.from({ length: 33 }, (_, i) => String(i)),
    [5],
  ]) {
    assert.equal(db.save("a", { ...value, revision: 1, memories }), 400);
  }
  assert.equal(db.save("a", { ...value, revision: 1, enabled: false }), 200);
  assert.equal(db.guidance("a"), "");
  assert.deepEqual(db.read("a"), { ...value, revision: 2, enabled: false });
});
test("chat requires a fresh, scoped approval for each exact change and refuses stale edits", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "memory-"));
  const db = personalMemory(root, "one");
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const review = approvals();
  let active = true;
  const request = (
    tool: string,
    text?: string,
    readonly = false,
    delegated = false,
  ) =>
    db.action(
      "a",
      { tool, params: JSON.stringify({ text }), conversation: "chat" },
      readonly ? "read-only" : "automatic",
      delegated,
      review.ask,
      async () => {
        if (!active) throw Error("Inactive");
      },
    );
  assert.match(await request("list"), /disabled/);
  db.save("a", { ...db.read("a"), enabled: true });
  await assert.rejects(request("list", undefined, false, true));
  assert.match(await request("remember", "Sample", true), /readOnly/);
  assert.equal(review.list("a").length, 0);
  async function approve(tool: string, reply: boolean, during?: () => void) {
    const response = request(tool, "Sample");
    await Promise.resolve();
    const [card] = review.list("a");
    assert.equal(card.source, "memory");
    assert.equal(card.tool, tool);
    assert.deepEqual(card.args, { text: "Sample" });
    assert.equal(card.rememberable, false);
    assert.equal(review.answer("b", card.id, true), false);
    assert.equal(review.answer("a", card.id, true, "always"), false);
    during?.();
    assert.equal(review.answer("a", card.id, reply), true);
    return response;
  }
  assert.match(await approve("remember", false), /declined/);
  assert.match(
    await approve("remember", true, () =>
      db.save("a", { ...db.read("a"), instructions: "Short answers" }),
    ),
    /conflict/,
  );
  assert.deepEqual(db.read("a").memories, []);
  assert.match(await approve("remember", true), /saved/);
  assert.match(await request("list", undefined, true), /Sample/);
  assert.match(await request("forget", "Sam"), /notFound/);
  await assert.rejects(
    approve("forget", true, () => {
      active = false;
    }),
    /Inactive/,
  );
  assert.deepEqual(db.read("a").memories, ["Sample"]);
  active = true;
  assert.match(await approve("forget", true), /forgotten/);
  assert.deepEqual(db.read("a").memories, []);
});
