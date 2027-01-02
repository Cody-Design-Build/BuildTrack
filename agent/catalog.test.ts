import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCatalog } from "./catalog.ts";
test("only vetted local workflows and pinned skill sources are available", (t) => {
  const root = mkdtempSync(join(tmpdir(), "catalog-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "skills/humanizer"), { recursive: true });
  mkdirSync(join(root, "workflows"));
  writeFileSync(join(root, "skills/humanizer/SKILL.md"), "example");
  symlinkSync("humanizer", join(root, "skills/company-help"));
  const row = {
    title: "Draft",
    id: "draft",
    skill: "humanizer",
    prompt: "Write",
  };
  const file = join(root, "workflows/catalog.json");
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      workflows: [
        row,
        { ...row, id: "job", requires: ["buildtrack"] },
        { ...row, id: "unknown", requires: false },
        { ...row, id: "dup-input", inputs: ["Name", "name"] },
        { ...row, id: "bad-input", inputs: [null] },
        { ...row, id: "drop", skill: "dropbox" },
      ],
    }),
  );
  const c = loadCatalog(root);
  assert.deepEqual(c.workflows, [
    row,
    { ...row, id: "job", requires: ["buildtrack"] },
  ]);
  assert.deepEqual([...c.instructions.keys()], ["humanizer"]);
  assert.deepEqual(c.excluded, [
    { id: "unknown", reason: "Unsupported requirements or context" },
    { id: "dup-input", reason: "Invalid workflow inputs" },
    { id: "bad-input", reason: "Invalid workflow inputs" },
    { id: "drop", reason: "Unavailable skill" },
  ]);
  writeFileSync(file, JSON.stringify({ version: 1, workflows: [row, row] }));
  assert.deepEqual(loadCatalog(root).workflows, []);
  assert.equal(
    loadCatalog(root).excluded[0]?.reason,
    "Invalid or duplicate workflow ID",
  );
  writeFileSync(file, "{");
  assert.deepEqual(loadCatalog(root).workflows, []);
});

