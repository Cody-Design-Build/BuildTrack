import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { workers } from "./workers.ts";

test("gateway resolves links per employee and drops inaccessible labels, IDs and briefs", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "cdb-links-"));
  const root = join(temp, "profiles");
  const previous = process.env.BUILDTRACK_PROFILES;
  process.env.BUILDTRACK_PROFILES = root;
  const pool = workers(join(temp, "team"), false, () => true);
  t.after(async () => {
    await pool.close();
    rmSync(temp, { recursive: true, force: true });
    if (previous === undefined) delete process.env.BUILDTRACK_PROFILES;
    else process.env.BUILDTRACK_PROFILES = previous;
  });
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(
    join(root, "bin/buildtrack"),
    `#!/usr/bin/env node
 const fs=require('node:fs'), [action,record]=process.argv.slice(2)
 process.stdout.write(fs.readFileSync(action==='whoami'?'whoami':record))
 `,
    { mode: 0o700 },
  );
  const id = crypto.randomUUID(),
    other = crypto.randomUUID();
  mkdirSync(join(root, id));
  const put = (key: string, data: unknown) =>
    writeFileSync(join(root, id, key), JSON.stringify(data));
  const binding = {
    email: "example@example.invalid",
    url: "https://demo.invalid",
    company: "Sample",
    companyId: "example",
  };
  put("binding.json", binding);
  put("whoami", { ...binding, person: { email: binding.email } });
  put("jobs", [{ id: "J1", name: "Synthetic job" }]);
  put("accounts", []);
  put("jobLinks", []);
  put("brief", {
    record: { collection: "jobs", id: "J1", label: "Synthetic job" },
    about: { body: "Mock data" },
    log: [],
  });
  const get = async (user: string) =>
    JSON.parse(
      (
        await pool
          .get(user)
          .forward("/api", "GET", "", Buffer.alloc(0), () => true)
      ).bytes.toString(),
    );
  const a = await get(id);
  const b = await get(other);
  assert.equal(a.directory.status, "live");
  assert.equal(b.directory.status, "unavailable");
  const ref = a.directory.records[0].id;
  const brief = async (user: string, workspace: string) =>
    pool
      .get(user)
      .forward(
        "/api/brief",
        "POST",
        workspace,
        Buffer.from(JSON.stringify({ id: ref })),
        () => true,
      );
  assert.match((await brief(id, a.workspaceId)).bytes.toString(), /Mock data/);
  assert.equal((await brief(other, b.workspaceId)).status, 400);
  put("jobs", []);
  assert.equal((await brief(id, a.workspaceId)).status, 400);
  assert.deepEqual((await get(id)).directory.records, []);
});
