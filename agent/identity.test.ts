import { test } from "node:test";
import assert from "node:assert/strict";
import { identities } from "./identity.ts";
const company = crypto.randomUUID(),
  id = crypto.randomUUID();
test("only a current, enabled company membership opens an isolated workspace", async () => {
  let enabled = true;
  const auth = identities(
    { company, url: "https://test.invalid", key: "public" },
    async (input, init) => {
      assert.equal(
        new Headers(init?.headers).get("authorization"),
        "Bearer sample",
      );
      return Response.json(
        String(input).endsWith("/user")
          ? { id, email: "test@example.org", email_confirmed_at: "today" }
          : enabled
            ? [{ user_id: id, company_id: company }]
            : [],
      );
    },
  );
  const sid = await auth.open("sample", company);
  assert.ok(sid);
  assert.notEqual(sid, "sample");
  assert.equal((await auth.verify(sid))?.id, id);
  assert.equal(await auth.open("sample", crypto.randomUUID()), undefined);
  assert.equal(auth.active(id), true);
  enabled = false;
  assert.equal(await auth.verify(sid), undefined);
  assert.equal(auth.active(id), false);
  enabled = true;
  assert.equal(await auth.verify(sid), undefined);
  const second = await auth.open("sample", company);
  assert.ok(second);
  auth.logout(second);
  assert.equal(await auth.verify(second), undefined);
});
test("a different identity or company cannot inherit a workspace", async () => {
  for (const grant of [
    { user_id: crypto.randomUUID(), company_id: company },
    { user_id: id, company_id: crypto.randomUUID() },
  ]) {
    const auth = identities(
      { company, url: "https://test.invalid", key: "public" },
      async (input) =>
        Response.json(
          String(input).endsWith("/user")
            ? { id, email: "test@example.org", email_confirmed_at: "today" }
            : [grant],
        ),
    );
    assert.equal(await auth.open("sample", company), undefined);
  }
});

test("catalog access requires a fresh enabled admin or owner in this company", async () => {
  let enabled = true;
  const member = {
    company_id: company,
    user_id: id,
    role: "admin",
    workspace_enabled: true,
  };
  let rows: unknown = [member];
  const auth = identities(
    { company, url: "https://test.invalid", key: "public" },
    async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/user"))
        return Response.json({
          id,
          email: "a@example.org",
          email_confirmed_at: "today",
        });
      if (url.pathname.endsWith("/workspace_access"))
        return Response.json(
          enabled ? [{ company_id: company, user_id: id }] : [],
        );
      assert.equal(url.pathname, "/rest/v1/company_members");
      assert.equal(init?.method, "GET");
      assert.equal(url.searchParams.get("company_id"), "eq." + company);
      assert.equal(url.searchParams.get("user_id"), "eq." + id);
      return Response.json(rows);
    },
  );
  const sid = await auth.open("sample", company);
  assert.ok(sid);
  assert.equal(await auth.canManageCatalog(sid), true);
  rows = [{ ...member, role: "owner" }];
  assert.equal(await auth.canManageCatalog(sid), true);
  for (const invalid of [
    { role: "employee" },
    { role: null },
    { company_id: crypto.randomUUID() },
    { user_id: crypto.randomUUID() },
    { workspace_enabled: false },
  ]) {
    rows = [{ ...member, ...invalid }];
    assert.equal(await auth.canManageCatalog(sid), false);
  }
  rows = [member, member];
  assert.equal(await auth.canManageCatalog(sid), false);
  rows = [member];
  enabled = false;
  assert.equal(await auth.canManageCatalog(sid), false);
});

test("OAuth clients can delegate but cannot obtain a browser approval session", async () => {
  const token =
    "header." +
    Buffer.from(JSON.stringify({ sub: id, client_id: "shop" })).toString(
      "base64url",
    ) +
    ".signature";
  const auth = identities(
    { company, url: "https://test.invalid", key: "public" },
    async (input) =>
      Response.json(
        String(input).endsWith("/user")
          ? { id, email: "test@example.org", email_confirmed_at: "today" }
          : [{ user_id: id, company_id: company }],
      ),
  );
  assert.equal(await auth.open(token, company), undefined);
  const sid = await auth.open(token, company, true);
  assert.ok(sid);
  assert.equal(auth.current(sid)?.client, "shop");
  assert.equal(await auth.open(token, company, true), sid);
  assert.equal(await auth.open(token, company), undefined);
});

test("sidebar opt-in requires a verified company entitlement and a browser session", async () => {
  let surfaceCompany: unknown;
  const auth = identities(
    { company, url: "https://test.invalid", key: "public" },
    async (input) => Response.json(
      String(input).endsWith("/user")
        ? { id, email: "member@example.org", email_confirmed_at: "today",
            user_metadata: { surface_company: company },
            app_metadata: { surface_company: surfaceCompany } }
        : [{ user_id: id, company_id: company }],
    ),
  );
  const sid = await auth.open("sample", company);
  assert.ok(sid);
  assert.equal(await auth.surfaceEnabled(sid, true), false);
  surfaceCompany = crypto.randomUUID();
  assert.equal(await auth.surfaceEnabled(sid, true), false);
  surfaceCompany = company;
  assert.equal(await auth.surfaceEnabled(sid, false), false);
  assert.equal(await auth.surfaceEnabled(sid, "true"), false);
  assert.equal(await auth.surfaceEnabled(sid, true), true);
  const delegated = await auth.open("delegated", company, true);
  assert.ok(delegated);
  assert.equal(await auth.surfaceEnabled(delegated, true), false);
  auth.logout(sid);
  assert.equal(await auth.surfaceEnabled(sid, true), false);
});

test("restricted chat is revocable and cannot open delegated or administrative sessions", async () => {
  let chat = true;
  const auth = identities({ company, url: "https://test.invalid", key: "public" }, async input => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/user"))
      return Response.json({ id, email: "member@example.org", email_confirmed_at: "today" });
    if (path.endsWith("/workspace_access")) return Response.json([]);
    assert.equal(path, "/rest/v1/rpc/restricted_workspace_access");
    return Response.json([{ user_id: id, company_id: company, chat }]);
  });
  const sid = await auth.open("sample", company);
  assert.ok(sid);
  assert.equal(await auth.open("sample", company, true), undefined);
  assert.equal(await auth.canManageCatalog(sid), false);
  assert.equal(await auth.surfaceEnabled(sid, true), false);
  assert.equal((await auth.credential(id)).restricted, true);
  chat = false;
  await assert.rejects(auth.credential(id));
  assert.equal(await auth.verify(sid), undefined);
});
