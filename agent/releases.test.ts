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
  assert.deepEqual(open().snapshot().skills.map(s => s.id), ["create-new-job"]);
  fresh.commit(fresh.info().head, actor, "restore", base);
  assert.deepEqual(open().snapshot().skills.map(s => s.id), ["create-new-job"]);
});
