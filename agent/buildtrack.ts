import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

export type Choice = {
  address?: string;
  number?: string;
  title?: string;
  id: string;
  kind: "job" | "vendor" | "customer" | "change" | "proposal";
  name: string;
  related?: string[];
};
type Directory = { status: "demo" | "live" | "unavailable"; records: Choice[] };
const examples: Choice[] = [
  {
    id: "demo-job-1",
    kind: "job",
    name: "Cedar House",
    related: ["demo-vendor-1", "demo-customer-1"],
  },
  {
    id: "demo-job-2",
    kind: "job",
    name: "Maple Addition",
    related: ["demo-vendor-1"],
  },
  {
    id: "demo-vendor-1",
    kind: "vendor",
    name: "Pine Electric",
    related: ["demo-job-1", "demo-job-2"],
  },
  {
    id: "demo-customer-1",
    kind: "customer",
    name: "Rowan Lee",
    related: ["demo-job-1"],
  },
  {
    id: "demo-order-1",
    kind: "change",
    name: "CO 12-1 Doors · Cedar House",
    related: ["demo-job-1"],
    number: "12-1",
    title: "Doors",
  },
  {
    id: "demo-order-2",
    kind: "change",
    name: "CO 12-2 Lighting · Cedar House",
    related: ["demo-job-1"],
    number: "12-2",
    title: "Lighting",
  },
  {
    id: "demo-proposal-1",
    kind: "proposal",
    name: "Proposal 12-3 Paint · Cedar House",
    related: ["demo-job-1"],
    number: "12-3",
    title: "Paint",
  },
];
const notes = [
  "Confirm the entry opening against the current architectural sheet before framing.",
  "The kitchen lighting layout is awaiting an updated plan.",
  "Electrical subcontractor on Cedar House and Maple Addition.",
  "Customer for Cedar House. The entry finish selection is pending.",
  "Check the door schedule before ordering.",
  "Lighting choices are pending.",
  "The owner asked for a smaller paint scope.",
];
const execute = promisify(execFile);
function row(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error();
  return input as Record<string, unknown>;
}
function field(value: unknown, max = 256) {
  if (typeof value !== "string" || !value.trim()) throw Error();
  return value.trim().slice(0, max);
}
function key(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 512 ||
    value.trim() !== value ||
    !value
  )
    throw Error();
  return value;
}

