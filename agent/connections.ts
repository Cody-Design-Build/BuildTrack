import { workspaceEdits } from "./workspace-edits.ts";
import { findJobMail, jobMailTool, type JobMail } from "./job-mail.ts";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { httpsOrigin } from "./installation.ts";
import {
  providerReads,
  reviewExpired,
  type Change,
  type approvals,
} from "./actions.ts";

import {
  mailboxAction,
  composeSchemas,
  emailProposal,
  mailSchema,
} from "./gmail-action.ts";
import { proposalMail, ProposalMailError } from "./proposal-mail.ts";

export type Permission = "ask" | "automatic" | "read-only";

// Only known, reversible edits. Status transitions, payments, deletions,
// external actions and new tools always require review.
const routineJobFields = new Set([
  "jobId", "name", "address", "start", "end", "progress", "reason",
]);
const routine = new Set([
  "create_job",
  "rename_and_create_job",
  "update_budget",
  "add_budget_lines",
  "create_budget",
  "clone_budget",
  "set_payment_schedule",
  "update_invoice",
  "set_invoice_progress",
  "update_bill",
  "update_person",
  "save_schedule_entry",
  "update_task",
  "create_task",
  "update_my_preferences",
]);

// Only operations with a connector-bound preview can enter this path.
const routineWorkspace = new Set([
  "drive_create", "drive_rename", "drive_move", "docs_append", "docs_replace_text",
  "slides_replace_text", "slides_add", "sheets_write", "calendar_create_event",
]);

// Browser-local definitions and edits are reviewed by the member on their device.
// Only control labels can use a remembered permission.
const pageReads = new Set(["controls", "sidebar_list", "sidebar_read"]);
const pageChanges = new Set([
  "click", "fill", "settings",
  "sidebar_create", "sidebar_update", "sidebar_duplicate", "sidebar_undo",
]);

const workspacePreview = "workspace_preview_edit";

type Credential = (id: string) => Promise<{ token: string; company: string }>;
type Ask = ReturnType<typeof approvals>["ask"];

