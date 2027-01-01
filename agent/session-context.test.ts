import test from "node:test";
import assert from "node:assert/strict";
import { viewHint, activeView, sessionTitle, resolveSession } from "./session-context.ts";
import type { Choice } from "./buildtrack.ts";
test("personal view hints keep only the view ID and valid page slug", () => {
  const id = crypto.randomUUID();
  assert.deepEqual(activeView({ id, pages: ["private"], rows: ["private"] }), { id });
  assert.deepEqual(activeView({ id, page: "past-due", name: "private" }), { id, page: "past-due" });
  for (const input of [null, {}, { id: "bad" }, { id, page: "/jobs?secret" }, { id, page: [] }])
    assert.equal(activeView(input), undefined);
});

const records: Choice[] = [
  { id: "a", kind: "job", name: "77 Exampleton - Addition & Remodel" },
  { id: "b", kind: "job", name: "177 Exampleton" },
  {
    id: "one",
    kind: "change",
    name: "12-1 Kitchen",
    related: ["a"],
    number: "12-1",
  },
  {
    id: "two",
    kind: "change",
    name: "12-2 Doors",
    related: ["a"],
    number: "12-2",
  },
  {
    id: "other",
    kind: "change",
    name: "12-2 Tile",
    related: ["b"],
    number: "12-2",
  },
];
test("link a unique job, then clarify an order within it", () => {
  const first = resolveSession(
    records,
    [],
    "Hey we're going to be working on this job 77 Exampleton, in regards to this change order.",
  );
  assert.deepEqual(first.ids, ["a"]);
  assert.deepEqual(first.ask, ["12-1 Kitchen", "12-2 Doors"]);
  assert.deepEqual(resolveSession(records, first.ids, "12-2").ids, [
    "a",
    "two",
  ]);
  assert.deepEqual(
    resolveSession(records, ["a"], "who are the homeowners?").ids,
    ["a"],
  );
  assert.deepEqual(
    resolveSession(records, [], "job 77 Exampleton change order 12-1").ids,
    ["a", "one"],
  );
});
test("no guessing across jobs, ambiguous addresses, or stale links", () => {
  const ambiguous = [
    ...records,
    { id: "c", kind: "job" as const, name: "77 Exampleton - Deck" },
  ];
  assert.equal(resolveSession(ambiguous, [], "job 77 Exampleton").ask.length, 2);
  assert.deepEqual(resolveSession(ambiguous, [], "job 77 Exampleton").ids, []);
  assert.deepEqual(resolveSession(records, [], "change order 12-2").ids, []);
  assert.deepEqual(resolveSession(records, ["a"], "change order 12-9").ids, [
    "a",
  ]);
  assert.deepEqual(
    resolveSession(records, ["missing"], "who owns it?").ids,
    [],
  );
});
test("an ordinal answer follows the original choices even when the list changes", () => {
  const first = resolveSession(records, ["a"], "this change order");
  assert.deepEqual(
    resolveSession(
      [...records].reverse(),
      ["a"],
      "the second one",
      first.pending,
    ).ids,
    ["a", "two"],
  );
  assert.deepEqual(
    resolveSession(
      records.filter((r) => r.id !== "two"),
      ["a"],
      "the second one",
      first.pending,
    ).ids,
    ["a"],
  );
  assert.deepEqual(
    resolveSession(records, [], "do not link 77 Exampleton").ids,
    [],
  );
});

test("street numbers are not change order references", () => {
  const choices = [
    ...records,
    {
      id: "x",
      kind: "change" as const,
      name: "77 Lighting",
      number: "77",
      related: ["a"],
    },
  ];
  assert.deepEqual(
    resolveSession(choices, [], "77 Exampleton regarding this change order").ids,
    ["a"],
  );
  assert.deepEqual(
    resolveSession(choices, [], "77 Exampleton regarding CO #77").ids,
    ["a", "x"],
  );
});

test("a short job reference searches visible names and addresses before reusing a link", () => {
  const jobs: Choice[] = [
    ...records,
    { id: "c", kind: "job", name: "West remodel", address: "123 Cedar Street" },
  ];
  for (const text of [
    "lets work on cedar job",
    "project Cedar",
    "link job Cedar",
    "let's work on the Cedar",
  ]) {
    const found = resolveSession(jobs, ["a"], text);
    assert.deepEqual(found.ids, ["a", "c"]);
    assert.equal(found.focus, "c");
  }
  assert.deepEqual(
    resolveSession(jobs, [], "don't link the Cedar job").ids,
    [],
  );
  assert.deepEqual(resolveSession(jobs, [], "who owns this job?").ids, []);
  const options = resolveSession(jobs, [], "lets work on exampleton job");
  assert.deepEqual(options.ids, []);
  assert.deepEqual(options.pending, ["a", "b"]);
  assert.deepEqual(resolveSession(jobs, [], "second", options.pending).ids, [
    "b",
  ]);
});

test("short session names preserve the topic and document number", () => {
  assert.equal(sessionTitle("Can you please edit this document?", "Surface · Cedar proposal #14"), "Edit Cedar proposal #14");
  assert.equal(sessionTitle("Please review invoice #42. Check the dates."), "Review invoice #42");
  assert.equal(sessionTitle("Could you help me compare costs for the garage addition and tell me more"), "Compare costs for the garage addition");
  assert.equal(sessionTitle("Check this", "/jobs/123"), "Check this");
  assert.equal(sessionTitle("x".repeat(100)).length, 48);
});

test("view hints exclude records, editor text, delegated context and oversized searches", () => {
  const linked = { ask: [], jobs: [], page: { label: "Agent workspace", rows: ["private"],
    scope: JSON.stringify({view: {source:"tasks", due:"today", search:"permit", text:"private", rows:["private"]}}) } };
  assert.deepEqual(viewHint(linked)?.fields, {source:"tasks", due:"today", search:"permit"});
  assert.equal(viewHint({...linked, delegated:true}), undefined);
  linked.page.scope = JSON.stringify({search: "a".repeat(161)});
  assert.equal(viewHint(linked), undefined);
  linked.page.scope = "{";
  assert.equal(viewHint(linked), undefined);
});
