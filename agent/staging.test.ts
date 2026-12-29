import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { stageArchive } from "./staging.ts";
test("stage a single inert Markdown entry without extracting archive paths", async () => {
  function zip(name: string) {
    return execFileSync("python3", [
      "-c",
      `import sys,zipfile
with zipfile.ZipFile(sys.stdout.buffer,"w") as z:
 z.writestr("humanizer/SKILL.md","New procedure")
 z.writestr(sys.argv[1],"data")`,
      name,
    ]).toString("base64");
  }
  assert.equal(
    await stageArchive(zip("humanizer/references/sample.md")),
    "New procedure",
  );
  for (const path of [
    "../other",
    "humanizer/run.sh",
    "humanizer/other/SKILL.md",
    "/SKILL.md",
    "humanizer/../SKILL.md",
  ])
    await assert.rejects(stageArchive(zip(path)));
});
