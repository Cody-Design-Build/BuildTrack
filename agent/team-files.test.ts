import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { teamFiles } from "./team-files.ts";
test("team browser stays inside its root", async (t) => {
  const root = await mkdtemp(tmpdir() + "/files-");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(root + "/Plans");
  await writeFile(root + "/Plans/A.pdf", "sample");
  await symlink("/", root + "/escape");
  await symlink("../Plans/A.pdf", root + "/fake.pdf");
  assert.deepEqual(await teamFiles(root, { parts: [] }), [
    { name: "Plans", folder: true },
  ]);
  assert.equal(
    String(await teamFiles(root, { parts: ["Plans"], file: "A.pdf" })),
    "sample",
  );
  for (const parts of [[".."], ["escape"], ["Plans/.."]])
    await assert.rejects(teamFiles(root, { parts }));
  for (const file of ["fake.pdf", "../A.pdf", "x.exe"])
    await assert.rejects(teamFiles(root, { parts: [], file }));
});
