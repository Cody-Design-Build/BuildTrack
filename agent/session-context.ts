import type { Choice } from "./buildtrack.ts";

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
export function resolveSession(
  records: Choice[],
  saved: string[],
  text: string,
  pending: string[] = [],
) {
  const input = " " + words(text) + " ";
  const has = (s: string) => !!words(s) && input.includes(" " + words(s) + " ");
  const linked = records.filter((r) => saved.includes(r.id));
  const ids = linked.map((r) => r.id);
  const jobs = records.filter((r) => r.kind === "job");
  const result = (choices: Choice[] = [], focus?: string) => ({
    ids,
    ask: choices.map((r) => r.name),
    pending: choices.map((r) => r.id),
    focus,
  });
  if (
    /\b(?:do not|don't|never|avoid|unlink|remove|ignore|except|not)\b/i.test(
      text,
    )
  )
    return result();
  const candidates = pending.map((id) => records.find((r) => r.id === id));
  const ordinal =
    /^(?:the )?(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)(?: one)?$/.exec(
      words(text),
    );
  const position = ordinal
    ? [
        "first",
        "second",
        "third",
        "fourth",
        "fifth",
        "1st",
        "2nd",
        "3rd",
        "4th",
        "5th",
      ].indexOf(ordinal[1]) % 5
    : -1;
  const picked = candidates[position];
  const exact = jobs.filter((j) => words(j.name).length >= 4 && has(j.name));
  let matches =
    picked?.kind === "job"
      ? [picked]
      : exact.length
        ? exact
        : jobs.filter((j) =>
            [j.name, j.address || ""].some((value) => {
              const parts = words(value).split(" ");
              return (
                parts.length >= 2 &&
                has(parts.slice(0, 2).join(" ")) &&
                (/^\d/.test(parts[0]) ||
                  /\b(job|project|working on)\b/i.test(text))
              );
            }),
          );
  if (!matches.length) {
    const hints = [
      ...input.matchAll(/ (\p{L}{4,}) (?=(?:job|project) )/gu),
      ...input.matchAll(
        / (?:job|project|work on|working on) (?:the )?(\p{L}{4,})(?= )/gu,
      ),
    ]
      .map((m) => m[1])
      .filter(
        (word) =>
          !/^(this|that|what|which|your|other|next|last|current|about|with|from|show|find|link|open|name|address|status|details|budget|tasks|house|street|remodel|addition|project)$/.test(
            word,
          ),
      );
    if (hints.length) {
      matches = jobs.filter((j) =>
        words(j.name + " " + (j.address ?? ""))
          .split(" ")
          .some((word) => hints.includes(word)),
      );
    }
  }
  const current = linked.filter((r) => r.kind === "job");
  if (matches.length > 1) return result(matches);
  const job = matches[0] ?? (current.length === 1 ? current[0] : undefined);
  if (!job) return result(current);
  if (!ids.includes(job.id)) ids.push(job.id);
  const orders = records.filter(
    (r) => r.kind === "change" && r.related?.includes(job.id),
  );
  const mentioned = /\b(change\s*order|co)\b/i.test(text);
  const selected = orders.filter(
    (r) =>
      r === picked ||
      (r.number &&
        has(r.number) &&
        (has("change order " + r.number) ||
          has("change order number " + r.number) ||
          has("co " + r.number) ||
          words(text) === words(r.number) ||
          (pending.includes(r.id) && !matches.length))) ||
      (r.title &&
        words(r.title).length >= 4 &&
        has(r.title) &&
        (mentioned ||
          words(text) === words(r.title) ||
          pending.includes(r.id))),
  );
  if (
    !selected.length &&
    orders.length === 1 &&
    /\b(?:this|the) change order[.!?]?$/i.test(text.trim())
  ) {
    selected.push(orders[0]);
  }
  if (selected.length === 1 && !ids.includes(selected[0].id))
    ids.push(selected[0].id);
  else if (
    selected.length > 1 ||
    (mentioned && !selected.length && !orders.some((r) => ids.includes(r.id)))
  )
    return result(selected.length ? selected : orders, job.id);
  return result([], job.id);
}
// Selection is a hint for this message only. Reading the definition still needs review.
export function activeView(value: unknown) {
  if (!value || typeof value !== "object" || !("id" in value)) return;
  const { id } = value;
  if (typeof id !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) return;
  const page = "page" in value ? value.page : undefined;
  if (page === undefined) return { id };
  if (typeof page === "string" && /^[a-z0-9-]{1,60}$/.test(page)) return { id, page };
}

export type SessionRead = {
  rename?: (id: string, title: string) => Promise<string>;
  turn?: string;
  delegated?: boolean;
  surfaceEnabled?: boolean;
  design?: { screens: { to: string; label: string }[]; [key: string]: unknown };
  activeView?: ReturnType<typeof activeView>;
  permission?: "automatic" | "read-only" | "ask";
  page?: { label: string; scope: string; rows: string[] };
  jobs: {
    name: string;
    details: Record<string, unknown> | null;
    linkedOrders: string[];
    linkedProposals?: string[];
  }[];
  ask: string[];
};

// Derive a short label once, without sending a second request to the model.
export function sessionTitle(text: string, page?: string) {
  const first = text.trim().split(/\n|[.!?](?=\s|$)/, 1)[0].trim();
  const topic = first.replace(/^(?:(?:please|can you|could you|would you|help me|go ahead and|i need (?:you )?to|let['’]s)\s+)+/i, "") || first;
  const label = page?.replace(/^(Surface|Base)\s*·\s*/i, "").trim();
  const subject = label && !label.startsWith("/") && /^(edit|review|update|check|summarize|explain) (this|the current)( (page|document|proposal|record|job|invoice|estimate))?$/i.test(topic)
    ? topic.split(" ")[0] + " " + label
    : topic;
  const words = subject.split(/\s+/).slice(0, 7);
  while (words.length > 1 && (words.join(" ").length > 48 || /^(and|or|for|to|the|a|an|with|of|in|on|at|·|—|-)$/i.test(words.at(-1)!)))
    words.pop();
  const title = Array.from(words.join(" ")).slice(0, 48).join("").replace(/[,;:]+$/, "");
  return title ? title[0].toUpperCase() + title.slice(1) : "New session";
}

// Compact, untrusted display context for the current input only. Never inline rows or editor content.
export function viewHint(linked: SessionRead) {
  if (linked.delegated) return;
  const personal = linked.surfaceEnabled ? activeView(linked.activeView) : undefined;
  const fields: Record<string, string> = {};
  try {
    const scope = JSON.parse(linked.page?.scope ?? "{}");
    const view = scope?.view;
    for (const key of ["source", "search", "query", "status", "jobId", "assignedTo", "due", "groupBy", "sort", "view", "closedFilter"]) {
      const value = view?.[key];
      if (typeof value === "string" && value.length <= 160) fields[key] = value;
    }
    if (typeof scope?.search === "string" && scope.search.length <= 160) fields.search = scope.search;
  } catch {
    // Malformed optional evidence should never block a message.
  }
  const destinations = linked.surfaceEnabled ? linked.design?.screens.map(item => item.to) : undefined;
  if (destinations?.length) return { personal, fields, destinations };
  if (personal || Object.keys(fields).length) return { personal, fields };
}
