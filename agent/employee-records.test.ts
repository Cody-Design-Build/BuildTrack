import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/client";
import { employeeRecords } from "./employee-records.ts";
import { recordKey } from "./buildtrack.ts";

test("only allowed read calls and job-scoped fields reach a session", async (t) => {
  const email = "demo@example.invalid";
  const fixture: Record<string, unknown[]> = {
    jobs: [
      { id: "a", name: "77 Exampleton" },
      { id: "b", name: "Other" },
    ],
    accounts: [
      {
        id: "owner",
        name: "Example customer",
        types: ["Customer"],
        taxId: "sensitive",
      },
    ],
    people: [{ id: "person", firstName: "Jane", lastName: "Doe" }],
    jobLinks: [
      { jobId: "a", partyId: "owner", role: "Customer" },
      { jobId: "a", partyId: "person", role: "Decision Maker" },
      { jobId: "b", partyId: "person", role: "Other" },
    ],
    budgets: [
      {
        id: "paint",
        jobId: "a",
        kind: "Proposal",
        number: "1-2",
        title: "Paint",
      },
      {
        id: "one",
        jobId: "a",
        title: "Doors",
        kind: "Change Order",
        number: "3",
      },
    ],
    tasks: [{ jobId: "b", name: "unrelated" }],
    bills: [],
  };
  t.mock.method(Client.prototype, "connect", async () => {});
  t.mock.method(Client.prototype, "close", async () => {});
  let briefId = "a";
  const calls: string[] = [];
  t.mock.method(
    Client.prototype,
    "callTool",
    async ({
      name,
      arguments: args,
    }: {
      name: string;
      arguments: { collection: string };
    }) => {
      calls.push(name);
      if (name === "company_overview")
        return {
          structuredContent: {
            actingFor: { email },
            jobs: fixture.jobs,
            records: { budgets: 1 },
          },
        };
      if (name === "brief") {
        assert.deepEqual(args, {
          about: { collection: "jobs", id: "a" },
          contextOnly: true,
        });
        return {
          structuredContent: {
            record: { collection: "jobs", id: briefId },
            context: {
              summary: "Hall only",
              notes: [{ body: "Reduce paint scope" }],
            },
            money: "sensitive",
          },
        };
      }
      if (name === "job_budgets")
        return { structuredContent: { budgets: [{ title: "Doors" }] } };
      assert.equal(name, "list_records");
      const records = fixture[args.collection];
      return {
        structuredContent: {
          records,
          total: records.length,
          offset: 0,
          collection: args.collection,
        },
      };
    },
  );
  const c = employeeRecords(
    "https://app.example.org",
    "employee",
    async () => ({
      company: "demo",
      email,
      token: "test",
    }),
  );
  const data = await c.directory();
  const job = data.records.find((r) => r.name === "77 Exampleton")!;
  assert.deepEqual(data.records.find((r) => r.kind === "change")?.related, [
    job.id,
  ]);
  assert.deepEqual(data.records.find((r) => r.kind === "proposal")?.related, [
    job.id,
  ]);
  const facts = await c.job(job.id);
  assert.deepEqual(facts.contacts, [
    { role: "Customer", name: "Example customer" },
    { role: "Decision Maker", name: "Jane Doe" },
  ]);
  assert.deepEqual(facts.context, {
    summary: "Hall only",
    notes: [{ body: "Reduce paint scope" }],
  });
  briefId = "b";
  assert.equal((await c.job(job.id)).context, null);
  assert.doesNotMatch(JSON.stringify(facts), /sensitive|unrelated/);
  await assert.rejects(c.job(recordKey("other", "jobs", "a")));
  assert.ok(
    calls.every((n) =>
      ["company_overview", "job_budgets", "brief", "list_records"].includes(n),
    ),
  );
});

test("restricted chat never starts a full company directory request", async () => {
  const records = employeeRecords("https://example.invalid", "member", async () => ({
    restricted: true, company: "company", email: "member@example.invalid", token: "sample",
  }));
  await assert.rejects(records.directory(), /Company directory unavailable/);
  await assert.rejects(records.brief("job"), /Company directory unavailable/);
  await assert.rejects(records.job("job"), /Company directory unavailable/);
});
