import { recordLinks } from "./links.ts";
import { DatabaseSync } from "node:sqlite";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { connector } from "./buildtrack.ts";

test("demo never uses a live profile and keeps sample labels explicit", async () => {
  const connection = connector("personal", true);
  const data = await connection.directory();
  assert.equal(data.status, "demo");
  assert.equal(data.records[0].name, "Cedar House");
  assert.match(
    (await connection.brief(data.records[0].id)).text,
    /Cedar House/,
  );
  await assert.rejects(connection.brief("not-authorized"));
});

test("per-person binding and fresh catalog gate each lookup", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cdb-bt-"));
  const original = process.env.BUILDTRACK_PROFILES;
  t.after(() => {
    if (original === undefined) delete process.env.BUILDTRACK_PROFILES;
    else process.env.BUILDTRACK_PROFILES = original;
    rmSync(root, { force: true, recursive: true });
  });
  process.env.BUILDTRACK_PROFILES = root;
  const home = join(root, "personal");
  mkdirSync(home);
  mkdirSync(join(root, "bin"));
  const binding = {
    email: "person@example.invalid",
    company: "Demo",
    companyId: "1",
    url: "https://demo.invalid",
  };
  const put = (file: string, value: unknown) =>
    writeFileSync(join(home, file), JSON.stringify(value));
  put("binding.json", binding);
  put("whoami", { ...binding, person: { email: binding.email } });
  put("jobs", [{ id: "1", name: "Project" }]);
  put("accounts", [
    { id: "2", name: "Contractor", types: ["Subcontractor"] },
    { id: "3", name: "Owner", types: ["Customer"] },
    { id: "4", name: "Other", types: ["Other"] },
  ]);
  put("jobLinks", [
    { jobId: "1", partyId: "3" },
    { jobId: "1", partyId: "4" },
  ]);
  put("brief", {
    record: { collection: "jobs", id: "1", label: "Project" },
    about: { body: "Planning" },
    log: [{ type: "note", body: "Confirmed", date: "2026-01-01", by: "Team" }],
  });
  writeFileSync(
    join(root, "bin", "buildtrack"),
    `#!/usr/bin/env node
 const fs=require('node:fs'), [action,entity]=process.argv.slice(2)
 if(process.env.HOME!==process.env.XDG_CONFIG_HOME||process.env.BUILDTRACK_PROFILES)process.exit(1)
 if(!["whoami","get","call"].includes(action))process.exit(1)
 if(action==="call"&&fs.existsSync("swap"))fs.copyFileSync("swap","whoami")
 process.stdout.write(fs.readFileSync(process.env.HOME+"/"+(action==="whoami"?action:entity)))
 `,
    { mode: 0o700 },
  );
  const conn = connector("personal", false);
  const data = await conn.directory();
  assert.equal(data.status, "live");
  assert.deepEqual(
    data.records.map((r) => r.kind),
    ["job", "vendor", "customer"],
  );
  const [job, , customer] = data.records;
  assert.deepEqual(job.related, [customer.id]);
  assert.match((await conn.brief(job.id)).text, /Confirmed/);
  await assert.rejects(conn.brief(customer.id));
  for (const id of ["../personal", crypto.randomUUID()])
    assert.equal(
      (await connector(id, false).directory()).status,
      "unavailable",
    );
  put("swap", { ...binding, person: { email: "replacement@example.invalid" } });
  await assert.rejects(conn.brief(job.id), /unavailable/);
  put("whoami", { ...binding, person: { email: binding.email } });
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const links = recordLinks(db, false, false);
  const req = new IncomingMessage(new Socket());
  links.store("session", await links.validate(req, [job.id, customer.id]));
  const visible = async () =>
    links.visible(
      "session",
      new Set((await links.directory(req)).records.map((item) => item.id)),
    );
  assert.deepEqual(await visible(), [job.id, customer.id]);
  put("jobs", []);
  assert.deepEqual(await visible(), [customer.id]);
  await assert.rejects(links.validate(req, [job.id]));
  assert.deepEqual(await visible(), [customer.id]);
  await assert.rejects(conn.brief(job.id));
  put("whoami", { ...binding, person: { email: "wrong@example.invalid" } });
  assert.deepEqual(await visible(), []);
  assert.deepEqual(await conn.directory(), {
    status: "unavailable",
    records: [],
  });
});
