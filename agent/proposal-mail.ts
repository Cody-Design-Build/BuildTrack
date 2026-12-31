import { createHash } from "node:crypto";
import { httpsOrigin } from "./installation.ts";

export class ProposalMailError extends Error {}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// All lookups use the same member's read-only BuildTrack tools. Never accept an
// address, a file URL, or an attachment supplied by the model.
export async function proposalMail(
  app: string,
  credential: () => Promise<{ company: string }>,
  budgetId: string,
  read: (input: {
    source: "buildtrack";
    tool: string;
    params: string;
  }) => Promise<string>,
) {
  const { company } = await credential();
  async function call(tool: string, args: Record<string, unknown>) {
    const reply = JSON.parse(
      await read({ source: "buildtrack", tool, params: JSON.stringify(args) }),
    );
    if (reply.error || typeof reply.content?.[0]?.text !== "string")
      throw new ProposalMailError(
        "Could not load proposal details from BuildTrack.",
      );
    const data: unknown = JSON.parse(reply.content[0].text);
    if (!record(data))
      throw new ProposalMailError("Unexpected BuildTrack response.");
    return data;
  }
  async function list(collection: string, where: Record<string, string>) {
    const { records, total } = await call("list_records", {
      collection,
      where,
      limit: 20,
    });
    if (
      !Array.isArray(records) ||
      records.length !== total ||
      !records.every(record)
    )
      throw new ProposalMailError(
        "Check the job customer list before emailing this proposal.",
      );
    return records;
  }
  const budget = await call("get_record", {
    collection: "budgets",
    id: budgetId,
  });
  if (
    budget.kind !== "Proposal" ||
    budget.id !== budgetId ||
    typeof budget.jobId !== "string" ||
    !budget.jobId ||
    typeof budget.number !== "string"
  )
    throw new ProposalMailError("Choose a saved proposal.");
  const links = await list("jobLinks", {
    jobId: budget.jobId,
    role: "Customer",
  });
  const ids = new Set(
    links.map(({ partyId }) => {
      if (typeof partyId !== "string" || !partyId)
        throw new ProposalMailError("Invalid customer link.");
      return partyId;
    }),
  );
  if (
    !ids.size ||
    ids.size > 20 ||
    (budget.partyId &&
      (typeof budget.partyId !== "string" || !ids.has(budget.partyId)))
  )
    throw new ProposalMailError(
      "Check the proposal addressee and job customers before emailing.",
    );
  const emails = new Map<string, string>();
  for (const id of ids) {
    const [people, accounts] = await Promise.all(
      ["people", "accounts"].map((c) => list(c, { id })),
    );
    const parties = [...people, ...accounts];
    const email = parties[0]?.email;
    if (
      parties.length !== 1 ||
      typeof email !== "string" ||
      email.trim().length > 254 ||
      !/^[A-Za-z0-9_.%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email.trim())
    )
      throw new ProposalMailError(
        "Check each job customer has one valid email address.",
      );
    if (!emails.has(email.trim().toLowerCase()))
      emails.set(email.trim().toLowerCase(), email.trim());
  }
  const { url, sha256, bytes, warnings } = await call("download_pdf", {
    kind: "proposal",
    document: budgetId,
  });
  if (warnings !== undefined && (!Array.isArray(warnings) || warnings.length))
    throw new ProposalMailError(
      "Proposal PDF is incomplete. Check the saved packet.",
    );
  if (
    typeof sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(sha256) ||
    typeof url !== "string" ||
    typeof bytes !== "number" ||
    !Number.isInteger(bytes) ||
    bytes < 5 ||
    bytes > 8 * 1024 * 1024
  )
    throw new ProposalMailError("Expected a proposal PDF of at most 8 MiB.");
  const signed = new URL(url);
  const storage = httpsOrigin(process.env.BUILDTRACK_SUPABASE_URL ?? app);
  if (
    signed.origin !== storage ||
    signed.pathname !==
      "/storage/v1/object/sign/files/" + company + "/pdf-" + sha256 ||
    !signed.searchParams.has("token") ||
    signed.username ||
    signed.password
  )
    throw new ProposalMailError("Unexpected proposal PDF location.");
  const response = await fetch(signed, {
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok || !response.body)
    throw new ProposalMailError("Unable to download the proposal PDF.");
  const pdf = Buffer.alloc(bytes);
  let offset = 0;
  for await (const chunk of response.body) {
    if (offset + chunk.length > bytes)
      throw new ProposalMailError("Unexpected proposal PDF size.");
    pdf.set(chunk, offset);
    offset += chunk.length;
  }
  if (
    offset !== bytes ||
    pdf.toString("ascii", 0, 5) !== "%PDF-" ||
    createHash("sha256").update(pdf).digest("hex") !== sha256
  )
    throw new ProposalMailError("Unable to verify the proposal PDF.");
  const number = budget.number.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 100);
  return {
    jobId: budget.jobId,
    to: [...emails.values()],
    filename: "Proposal " + number + ".pdf",
    pdf: pdf.toString("base64"),
    sha256,
    url,
  };
}
