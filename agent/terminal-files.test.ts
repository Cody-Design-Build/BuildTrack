import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceFiles } from "./terminal-files.ts";

test("private files round trip, reject collisions and never follow shell-created links", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "terminal-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const a = (action: string, path: string, data?: string, overwrite = false) =>
    workspaceFiles(root, "a", { action, path, data, overwrite });
  await a("mkdir", "scripts");
  const path = "scripts/example.py",
    data = Buffer.from("print(42)").toString("base64");
  await a("write", path, data);
  assert.deepEqual(await a("read", path), { data });
  await assert.rejects(a("write", path, data));
  await a("write", path, "", true);
  assert.deepEqual(await a("read", path), { data: "" });
  assert.deepEqual(
    await workspaceFiles(root, "b", { action: "list", path: "" }),
    { files: [] },
  );
  const dir = join(root, "employees", "a", "workspace");
  await symlink(root, join(dir, "escape"));
  await symlink("/etc/passwd", join(dir, "link"));
  for (const name of [
    "../data",
    "/etc/passwd",
    "escape/file",
    "link",
    "scripts/../../.pi",
    "scripts//x",
  ]) {
    await assert.rejects(a("read", name));
    await assert.rejects(a("write", name, data));
  }
  await assert.rejects(readFile(join(root, "file")));
});

test("managed storage rejects an ordinary directory without writing files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "managed-terminal-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prior = process.env.BUILDTRACK_TERMINAL_REQUIRE_MOUNT;
  t.after(() => {
    if (prior === undefined)
      delete process.env.BUILDTRACK_TERMINAL_REQUIRE_MOUNT;
    else process.env.BUILDTRACK_TERMINAL_REQUIRE_MOUNT = prior;
  });
  await workspaceFiles(root, "a", { action: "list", path: "" });
  process.env.BUILDTRACK_TERMINAL_REQUIRE_MOUNT = "1";
  await assert.rejects(
    workspaceFiles(root, "a", {
      action: "write",
      path: "example",
      data: "YQ==",
    }),
    /storage is not ready/,
  );
  await assert.rejects(
    readFile(join(root, "employees", "a", "workspace", "example")),
  );
});