test("only complete, explicitly approved skill combinations run in declared order", (t) => {
  const root = mkdtempSync(join(tmpdir(), "catalog-set-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const id of ["humanizer", "company-help", "estimating"]) {
    mkdirSync(join(root, "skills", id), { recursive: true });
    writeFileSync(join(root, "skills", id, "SKILL.md"), id + " body");
  }
  mkdirSync(join(root, "_shared"));
  writeFileSync(join(root, "_shared/business-safety.md"), "policy");
  mkdirSync(join(root, "workflows"));
  const row = {
    id: "guide",
    title: "Guide",
    prompt: "Explain",
    skills: ["company-help", "humanizer"],
  };
  writeFileSync(
    join(root, "workflows/catalog.json"),
    JSON.stringify({
      version: 1,
      workflows: [
        row,
        { ...row, id: "both", skill: "humanizer" },
        { ...row, id: "empty", skills: [] },
        { ...row, id: "dup", skills: ["humanizer", "humanizer"] },
        { ...row, id: "missing", skills: ["humanizer", "../other"] },
        { ...row, id: "bad", skills: "company-help" },
        { ...row, id: "requires", requires: ["unknown"] },
      ],
    }),
  );
  const c = loadCatalog(root);
  assert.deepEqual(
    c.workflows.map((w) => w.id),
    ["guide"],
  );
  assert.equal(c.excluded.length, 6);
  assert.equal(
    c.instructions.get("company-help+humanizer"),
    "policy\n\ncompany-help body\n\nhumanizer body",
  );
  assert.equal(c.instructions.has("humanizer+company-help"), false);
});

test("reviewed inventory limits skills and resolves shared dependencies once", (t) => {
  const root = mkdtempSync(join(tmpdir(), "inventory-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const id of ["company-help", "humanizer", "estimating"]) {
    mkdirSync(join(root, "skills", id), { recursive: true });
    writeFileSync(join(root, "skills", id, "SKILL.md"), id);
  }
  const path = join(root, "skills/inventory.json");
  const read = (skills: unknown) => {
    writeFileSync(path, JSON.stringify({ version: 1, skills }));
    return loadCatalog(root);
  };
  const help = { id: "company-help", dependsOn: ["humanizer"] };
  const writer = { id: "humanizer" };
  const estimate = {
    id: "estimating",
    dependsOn: ["company-help", "humanizer"],
  };
  assert.equal(read([help, writer]).instructions.has("estimating"), false);
  assert.equal(
    read([estimate, help, writer]).instructions.get("estimating"),
    "humanizer\n\ncompany-help\n\nestimating",
  );
  for (const bad of [
    [help],
    [help, { ...writer, dependsOn: ["company-help"] }],
    [writer, writer],
    [{ id: "../humanizer" }],
    [{ ...writer, script: "bad" }],
  ]) {
    const result = read(bad);
    assert.equal(result.instructions.size, 0);
    assert.match(JSON.stringify(result.excluded), /inventory/i);
  }
  writeFileSync(path, "{");
  assert.equal(loadCatalog(root).skills.length, 0);
  rmSync(path);
  symlinkSync("missing", path);
  assert.equal(loadCatalog(root).skills.length, 0);
});

test("only explicitly reviewed Markdown references stay inside the skill", (t) => {
  const root = mkdtempSync(join(tmpdir(), "skill-ref-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skill = join(root, "skills/humanizer");
  mkdirSync(join(skill, "references"), { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), "main");
  writeFileSync(join(skill, "references/style.md"), "private style");
  symlinkSync("style.md", join(skill, "references/link.md"));
  const read = (path: string) => {
    writeFileSync(
      join(root, "skills/inventory.json"),
      JSON.stringify({
        version: 1,
        skills: [{ id: "humanizer", references: [path] }],
      }),
    );
    return loadCatalog(root);
  };
  const catalog = read("references/style.md");
  assert.equal(
    catalog.references.get("humanizer/references/style.md"),
    "private style",
  );
  assert.equal(catalog.instructions.get("humanizer"), "main");
  assert.doesNotMatch(JSON.stringify(catalog.skills), /private style/);
  for (const path of [
    "references/link.md",
    "references/../SKILL.md",
    "/etc/example.md",
    "references/missing.md",
    "references/run.js",
  ]) {
    assert.equal(read(path).skills.length, 0);
  }
});

test("a fresh installation ignores procedures in the operator's home directory", (t) => {
  const home = mkdtempSync(join(tmpdir(), "catalog-home-"));
  const env = process.env;
  t.after(() => {
    process.env = env;
    rmSync(home, { recursive: true, force: true });
  });
  process.env = { ...env, HOME: home };
  delete process.env.BUILDTRACK_OPERATIONS;
  const root = join(home, "Work/example-procedures");
  mkdirSync(join(root, "skills/humanizer"), { recursive: true });
  writeFileSync(join(root, "skills/humanizer/SKILL.md"), "Synthetic procedure");
  assert.equal(loadCatalog().bodies.size, 0);
  process.env.BUILDTRACK_OPERATIONS = root;
  assert.equal(loadCatalog().bodies.get("humanizer"), "Synthetic procedure");
});

test("hosted view design is a revisable workflow and respects disabled releases", () => {
  const id = "design-views";
  const catalog = loadCatalog("", new Map(), [], true);
  const skill = catalog.skills.find(s => s.id === id);
  assert.equal(skill?.workflow, true);
  assert.equal(skill?.title, "Design Surfaces and Views");
  assert.match(catalog.instructions.get(id) ?? "", /read_current_page/);
  assert.match(catalog.instructions.get(id) ?? "", /Wizzy Woo/);
  assert.equal(loadCatalog("").instructions.has(id), false);
  const revised = loadCatalog("", new Map([[id, "Start by asking about layout."]]), [], true);
  assert.equal(revised.skills.find(s => s.id === id)?.workflow, true);
  assert.equal(revised.instructions.get(id), "Start by asking about layout.");
  assert.equal(loadCatalog("", new Map([[id, null]]), [], true).instructions.has(id), false);
});

test("company data design can be revised and disabled independently of layout design", () => {
  const id = "design-data";
  const catalog = loadCatalog("", new Map(), [], true);
  const skill = catalog.skills.find(s => s.id === id);
  assert.equal(skill?.title, "Design Data and Relationships");
  assert.equal(skill?.workflow, true);
  assert.match(catalog.instructions.get(id) ?? "", /read_current_page/);
  assert.equal(loadCatalog("").instructions.has(id), false);
  assert.match(catalog.instructions.get(id) ?? "", /canDesignCollections/);
  const revised = loadCatalog("", new Map([[id, "Confirm the unit of analysis."]]), [], true);
  assert.equal(revised.instructions.get(id), "Confirm the unit of analysis.");
  assert.equal(revised.skills.find(s => s.id === id)?.workflow, true);
  const disabled = loadCatalog("", new Map([[id, null]]), [], true);
  assert.equal(disabled.instructions.has(id), false);
  assert.equal(disabled.instructions.has("design-views"), true);
});

test("hosted action design is editable and can be disabled separately", () => {
  const id = "design-actions";
  const catalog = loadCatalog("", new Map(), [], true);
  const skill = catalog.skills.find(s => s.id === id);
  assert.equal(skill?.title, "Design Actions and Workflows");
  assert.equal(skill.workflow, true);
  assert.match(catalog.instructions.get(id) ?? "", /read_current_page/);
  assert.equal(loadCatalog("").instructions.has(id), false);
  assert.match(catalog.instructions.get(id) ?? "", /connected custom collection/);
  const revised = loadCatalog("", new Map([[id, "Ask who may complete tasks."]]), [], true);
  assert.equal(revised.instructions.get(id), "Ask who may complete tasks.");
  assert.equal(revised.skills.find(s => s.id === id)?.workflow, true);
  const disabled = loadCatalog("", new Map([[id, null]]), [], true);
  assert.equal(disabled.instructions.has(id), false);
  assert.equal(disabled.instructions.has("design-data"), true);
});
