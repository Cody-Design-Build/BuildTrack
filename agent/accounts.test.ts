import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openAccounts } from "./accounts.ts";

test("Account provisioning, lockout, revocation and expiry across processes", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cdb-identity-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const first = "example password #1";
  const next = "example password #2";
  function manage(
    action: string,
    name = "Employee.One",
    password?: string,
    ok = true,
  ) {
    const result = spawnSync(process.execPath, ["accounts.ts", action, name], {
      encoding: "utf8",
      env: { ...process.env, BUILDTRACK_TEAM: root },
      input: password ? password + "\n" : "",
    });
    assert.equal(result.status === 0, ok, result.stderr);
    if (password)
      assert.ok(!(result.stderr + result.stdout).includes(password));
  }
  manage("add", "../invalid", first, false);
  manage("add", "short", "weak", false);
  manage("add", "multiline", first + "\n" + next, false);
  manage("add", undefined, first);
  manage("add", "employee.one", next, false);
  assert.equal(statSync(join(root, "accounts.sqlite")).mode & 0o777, 0o600);
  const auth = openAccounts(root);
  t.after(() => auth.close());
  const token = await auth.login("EMPLOYEE.ONE", first);
  assert.ok(token);
  const bytes = readFileSync(join(root, "accounts.sqlite"));
  assert.equal(bytes.includes(token), false);
  assert.equal(bytes.includes(first), false);
  const user = auth.verify(token);
  assert.ok(user);
  assert.match(user.id, /^[a-f0-9-]{36}$/);
  assert.equal(user.username, "employee.one");
  assert.equal(auth.active(user.id), true);
  assert.equal(auth.verify(token + "a"), undefined);
  const another = await auth.login(user.username, first);
  assert.ok(another);
  auth.logout(token);
  assert.equal(auth.verify(token), undefined);
  assert.deepEqual(auth.verify(another), user);
  const pending = auth.login(user.username, first);
  manage("disable");
  manage("enable");
  assert.equal(await pending, null);
  assert.equal(auth.verify(another), undefined);
  const fresh = await auth.login(user.username, first);
  assert.ok(fresh);
  manage("reset", undefined, next);
  assert.equal(auth.verify(fresh), undefined);
  assert.equal(await auth.login(user.username, first), null);
  const updated = await auth.login(user.username, next);
  assert.ok(updated);
  assert.deepEqual(auth.verify(updated), user);
  manage("disable");
  assert.equal(auth.active(user.id), false);
  assert.equal(await auth.login(user.username, next), null);
  manage("enable");
  assert.equal(auth.verify(updated), undefined);
  assert.equal(await auth.login(null, {}), null);
  assert.equal(await auth.login("unknown", first), null);
  for (let i = 0; i < 5; i++)
    assert.equal(await auth.login(user.username, first), null);
  const other = openAccounts(root);
  t.after(() => other.close());
  assert.equal(await other.login(user.username, next), null);
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now + 301_000);
  const expires = await other.login(user.username, next);
  assert.ok(expires);
  assert.deepEqual(auth.verify(expires), user);
  clock.mock.mockImplementation(() => now + 13 * 60 * 60 * 1000);
  assert.equal(auth.verify(expires), undefined);
});
