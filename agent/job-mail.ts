import { DatabaseSync } from "node:sqlite";

type Scope = { company: string; member: string; connection: string };
export function jobMail(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE IF NOT EXISTS proposal_threads(
    company TEXT NOT NULL, member TEXT NOT NULL, connection TEXT NOT NULL,
    job TEXT NOT NULL, budget TEXT NOT NULL, thread TEXT NOT NULL,
    UNIQUE(company,member,connection,job,budget,thread))`);
  const insert = db.prepare(
    "INSERT OR IGNORE INTO proposal_threads VALUES(?,?,?,?,?,?)",
  );
  const select = db.prepare(`SELECT budget, thread FROM proposal_threads
    WHERE company=? AND member=? AND connection=? AND job=? AND (? IS NULL OR budget=?)
    ORDER BY rowid DESC LIMIT 25`);
  return {
    save(
      { company, member, connection }: Scope,
      job: string,
      budget: string,
      thread: string,
    ) {
      insert.run(company, member, connection, job, budget, thread);
    },
    list({ company, member, connection }: Scope, job: string, budget?: string) {
      return select
        .all(company, member, connection, job, budget ?? null, budget ?? null)
        .map((row) => ({ budgetId: row.budget, threadId: row.thread }));
    },
    close: () => db.close(),
  };
}

export type JobMail = ReturnType<typeof jobMail>;

// Job fields are data, never Gmail operators.
export function jobQuery(name: string, address: string, number: string) {
  const terms = [name, address.split(",")[0], number]
    .map((s) =>
      s
        .replace(/[^\p{L}\p{N} .'-]/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 100),
    )
    .filter((s) => (s.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 4);
  return terms.length
    ? "{" + [...new Set(terms)].map((t) => '"' + t + '"').join(" ") + "}"
    : "";
}

export const jobMailTool = {
  name: "job_mail",
  description:
    "Find private Gmail thread IDs for a job. Verified proposal sends and unverified search candidates are separate. Read relevant threads with gmail_read_thread.",
  inputSchema: {
    type: "object" as const,
    required: ["jobId"],
    additionalProperties: false,
    properties: { jobId: { type: "string" }, budgetId: { type: "string" } },
  },
};

type Fields = Record<string, unknown>;
function object(value: unknown): value is Fields {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export async function findJobMail(
  store: JobMail,
  scope: Scope,
  args: Fields,
  read: (collection: string, id: string) => Promise<unknown>,
  search: (query: string) => Promise<unknown>,
) {
  const { jobId, budgetId } = args;
  if (
    typeof jobId !== "string" ||
    !jobId ||
    (budgetId !== undefined && (typeof budgetId !== "string" || !budgetId)) ||
    Object.keys(args).some((key) => key !== "jobId" && key !== "budgetId")
  )
    throw Error("Invalid job lookup");
  const job = await read("jobs", jobId);
  if (!object(job) || job.id !== jobId) throw Error("Job unavailable");
  let number = "";
  if (budgetId) {
    const budget = await read("budgets", budgetId);
    if (!object(budget) || budget.id !== budgetId || budget.jobId !== jobId)
      throw Error("Document unavailable");
    if (typeof budget.number === "string") number = budget.number;
  }
  const linked = store.list(scope, jobId, budgetId);
  const query = jobQuery(
    typeof job.name === "string" ? job.name : "",
    typeof job.address === "string" ? job.address : "",
    number,
  );
  const known = new Set(linked.map((row) => row.threadId));
  const candidates = new Set<string>();
  if (!query) return { linked, search: "No specific search terms" };
  try {
    const response = await search(query);
    if (
      !object(response) ||
      (response.messages !== undefined && !Array.isArray(response.messages))
    )
      throw Error();
    for (const item of response.messages ?? []) {
      if (
        object(item) &&
        typeof item.threadId === "string" &&
        /^[A-Za-z0-9_-]{1,512}$/.test(item.threadId) &&
        !known.has(item.threadId)
      )
        candidates.add(item.threadId);
    }
    return {
      linked,
      query,
      unverifiedThreadIds: [...candidates].slice(0, 10),
      more:
        !!response.nextPageToken ||
        candidates.size > 10 ||
        linked.length === 25,
    };
  } catch {
    return {
      linked,
      search: "Unavailable. Do not infer absence of correspondence.",
    };
  }
}
