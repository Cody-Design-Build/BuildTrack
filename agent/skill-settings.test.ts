import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { skillSettings, skillAction } from "./skill-settings.ts";
import { loadCatalog } from "./catalog.ts";

test("hosted guidance must be explicit and follows audience changes across workers", (t) => {
  const root = mkdtempSync(join(tmpdir(), "audience-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = "buildtrack-operations",
    dir = join(root, "skills", id);
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, "workflows"));
  writeFileSync(join(dir, "SKILL.md"), "desktop only");
  assert.equal(loadCatalog(root).skills.length, 0);
  writeFileSync(join(dir, "HOSTED.md"), "hosted");
  mkdirSync(join(root, "skills/humanizer"));
  writeFileSync(join(root, "skills/humanizer/SKILL.md"), "writing");
  mkdirSync(join(dir, "references"));
  writeFileSync(join(dir, "references/notes.md"), "private");
  writeFileSync(
    join(root, "skills/inventory.json"),
    JSON.stringify({
      version: 1,
      skills: [
        { id, references: ["references/notes.md"] },
        { id: "humanizer", dependsOn: [id] },
      ],
    }),
  );
  writeFileSync(
    join(root, "workflows/catalog.json"),
    JSON.stringify({
      version: 1,
      workflows: [
        {
          id: "check",
          title: "Check",
          prompt: "Read",
          skills: [id, "humanizer"],
        },
      ],
    }),
  );
  const base = loadCatalog(root);
  const store = skillSettings(root, "company", () => base);
  const update = (audience: string, revision: number, admin = true) =>
    store.save("a", admin, { kind: "company", audience, revision, id });
  assert.equal(store.view("a", true).skills.length, 0);
  assert.equal(update("everyone", 0, false), 403);
  assert.equal(update("tester", 0), 200);
  assert.equal(update("everyone", 0), 409);
  assert.deepEqual(store.view("a", true).required, [id]);
  assert.equal(store.view("a", true).workflows.length, 1);
  assert.equal(store.view("b", true).skills.length, 0);
  assert.equal(store.view("a", false).instructions.size, 0);
  assert.equal(store.view("b", false).references.size, 0);
  assert.equal(update("admins", 1), 200);
  assert.equal(store.view("b", true).instructions.get(id), "hosted");
  assert.equal(store.view("b", false).skills.length, 0);
  assert.equal(update("everyone", 2), 200);
  const member = store.view("b", false);
  assert.deepEqual(member.required, [id]);
  assert.equal(store.view("b", false), member);
  assert.equal(update("off", 3), 200);
  assert.notEqual(store.view("b", false), member);
  assert.equal(store.view("b", false).instructions.size, 0);
  assert.equal(store.view("a", true).references.size, 0);
  store.close();
});
test("personal drafts are private and inert until reviewed, survive restart and cannot replace company guidance", (t) => {
  const root = mkdtempSync(join(tmpdir(), "personal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = loadCatalog(root);
  const store = skillSettings(root, "one", () => base);
  const row = {
    kind: "personal",
    id: "humanizer",
    markdown: "sample",
    revision: 0,
    enabled: true,
  };
  assert.equal(store.save("a", false, row, true), 200);
  assert.equal(store.view("a", false).skills.length, 0);
  assert.equal(store.list("a", false).personal[0].proposal, "sample");
  assert.equal(store.save("a", false, { ...row, revision: 1, workflow: "yes" }), 400);
  assert.equal(store.save("a", false, { ...row, revision: 1, workflow: true }), 200);
  assert.equal(store.view("a", false).skills[0].workflow, true);
  assert.deepEqual(store.view("a", false).required, []);
  assert.equal(
    store.save("a", false, { ...row, revision: 2, markdown: "pending" }, true),
    200,
  );
  assert.equal(
    store.view("a", false).instructions.get("personal:humanizer"),
    "sample",
  );
  assert.equal(store.view("b", true).skills.length, 0);
  assert.equal(store.list("b", true).personal.length, 0);
  assert.equal(store.save("a", true, { ...row, kind: "company" }, true), 403);
  store.close();
  const again = skillSettings(root, "one", () => base);
  assert.equal(again.list("a", false).personal[0].revision, 3);
  assert.equal(again.view("a", false).skills[0].workflow, true);
  assert.equal(
    again.save("a", false, { ...row, revision: 3, enabled: false }),
    200,
  );
  assert.equal(again.view("a", false).skills.length, 0);
  assert.equal(again.list("a", false).personal[0].workflow, true);
  assert.equal(again.save("a", false, { ...row, revision: 4, workflow: false }), 200);
  assert.equal(!!again.view("a", false).skills[0].workflow, false);
  again.close();
});

import { openDrafts } from "./drafts.ts";
test("Agent can propose but cannot activate company or personal changes", (t) => {
  const root = mkdtempSync(join(tmpdir(), "proposal-"));
  const store = skillSettings(root, "one", () => loadCatalog(root));
  const drafts = openDrafts(root, "one");
  t.after(() => {
    store.close();
    drafts.close();
    rmSync(root, { recursive: true, force: true });
  });
  const call = (
    user: string,
    admin: boolean,
    tool: string,
    kind: string,
    permission = "automatic",
  ) =>
    JSON.parse(
      skillAction(
        store,
        drafts,
        user,
        admin,
        {
          tool,
          params: JSON.stringify({
            kind,
            id: "humanizer",
            markdown: "proposed",
            enabled: true,
            revision: 0,
          }),
        },
        permission,
      ),
    );
  assert.throws(() => call("a", true, "propose", "company", "read-only"));
  assert.equal(call("a", false, "propose", "company").saved, false);
  assert.equal(call("a", true, "propose", "company").saved, true);
  assert.equal(call("a", true, "propose", "company").saved, false);
  assert.equal(call("a", true, "read", "company").markdown, "proposed");
  assert.equal(call("b", true, "read", "company").unavailable, true);
  assert.throws(() => call("a", false, "read", "company"));
  assert.equal(call("b", false, "propose", "personal").saved, true);
  assert.equal(call("a", true, "read", "personal").unavailable, true);
  assert.equal(call("b", false, "read", "personal").enabled, false);
  assert.equal(store.view("b", false).skills.length, 0);
});

test("Review bids requires hosted Sub Bid Tracker and follows its own audience", (t) => {
  const root = mkdtempSync(join(tmpdir(), "review-bids-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = "sub-bid-tracker";
  const dir = join(root, "skills", id);
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, "workflows"));
  writeFileSync(join(dir, "SKILL.md"), "Desktop only");
  writeFileSync(
    join(root, "workflows/catalog.json"),
    JSON.stringify({
      version: 1,
      workflows: [
        {
          id: "review-bids",
          title: "Review bids",
          prompt: "Compare quotes",
          skill: id,
          context: ["job"],
          requires: ["buildtrack"],
        },
      ],
    }),
  );
  assert.equal(loadCatalog(root).skills.length, 0);
  writeFileSync(join(dir, "HOSTED.md"), "Compare live quotes");
  const catalog = loadCatalog(root);
  const store = skillSettings(root, "example", () => catalog);
  t.after(() => store.close());
  assert.equal(store.list("owner", true).company[0]?.audience, "off");
  assert.equal(store.view("owner", true).workflows.length, 0);
  assert.equal(
    store.save("owner", true, {
      kind: "company",
      id,
      revision: 0,
      audience: "tester",
    }),
    200,
  );
  const pilot = store.view("owner", true);
  assert.equal(pilot.workflows[0].id, "review-bids");
  assert.equal(pilot.instructions.get(id), "Compare live quotes");
  assert.deepEqual(pilot.externalRequired, []);
  assert.equal(store.view("other", true).workflows.length, 0);
  assert.equal(store.view("member", false).instructions.has(id), false);
});

test("hosted email drafting stays separate from optional desktop writing", (t) => {
  const root = mkdtempSync(join(tmpdir(), "email-"));
  const dir = join(root, "skills", "humanizer");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), "Legacy writing");
  assert.deepEqual(
    loadCatalog(root).skills.map((s) => s.id),
    ["humanizer"],
  );
  writeFileSync(join(dir, "HOSTED.md"), "Draft in chat");
  const catalog = loadCatalog(root);
  const store = skillSettings(root, "example", () => catalog);
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const id = "email-drafting";
  assert.equal(
    store.list("admin", true).company.find((s) => s.id === id)?.audience,
    "off",
  );
  assert.equal(
    store.save("admin", true, {
      kind: "company",
      id,
      revision: 0,
      audience: "tester",
    }),
    200,
  );
  assert.equal(store.view("admin", true).instructions.get(id), "Draft in chat");
  assert.deepEqual(store.view("admin", true).externalRequired, []);
  assert.equal(store.view("member", false).instructions.has(id), false);
  assert.equal(
    store.view("member", false).instructions.get("humanizer"),
    "Legacy writing",
  );
});

