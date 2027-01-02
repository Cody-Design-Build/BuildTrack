import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { releases } from "./releases.ts";

test("company release survives reopening and rejects stale writers and installed unapproved skills", (t) => {
  const root = mkdtempSync(join(tmpdir(), "release-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
  git("init", "-q");
  git(
    "remote",
    "add",
    "origin",
    "https://example.invalid/company/procedures.git",
  );
  mkdirSync(join(root, "skills/hidden"), { recursive: true });
  writeFileSync(join(root, "skills/hidden/SKILL.md"), "unapproved");
  git("add", "skills");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@localhost",
    "commit",
    "-qm",
    "Base",
  );
  const company = crypto.randomUUID(),
    actor = crypto.randomUUID();
  assert.throws(() => releases(company, root, true, ""));
  assert.throws(() => releases(company, root, true, "wrong"));
  const open = () =>
    releases(
      company,
      root,
      true,
      "https://example.invalid/company/procedures.git",
    );
  const a = open(),
    b = open(),
    base = a.info().head;
  assert.throws(() => a.candidate("hidden", "Override"));
  assert.throws(() => a.candidate("estimating", "Price"));
  assert.equal(
    a
      .candidate("change-orders", "Draft only")
      .instructions.get("change-orders"),
    "Draft only",
  );
  a.commit(base, actor, "publish", "change-orders", "Draft only");
  assert.throws(() => b.commit(base, actor, "publish", "other", "Stale"));
  const fresh = open();
  assert.equal(
    fresh.snapshot().instructions.get("change-orders"),
    "Draft only",
  );
  fresh.commit(fresh.info().head, actor, "disable", "change-orders");
  assert.deepEqual(open().snapshot().skills.map(s => s.id), ["create-new-job", "design-views", "design-data", "design-actions"]);
  fresh.commit(fresh.info().head, actor, "restore", base);
  assert.deepEqual(open().snapshot().skills.map(s => s.id), ["create-new-job", "design-views", "design-data", "design-actions"]);

  // Simulate an existing company publication from before design-views shipped.
  // This is the original catalog digest for the fixture above with no approved files.
  git("checkout", "-q", "workspace-" + company);
  function publishFixture(fingerprint: string, key = "change-orders") {
    writeFileSync(join(root, "workflows/workspace-release.json"), JSON.stringify({
      base, fingerprint, changes: [[key, "Keep this procedure"]],
    }));
    git("add", "workflows");
    git("-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-qm", "Fixture");
    git("checkout", "-q", "--detach", base);
  }
  publishFixture("d060f9e94a6ace8cf7aee4e5d75a3f7f6e7f6958405f5ffe637307e8c263c8fa");
  const upgraded = open();
  assert.equal(upgraded.snapshot().instructions.get("change-orders"), "Keep this procedure");
  assert.equal(upgraded.snapshot().instructions.has("design-views"), true);
  upgraded.commit(upgraded.info().head, actor, "publish", "design-views", "Ask about layout.");
  assert.equal(open().snapshot().instructions.get("design-views"), "Ask about layout.");
  git("checkout", "-q", "workspace-" + company);
  // Exact digest captured with the two built-in workflows, before design-data.
  const prior = "2dc15429d14f7324328fc15ee8ab3dbb22fdda65f8945abc6da86da0a63d061d";
  publishFixture(prior, "design-views");
  assert.equal(open().snapshot().instructions.get("design-views"), "Keep this procedure");
  assert.equal(open().snapshot().instructions.has("design-data"), true);
  git("checkout", "-q", "workspace-" + company);
  publishFixture(prior, "design-data");
  assert.throws(open, /Source changed/);
  git("checkout", "-q", "workspace-" + company);
  // Exact three-workflow catalog from the connected views release.
  const connected = "334b94f61d9305fff7b3fddafe115f2bbcc89a859c3f08f3a29b43a2c0fcf148";
  publishFixture(connected, "design-data");
  assert.equal(open().snapshot().instructions.get("design-data"), "Keep this procedure");
  assert.equal(open().snapshot().instructions.has("design-actions"), true);
  git("checkout", "-q", "workspace-" + company);
  publishFixture(connected, "design-actions");
  assert.throws(open, /Source changed/);
  git("checkout", "-q", "workspace-" + company);
  // Exact workflow catalog immediately before typed collections.
  const previous = "5755e3d48125a49d4b7d4ed24c205822fec075e6326561c044a758e166e53e65";
  publishFixture(previous, "design-data");
  assert.equal(open().snapshot().instructions.get("design-data"), "Keep this procedure");
  git("checkout", "-q", "workspace-" + company);
  publishFixture(previous, "design-actions");
  assert.match(open().snapshot().instructions.get("design-data") ?? "", /canDesignCollections/);
  git("checkout", "-q", "workspace-" + company);
  publishFixture("changed");
  assert.throws(open, /Source changed/);
});