async function profile(id: string) {
  const root = process.env.BUILDTRACK_PROFILES ?? "";
  if (
    !root ||
    !isAbsolute(root) ||
    !(
      id === "personal" ||
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)
    )
  )
    throw Error();
  const home = join(root, id);
  const path = join(home, "binding.json");
  if ((await realpath(home)) !== home || (await realpath(path)) !== path)
    throw Error();
  const raw = await readFile(path, "utf8");
  const binding = row(JSON.parse(raw));
  const company = key(binding.companyId);
  async function call(...args: string[]): Promise<unknown> {
    const { stdout } = await execute(join(root, "bin/buildtrack"), args, {
      cwd: home,
      env: { HOME: home, XDG_CONFIG_HOME: home, PATH: process.env.PATH },
      timeout: 20000,
      killSignal: "SIGKILL",
      maxBuffer: 16 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  }
  async function verify() {
    const who = row(await call("whoami", "--json"));
    if (
      key(row(who.person).email).toLowerCase() !==
        key(binding.email).toLowerCase() ||
      key(who.company) !== key(binding.company) ||
      key(who.url) !== key(binding.url) ||
      (await readFile(path, "utf8")) !== raw
    )
      throw Error();
  }
  await verify();
  return { company, call, verify };
}

export function recordKey(
  company: string,
  collection: string,
  original: string,
) {
  return createHash("sha256")
    .update(JSON.stringify([company, collection, original]))
    .digest("hex");
}
async function load(id: string, source: typeof profile) {
  const binding = await source(id);
  const { company, call, verify } = binding;
  async function get(collection: string) {
    const data = await call("get", collection, "--json");
    if (!Array.isArray(data)) throw Error();
    return data.map(row);
  }
  const [jobs, accounts, links] = await Promise.all(
    ["jobs", "accounts", "jobLinks"].map(get),
  );
  const records: Choice[] = [];
  const refs = new Map<string, { collection: string; id: string }>();
  const byJob = new Map<string, Choice>(),
    byAccount = new Map<string, Choice>();
  function add(item: Record<string, unknown>, kind: Choice["kind"]) {
    const collection =
      kind === "job"
        ? "jobs"
        : kind === "change" || kind === "proposal"
          ? "budgets"
          : "accounts";
    const original = key(item.id);
    const token = recordKey(company, collection, original);
    if (refs.has(token)) throw Error();
    const choice: Choice = {
      id: token,
      kind,
      name: field(item.name),
      ...(kind === "job" && typeof item.address === "string"
        ? { address: item.address }
        : {}),
      related: [],
    };
    refs.set(token, { collection, id: original });
    records.push(choice);
    if (kind !== "change" && kind !== "proposal")
      (kind === "job" ? byJob : byAccount).set(original, choice);
    return choice;
  }
  for (const job of jobs) add(job, "job");
  for (const account of accounts) {
    if (!Array.isArray(account.types)) continue;
    const types = account.types.map((t) => key(t).toLowerCase());
    if (types.includes("customer")) add(account, "customer");
    else if (
      types.some((t) => ["vendor", "subcontractor", "supplier"].includes(t))
    )
      add(account, "vendor");
  }
  for (const link of links) {
    const job = byJob.get(key(link.jobId)),
      account = byAccount.get(key(link.partyId));
    if (job && account && !job.related?.includes(account.id)) {
      job.related?.push(account.id);
      account.related?.push(job.id);
    }
  }
  if ("changeOrders" in binding && binding.changeOrders) {
    for (const b of await get("budgets")) {
      if (
        (b.kind !== "Change Order" && b.kind !== "Proposal") ||
        typeof b.jobId !== "string"
      )
        continue;
      const job = byJob.get(b.jobId);
      if (!job) continue;
      const number = String(b.number ?? ""),
        title = String(b.title ?? "");
      const choice = add(
        {
          id: b.id,
          name:
            (b.kind === "Proposal" ? "Proposal " : "CO ") +
            number +
            " " +
            title +
            " · " +
            job.name,
        },
        b.kind === "Proposal" ? "proposal" : "change",
      );
      Object.assign(choice, { number, title, related: [job.id] });
    }
  }
  return { records, refs, call, verify };
}

export function connector(
  id: string,
  offline: boolean,
  source: typeof profile = profile,
) {
  return {
    async directory(): Promise<Directory> {
      if (offline)
        return { status: "demo", records: structuredClone(examples) };
      try {
        const { records, verify } = await load(id, source);
        await verify();
        return { status: "live", records };
      } catch {
        return { status: "unavailable", records: [] };
      }
    },
    async job(recordId: string): Promise<Record<string, unknown>> {
      if (offline) {
        const job = examples.find((x) => x.id === recordId && x.kind === "job");
        if (!job) throw Error();
        return {
          contacts: examples
            .filter((x) => x.kind === "customer" && job.related?.includes(x.id))
            .map((x) => x.name),
        };
      }
      throw Error("No employee job reader");
    },
    async brief(recordId: string): Promise<{ text: string }> {
      try {
        if (offline) {
          const index = examples.findIndex((r) => r.id === recordId);
          if (index < 0) throw Error();
          return {
            text:
              examples[index].name +
              " · Demo · " +
              recordId +
              "\nRetrieved " +
              new Date().toISOString() +
              "\n" +
              notes[index],
          };
        }
        const { refs, call, verify } = await load(id, source);
        const about = refs.get(recordId);
        if (!about) throw Error();
        const data = row(
          await call(
            "call",
            "brief",
            "--json",
            JSON.stringify({ about, contextOnly: true }),
          ),
        );
        await verify();
        const record = row(data.record);
        if (record.collection !== about.collection || record.id !== about.id)
          throw Error();
        const brief = data.context ? row(data.context) : data;
        const body =
          brief.summary ?? (data.about ? row(data.about).body : null);
        const entries = Array.isArray(brief.notes)
          ? brief.notes.slice(0, 5).map(row)
          : Array.isArray(data.log)
            ? data.log
                .map(row)
                .filter((item) => item.type === "note")
                .slice(0, 3)
            : [];
        return {
          text: [
            field(record.label) + " · " + about.id,
            "Retrieved " + new Date().toISOString(),
            typeof body === "string" && body.trim()
              ? body.slice(0, 1200)
              : "No summary",
            ...(Array.isArray(brief.openDecisions)
              ? brief.openDecisions
                  .slice(0, 3)
                  .map(
                    (item) =>
                      "Proposed (unconfirmed): " + field(row(item).body, 350),
                  )
              : []),
            ...entries.map(
              (n) =>
                field(n.date) +
                " · " +
                field(n.by) +
                (n.decision ? " · " + field(row(n.decision).status) : "") +
                " — " +
                field(n.body, 500),
            ),
            ...(brief.more ? ["More entries in the record log."] : []),
          ].join("\n"),
        };
      } catch {
        throw Error("BuildTrack record unavailable.");
      }
    },
  };
}