test("workflow audiences control selection without injecting a checklist into unrelated turns", t => {
  const root = mkdtempSync(join(tmpdir(), "workflow-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const base = loadCatalog(root, new Map(), [], true);
  const store = skillSettings(root, "company", () => base);
  const id = "create-new-job";
  assert.equal(store.list("member", false).company[0]?.workflow, true);
  const design = store.list("member", false).company.find(s => s.id === "design-views");
  assert.equal(design?.workflow, true);
  assert.equal(design?.audience, "optional");
  assert.match(design?.markdown ?? "", /read_current_page/);
  assert.equal(store.save("admin", true, {
    kind: "company", id: "design-views", audience: "off", revision: 0,
  }), 200);
  assert.equal(store.view("member", false).instructions.has("design-views"), false);
  assert.equal(store.view("member", false).instructions.has("design-data"), true);
  assert.equal(store.save("admin", true, {
    kind: "company", id: "design-data", audience: "off", revision: 0,
  }), 200);
  assert.equal(store.view("member", false).instructions.has("design-actions"), true);
  assert.equal(store.save("admin", true, {
    kind: "company", id: "design-actions", audience: "admins", revision: 0,
  }), 200);
  assert.equal(store.view("member", false).instructions.has("design-actions"), false);
  assert.equal(store.view("admin", true).instructions.has("design-actions"), true);
  assert.equal(store.view("member", false).instructions.has("design-data"), false);
  assert.match(store.view("member", false).instructions.get(id) ?? "", /site address/);
  const change = (audience:string, revision:number) =>
    store.save("admin", true, {kind:"company", id, audience, revision});
  assert.equal(change("admins", 0), 200);
  assert.equal(store.view("member", false).instructions.has(id), false);
  assert.equal(store.view("admin", true).instructions.has(id), true);
  assert.equal(change("everyone", 1), 200);
  assert.deepEqual(store.view("member", false).required, []);
  assert.deepEqual(store.view("member", false).externalRequired, []);
  assert.equal(change("off", 2), 200);
  assert.equal(store.view("admin", true).instructions.has(id), false);
});