export async function workspaceAction(
  origin: string,
  id: string,
  credential: Credential,
  input: unknown,
  ask?: Ask,
  personal = true,
  permission: Permission = "ask",
  terminal?: (command: string, conversation: string) => Promise<string>,
  mailLinks?: JobMail,
): Promise<string> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("Invalid request");
  const {
    tool,
    params,
    source = "reads",
    conversation = "",
  } = input as Record<string, unknown>;
  if (
    typeof tool !== "string" ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(tool) ||
    typeof params !== "string" ||
    params.length > 8192 ||
    typeof conversation !== "string" ||
    typeof source !== "string"
  )
    throw Error("Invalid request");
  const parsed: unknown = JSON.parse(params);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw Error("Invalid arguments");
  const args = parsed as Record<string, unknown>;
  const app = httpsOrigin(origin);
  const expired = JSON.stringify({
    expired: true,
    next: "Review timed out without a decision. No action taken. Ask the member to retry and approve the review card in the panel.",
  });
  const blocked =
    '{"readOnly":true,"message":"Read only mode prevents changes."}';
  if (
    permission === "read-only" &&
    (source === "provider" || source === "gusto" || (source === "page" && !pageReads.has(tool)))
  )
    return blocked;
  if (source === "terminal") {
    if (permission === "read-only") return blocked;
    const { command } = args;
    if (
      !terminal ||
      !ask ||
      tool !== "run" ||
      typeof command !== "string" ||
      !command.trim() ||
      Object.keys(args).length !== 1 ||
      // Keep the reviewed text legible. Allow tabs and line feeds for scripts.
      /[\p{C}\p{Zl}\p{Zp}]/u.test(command.replace(/[\t\n]/g, ""))
    )
      throw Error("Invalid or unavailable terminal command");
    await credential(id);
    const result = await ask(id, conversation, source, tool, { command });
    if (result === reviewExpired) return expired;
    if (result !== true) return '{"declined":true}';
    await credential(id);
    return JSON.stringify({ output: await terminal(command, conversation) });
  }
  if (source === "page") {
    if (!ask || (!pageReads.has(tool) && !pageChanges.has(tool))) throw Error();
    await credential(id);
    const result = await ask(
      id,
      conversation,
      source,
      tool,
      args,
      permission === "automatic" && !tool.startsWith("sidebar_"),
    );
    await credential(id);
    if (result === reviewExpired) return expired;
    return JSON.stringify(result || { declined: true });
  }
  if (source !== "buildtrack" && !personal) throw Error("Connections disabled");
  if (source === "accounts") {
    if (tool !== "list") throw Error();
    const { token, company } = await credential(id);
    const response = await fetch(app + "/api/connections", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "list", company }),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error();
    const rows = await response.json();
    if (!Array.isArray(rows)) throw Error();
    return JSON.stringify({
      accounts: rows.map(({ id, name, connected, paused, disabled }) => ({
        id,
        name,
        connected,
        paused,
        disabled,
        isolated: id === "gusto",
      })),
      next: "Include [Connections](/settings?section=connections) for the member to authorize or disconnect in chat. Never request credentials.",
    });
  }
  const path =
    source === "buildtrack"
      ? "/mcp"
      : source === "provider"
        ? providerReads.has(tool)
          ? "/api/connections/reads"
          : "/api/connections/mcp"
        : source === "reads"
          ? "/api/connections/reads"
          : source === "gusto"
            ? "/api/connections/gusto"
            : null;
  if (!path) throw Error();
  const endpoint = new URL(path, app);
  const client = new Client(
    { name: "buildtrack-connections", version: "1" },
    { versionNegotiation: { mode: "auto" } },
  );
  let binding = "";
  const key = process.env.BUILDTRACK_GMAIL_REVIEW_KEY;
  const modify = "gmail_modify_message";
  const managed = [
    mailSchema.name,
    modify,
    ...composeSchemas.map((t) => t.name),
  ];
  const workspaceEdit = workspaceEdits.has(tool);
  const reviewKey =
    key &&
    /^[!-~]{32,128}$/.test(key) &&
    (source === "gusto" ||
      (source === "provider" && (workspaceEdit || ["list", "describe", ...managed].includes(tool))))
      ? key
      : undefined;
  if (source === "gusto" && !reviewKey) throw Error("Unavailable");
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (request.url !== endpoint.href) throw Error("Invalid destination");
      const { token, company } = await credential(id);
      if (reviewKey) request.headers.set("x-buildtrack-gmail-review", reviewKey);
      if (binding) request.headers.set("x-buildtrack-connection", binding);
      request.headers.set("Authorization", "Bearer " + token);
      request.headers.set("x-buildtrack-company", company);
      if (endpoint.pathname === "/mcp")
        request.headers.set("x-buildtrack-mode", "direct");
      return fetch(request, {
        redirect: "error",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(40000)]),
      });
    },
  });
  try {
    await client.connect(transport);
    const first = await client.listTools();
    const tools = first.tools;
    let cursor = first.nextCursor;
    const seen = new Set<string>();
    while (cursor) {
      if (seen.has(cursor) || seen.size >= 100)
        throw Error("Invalid tool pagination");
      seen.add(cursor);
      const next = await client.listTools({ cursor });
      tools.push(...next.tools);
      cursor = next.nextCursor;
    }
    const previewBinding = tools.find((t) => t.name === workspacePreview)
      ?._meta?.["buildtrack/connection"];
    for (let i = tools.length - 1; i >= 0; i--) {
      const entry = tools[i];
      // Never mix payroll and general source catalogs, even if an upstream
      // connector accidentally returns a tool on the wrong route.
      if (entry.name.startsWith("gusto_") !== (source === "gusto")) {
        tools.splice(i, 1);
        continue;
      }
      if (source === "gusto") {
        const account = entry._meta?.["buildtrack/connection"];
        if (typeof account !== "string" || !/^[a-f0-9]{32}$/.test(account))
          tools.splice(i, 1);
        continue;
      }
      const marked = entry._meta?.["buildtrack/workspaceEdit"] === true;
      if (
        entry.name !== workspacePreview &&
        !marked &&
        !workspaceEdits.has(entry.name)
      )
        continue;
      if (
        entry.name === workspacePreview ||
        !marked ||
        !workspaceEdits.has(entry.name) ||
        !reviewKey ||
        typeof previewBinding !== "string" ||
        !/^[a-f0-9]{32}$/.test(previewBinding) ||
        entry._meta?.["buildtrack/connection"] !== previewBinding
      ) {
        tools.splice(i, 1);
        continue;
      }
      // Keep the private revision argument out of model-facing tool descriptions.
      const schema = entry.inputSchema;
      if (schema.properties) delete schema.properties.reviewRevision;
      if (schema.required)
        schema.required = schema.required.filter(
          (key) => key !== "reviewRevision",
        );
    }
    const gmail = tools.find((t) => t.name === "gmail_search")?._meta?.[
      "buildtrack/connection"
    ];
    if (
      source === "reads" &&
      mailLinks &&
      typeof gmail === "string" &&
      /^[a-f0-9]{32}$/.test(gmail) &&
      tools.some(
        (t) =>
          t.name === "gmail_read_thread" &&
          t._meta?.["buildtrack/connection"] === gmail,
      )
    ) {
      tools.push(jobMailTool);
      if (tool === jobMailTool.name) {
        binding = gmail;
        const { company } = await credential(id);
        const result = await findJobMail(
          mailLinks,
          { company, member: id, connection: gmail },
          args,
          async (collection, recordId) => {
            const reply = JSON.parse(
              await workspaceAction(
                app,
                id,
                credential,
                {
                  source: "buildtrack",
                  tool: "get_record",
                  params: JSON.stringify({ collection, id: recordId }),
                },
                undefined,
                false,
                "read-only",
              ),
            );
            if (reply.error) throw Error("Record unavailable");
            return JSON.parse(reply.content[0].text);
          },
          async (query) => {
            const result = await client.callTool({
              name: "gmail_search",
              arguments: { query },
            });
            if (
              result.isError ||
              !Array.isArray(result.content) ||
              result.content[0]?.type !== "text"
            )
              throw Error();
            return JSON.parse(result.content[0].text);
          },
        );
        return JSON.stringify(result);
      }
    }
    const rawMail = new Set([
      "gmail_create_draft",
      "gmail_send_draft",
      "gmail_prepare_reply",
      "gmail_preview_modify",
      ...managed,
    ]);
    const change = tools.find((t) => t.name === modify);
    const connection = tools.find((t) => t.name === "gmail_create_draft")
      ?._meta?.["buildtrack/connection"];
    const available =
      reviewKey &&
      typeof connection === "string" &&
      /^[a-f0-9]{32}$/.test(connection) &&
      tools.some(
        (t) =>
          t.name === "gmail_send_draft" &&
          t._meta?.["buildtrack/connection"] === connection,
      );
    const bound = (name: string) =>
      tools.some(
        (t) =>
          t.name === name && t._meta?.["buildtrack/connection"] === connection,
      );
    const compose = available && bound("gmail_prepare_reply");
    const editable =
      available && bound(modify) && bound("gmail_preview_modify");
    for (let i = tools.length - 1; i >= 0; i--)
      if (rawMail.has(tools[i].name)) tools.splice(i, 1);
    if (available) tools.push(mailSchema);
    if (compose) tools.push(...composeSchemas);
    if (editable && change) tools.push(change);
    if (managed.includes(tool)) {
      if (
        !available ||
        !ask ||
        typeof connection !== "string" ||
        !tools.some((t) => t.name === tool)
      )
        return JSON.stringify({
          unavailable: true,
          next: "Check hosted Gmail setup and look for Update permissions in Settings → Connections.",
        });
      binding = connection;
      const { company } = await credential(id);
      const reviewMail = (name: string, preview: Record<string, unknown>) =>
        permission === "automatic" && name === "gmail_create_draft"
          ? Promise.resolve(true)
          : ask(id, conversation, "provider", name, preview);
      const invoke = async (name: string, data: Record<string, unknown>) => {
        await credential(id);
        const result = await client.callTool({ name, arguments: data });
        if (
          result.isError ||
          !Array.isArray(result.content) ||
          result.content[0]?.type !== "text"
        )
          throw Error();
        const value: unknown = JSON.parse(result.content[0].text);
        if (!record(value)) throw Error();
        return value;
      };
      const action =
        tool === mailSchema.name
          ? emailProposal(
              args,
              (budgetId) =>
                proposalMail(
                  app,
                  () => credential(id),
                  budgetId,
                  (input) =>
                    workspaceAction(
                      app,
                      id,
                      credential,
                      input,
                      undefined,
                      false,
                      "read-only",
                    ),
                ),
              reviewMail,
              invoke,
              mailLinks
                ? (job, budget, thread) =>
                    mailLinks.save(
                      { company, member: id, connection },
                      job,
                      budget,
                      thread,
                    )
                : undefined,
            )
          : mailboxAction(tool, args, reviewMail, invoke);
      return JSON.stringify(
        await action.catch((error: unknown) => ({
          error:
            error instanceof ProposalMailError
              ? error.message
              : "Could not complete the Gmail action. Check the mailbox before retrying.",
        })),
      );
    }
    const read = (t: (typeof tools)[number]) =>
      source === "reads" ||
      (source === "buildtrack" &&
        t.annotations?.readOnlyHint === true &&
        t.annotations.destructiveHint !== true);
    const review = (t: (typeof tools)[number]) => {
      if (read(t)) return false;
      if (permission !== "automatic" || t.annotations?.destructiveHint ||
          t.inputSchema.properties?.confirmed) return true;
      if (source === "provider") {
        // Draft-only calls run directly. A delivery request always pauses before sending.
        if (t.name === mailSchema.name || composeSchemas.some(schema => schema.name === t.name))
          return false;
        return !routineWorkspace.has(t.name) && !providerReads.has(t.name);
      }
      if (source !== "buildtrack") return true;
      if (t.name === "update_job")
        return tool !== "list" && !Object.keys(args).every(key => routineJobFields.has(key));
      return !routine.has(t.name);
    };
    if (tool === "list") {
      const query =
        typeof args.search === "string" ? args.search.toLowerCase() : "";
      const entries = tools.filter((t) =>
        (t.name + " " + (t.description ?? "")).toLowerCase().includes(query),
      );
      return JSON.stringify(
        entries.map((t) => ({
          name: t.name,
          review: review(t),
          blocked: permission === "read-only" && !read(t),
        })),
      );
    }
    if (tool === "describe")
      return JSON.stringify(
        tools.find((t) => t.name === args.name) ?? { unavailable: true },
      );
    const selected = tools.find((t) => t.name === tool);
    if (!selected || Object.hasOwn(args, "confirmed"))
      throw Error("Unavailable");
    if (!read(selected) && permission === "read-only") return blocked;
    let needsReview = review(selected);
    let dispatch = args;
    if (needsReview || workspaceEdit || (source === "provider" && providerReads.has(tool))) {
      const connection = selected._meta?.["buildtrack/connection"];
      if (
        (source === "gusto" || (source === "provider" && providerReads.has(tool))) &&
        typeof connection === "string" &&
        /^[a-f0-9]{32}$/.test(connection)
      )
        binding = connection;
      let changes: Change[] | undefined;
      if (
        source === "buildtrack" &&
        tool === "update_budget" &&
        typeof args.budgetId === "string" &&
        tools.some((t) => t.name === "get_budget" && read(t))
      ) {
        const current = await client.callTool({
          name: "get_budget",
          arguments: { budgetId: args.budgetId },
        });
        if (!current.isError)
          changes = budgetChanges(args, current.structuredContent);
      }
      let shown = args;
      if (workspaceEdit) {
        if (
          !ask ||
          typeof previewBinding !== "string" ||
          Object.hasOwn(args, "reviewRevision")
        )
          throw Error("Unavailable");
        binding = previewBinding;
        const response = await client.callTool({
          name: workspacePreview,
          arguments: { name: tool, args },
        });
        if (
          response.isError ||
          !Array.isArray(response.content) ||
          response.content[0]?.type !== "text"
        )
          return '{"error":true,"next":"Could not preview this Workspace change. Check the record and access."}';
        const data: unknown = JSON.parse(response.content[0].text);
        if (
          !record(data) ||
          !record(data.preview) ||
          typeof data.preview.account !== "string" ||
          !data.preview.account ||
          typeof data.preview.action !== "string" ||
          data.preview.action !== tool ||
          typeof data.revision !== "string" ||
          !/^[0-9a-f]{64}$/.test(data.revision)
        )
          throw Error("Invalid Workspace preview");
        // Existing folders may grant access to others. Older connectors omit this flag.
        if (tool === "drive_create" && Object.hasOwn(args, "parentId") &&
            data.preview.privateFolder !== true) needsReview = true;
        shown = { ...data.preview, requested: args };
        dispatch = { ...args, reviewRevision: data.revision };
      }
      if (needsReview) {
        const decision = await ask?.(
          id,
          conversation,
          source,
          tool,
          shown,
          permission === "automatic" && !workspaceEdit && source !== "gusto",
          binding,
          changes,
        );
        if (decision === reviewExpired) return expired;
        if (decision !== true) return '{"declined":true}';
      }
      await credential(id);
    }
    if (
      needsReview &&
      source === "buildtrack" &&
      selected.inputSchema.properties?.confirmed
    )
      dispatch = { ...args, confirmed: true };
    const result = await client.callTool({ name: tool, arguments: dispatch });
    // Keep this decision outside tool content and independent of write success.
    const reviewCard =
      (workspaceEdit || source === "gusto" || source === "buildtrack") && !read(selected)
        ? needsReview ? "approved" : "not_required"
        : undefined;
    const text = JSON.stringify({
      reviewCard,
      error: !!result.isError,
      content: result.content,
    });
    if (text.length > 64000)
      return JSON.stringify({
        reviewCard,
        tooLarge: true,
        next: "Check the result before retrying. Narrow the request.",
      });
    return text;
  } finally {
    await client.close();
  }
}

