import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { connector, recordKey } from "./buildtrack.ts";

type Credential = { restricted?: boolean; company: string; email: string; token: string };
export function employeeRecords(
  appOrigin: string,
  id: string,
  credential: (id: string) => Promise<Credential>,
) {
  async function read<T>(
    run: (
      source: ReturnType<typeof connector>,
      job: (key: string) => Promise<Record<string, unknown>>,
    ) => Promise<T>,
  ) {
    const session = await credential(id);
    if (session.restricted) throw Error("Company directory unavailable");
    const { token, email, company } = session;
    const endpoint = new URL("/mcp", appOrigin);
    const client = new Client(
      { name: "cdb-workspace", version: "1" },
      { versionNegotiation: { mode: "auto" } },
    );
    const transport = new StreamableHTTPClientTransport(endpoint, {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (new URL(request.url).origin !== endpoint.origin) throw Error();
        request.headers.set("authorization", "Bearer " + token);
        request.headers.set("x-buildtrack-company", company);
        if (endpoint.pathname === "/mcp")
          request.headers.set("x-buildtrack-mode", "direct");
        return fetch(request, {
          redirect: "error",
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]),
        });
      },
    });
    try {
      await client.connect(transport);
      async function tool(name: string, args: Record<string, unknown>) {
        const result = await client.callTool({ name, arguments: args });
        if (result.isError || !result.structuredContent) throw Error();
        return result.structuredContent as Record<string, unknown>;
      }
      const overview = await tool("company_overview", {});
      if (
        (overview.actingFor as { email?: string })?.email?.toLowerCase() !==
        email.toLowerCase()
      )
        throw Error();
      async function list(name: string, where?: Record<string, string>) {
        const rows: Record<string, unknown>[] = [];
        do {
          const page = await tool("list_records", {
            collection: name,
            where,
            offset: rows.length,
            limit: 200,
          });
          if (
            page.collection !== name ||
            !Array.isArray(page.records) ||
            typeof page.total !== "number" ||
            page.offset !== rows.length
          )
            throw Error();
          rows.push(...page.records);
          if (rows.length >= page.total) return rows;
          if (!page.records.length) throw Error();
        } while (rows.length < 100000);
        throw Error();
      }
      async function jobData(key: string) {
        if (!Array.isArray(overview.jobs)) throw Error();
        const job = overview.jobs.find(
          (j) =>
            typeof j?.id === "string" &&
            recordKey(company, "jobs", j.id) === key,
        );
        if (!job) throw Error();
        const jobId = job.id;
        const [parties, people, accounts, budgets, tasks, bills, brief] =
          await Promise.all([
            list("jobLinks", { jobId }),
            list("people"),
            list("accounts"),
            tool("job_budgets", { jobId }).catch(() => null),
            list("tasks", { jobId }).catch(() => null),
            list("bills", { jobId }).catch(() => null),
            tool("brief", {
              about: { collection: "jobs", id: jobId },
              contextOnly: true,
            }).catch(() => null),
          ]);
        const names = new Map([
          ...people.map(
            (r) =>
              [
                r.id,
                [r.firstName, r.lastName].filter(Boolean).join(" "),
              ] as const,
          ),
          ...accounts.map((r) => [r.id, r.name] as const),
        ]);
        await verify();
        const record = brief?.record;
        const context =
          record &&
          typeof record === "object" &&
          "collection" in record &&
          record.collection === "jobs" &&
          "id" in record &&
          record.id === jobId
            ? (brief?.context ?? null)
            : null;
        return {
          context,
          contacts: parties
            .filter((r) => r.jobId === jobId && names.has(r.partyId))
            .map((r) => ({ role: r.role, name: names.get(r.partyId) })),
          budgets: budgets?.budgets ?? null,
          tasks:
            tasks
              ?.filter((r) => r.jobId === jobId)
              .map(({ name, due, done }) => ({ name, due, done })) ?? null,
          bills:
            bills
              ?.filter((r) => r.jobId === jobId)
              .map(({ number, title, status, due }) => ({
                number,
                title,
                status,
                due,
              })) ?? null,
        };
      }
      async function verify() {
        const latest = await credential(id);
        if (latest.company !== company || latest.email !== email) throw Error();
      }
      const source = connector(id, false, async () => ({
        company,
        verify,
        changeOrders: Object.hasOwn(Object(overview.records), "budgets"),
        async call(action, name, ...rest) {
          if (action === "call" && name === "brief")
            return tool("brief", JSON.parse(rest[1]));
          if (
            action !== "get" ||
            !["jobs", "accounts", "jobLinks", "budgets"].includes(name)
          )
            throw Error();

          return list(name);
        },
      }));
      return await run(source, jobData);
    } finally {
      await client.close().catch(() => {});
    }
  }
  return {
    directory: () => read((source) => source.directory()),
    job: (key: string) => read((_, job) => job(key)),
    brief: (key: string) => read((source) => source.brief(key)),
  };
}
