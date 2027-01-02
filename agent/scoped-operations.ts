// The supervisor chooses a fixed operation. No worker-supplied RPC, caller,
// approval flag, credentials, URL or arbitrary patch is forwarded.
const catalog = {
  create_record: "collection, value (name, first name or note body). jobs (Lead), accounts (Other), people (optional lastName), costCodes (number required), or supply jobId for tasks, projects, notes, scheduleEntries (also start and end YYYY-MM-DD)",
  edit_record: "collection, id, revision from list_records, field, value (text). name for accounts, projects, scheduleEntries, costCodes, draft packages or draft budgetLines; accounts trade/phone; people firstName/lastName/phone; team/memberships title; jobLinks/projectLinks role; notes/abouts body; expenses description; bids notes; draft bidPackages title; orders/selections title/notes; libraryFiles alias",
  list_records: "collection; optional id, search, after, jobId. Up to 25 rows. Collections: jobs.financials, budgets, budgetLines, bills, invoices, payments, expenses, costCodes, accounts, people, team, jobLinks, projectLinks, memberships, notes, abouts, activity, scheduleEntries, projects, bids, bidPackages, selections, orders, packages, packageParts, libraryFiles, documentBundles, bundleFiles",
  preview_financial: "collection (budgets, bills or invoices), id, revision. Calculate approval, issue or open balance before a change",
  bank_register: "optional cursor from previous page. Read-only configured register, no coding or transfers",
  edit_draft: "collection (budgets, bills or invoices), id, revision, field (title or notes), value (text)",
  set_projected_cost: "id, revision from jobs.financials, value (number)",
  approve_budget: "id, revision, signedBy, date YYYY-MM-DD, amount and contractTotal in dollars. Only record an existing signature",
  issue_invoice: "id, revision, amount in dollars. Locks the invoice as Sent. No email is delivered",
  record_payment: "collection (bills or invoices), id, revision, balance, amount in dollars, date YYYY-MM-DD, method, reference. Record existing payment only",
  list_collections: "No arguments. Lists authorized custom collection IDs, ordered field definitions, choices and accessible link targets",
  list_rows: "collection UUID, optional search and after. Up to 10 rows",
  create_row: "collection UUID, cells (strings in field order, ISO dates and verified IDs for links)",
  update_row: "collection UUID, id, revision (integer), cells (all fields in order)",
  delete_row: "collection UUID, id, revision (integer). Permanent",
};
export const operations = Object.entries(catalog).map(([name,params]) => ({
  name, params, kind:"operations", edit:!name.startsWith("list_") && name!=="bank_register" && name!=="preview_financial",
}));

export function operationArgs(tool:string, args:Record<string,unknown>) {
  const fields: Record<string,string> = {
    create_record:"collection value jobId? lastName? start? end? number?",
    edit_record:"collection id revision field value",
    preview_financial:"collection id revision", list_records:"collection id? search? after? jobId?", bank_register:"cursor?",
    edit_draft:"collection id revision field value", set_projected_cost:"id revision value",
    approve_budget:"id revision signedBy date amount contractTotal", issue_invoice:"id revision amount",
    record_payment:"collection id revision balance amount date method reference",
    list_collections:"", list_rows:"collection search? after?", create_row:"collection cells",
    update_row:"collection id revision cells", delete_row:"collection id revision",
  };
  const keys=fields[tool].split(" ").filter(Boolean);
  if (Object.keys(args).some(key=>!keys.includes(key)&&!keys.includes(key+"?")))
    throw Error("Unexpected field");
  for (const spec of keys) {
    const key=spec.replace(/\?$/,"");
    if (spec.endsWith("?")&&!Object.hasOwn(args,key)) continue;
    const value=args[key];
    const valid=key==="cells" ? Array.isArray(value)&&value.every(v=>typeof v==="string") :
      key==="revision"&&tool.endsWith("_row") ? Number.isSafeInteger(value) :
      ["balance","amount","contractTotal"].includes(key)||key==="value"&&tool==="set_projected_cost"
        ? Number.isFinite(value) : typeof value==="string";
    if (!valid) throw Error("Invalid "+key);
  }
  const collection=({approve_budget:"budgets",issue_invoice:"invoices",set_projected_cost:"jobs.financials"} as Record<string,string>)[tool];
  return collection ? {...args,collection} : args;
}

// Fetch only through the installation's configured register, never its importer.
export async function registerPage(origin: string, token: string, company: string,
  cursor: unknown, checkAgain: () => Promise<boolean>, send: typeof fetch = fetch) {
  const response = await send(origin + "/api/connections", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "banking", company, cursor }),
  });
  if (!response.ok) throw Error("Banking unavailable");
  const page = await response.json();
  if (page.access !== "reader" || !Array.isArray(page.items) || !(await checkAgain()))
    throw Error("Banking unavailable");
  const items = page.items.map((entry: Record<string, unknown>) =>
    Object.fromEntries(["date","bank","account","merchant","description","pending","amount","currency"]
      .filter(key => ["string","boolean"].includes(typeof entry[key]))
      .map(key => [key, entry[key]])));
  return { items, next: typeof page.next === "string" ? page.next : null };
}