// Compare only fields in the patch against the matching authorized version.
// The write itself still enforces expectedUpdated after review.
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function budgetChanges(args: Record<string, unknown>, current: unknown) {
  if (
    !record(current) ||
    !record(current.budget) ||
    !Array.isArray(current.lines) ||
    current.budget.id !== args.budgetId ||
    typeof args.expectedUpdated !== "string" ||
    current.budget.updated !== args.expectedUpdated
  )
    return;
  const changes: Change[] = [];
  function compare(
    label: string,
    before: Record<string, unknown>,
    patch: Record<string, unknown>,
  ) {
    for (const [field, value] of Object.entries(patch)) {
      if (["budgetId", "expectedUpdated", "lines", "id"].includes(field))
        continue;
      if (before[field] === value) continue;
      changes.push({
        label:
          label +
          " · " +
          field.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase(),
        before: String(before[field] ?? "—"),
        after: String(value),
      });
    }
  }
  compare(String(current.budget.title ?? args.budgetId), current.budget, args);
  const lines = new Map(
    current.lines.filter(record).map((line) => [line.id, line]),
  );
  if (Array.isArray(args.lines))
    for (const patch of args.lines) {
      if (!record(patch)) return;
      const line = lines.get(patch.id);
      if (!line) return;
      compare(String(line.name ?? patch.id), line, patch);
    }
  return changes;
}
