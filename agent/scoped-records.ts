import { reviewExpired, type approvals } from "./actions.ts";
import type { Permission } from "./connections.ts";

import { operations, operationArgs } from "./scoped-operations.ts";

const tools = [
  ...operations,
  { name: "list_jobs", kind: "jobs", edit: false, params: "Optional search (name substring), after (last ID). Up to 50 names and IDs." },
  { name: "list_tasks", kind: "tasks", edit: false, params: "Optional search (name substring), after (last ID). Up to 50 shared tasks with jobId, due and done." },
  { name: "rename_job", kind: "jobs", edit: true, params: "id, expectedName (current name), name (new name)" },
  { name: "set_task_done", kind: "tasks", edit: true, params: "id, expectedName (current name), jobId, done (boolean)" },
] as const;

type Run = (kind: string, args: Record<string, unknown>, reviewed: boolean) => Promise<unknown>;

export async function scopedAction(
  id: string, input: object, permission: Permission,
  ask: ReturnType<typeof approvals>["ask"], run: Run,
): Promise<string> {
  const { tool, params, conversation } = input as Record<string, unknown>;
  if (typeof params !== "string" || params.length > 8192 || typeof conversation !== "string")
    throw Error("Invalid request");
  const args = JSON.parse(params);
  if (!args || typeof args !== "object" || Array.isArray(args)) throw Error("Invalid arguments");
  if (tool === "list") return JSON.stringify(tools.map(t => ({
    ...t, blocked: t.edit && permission === "read-only", review: t.edit || t.kind === "operations" ? "always" : "by role",
  })));
  if (tool === "describe") return JSON.stringify(tools.find(t => t.name === args.name) ?? { unavailable: true });
  const selected = tools.find(t => t.name === tool);
  if (!selected) return JSON.stringify({ unavailable: true, available: tools.map(t => t.name) });
  if (selected.edit && permission === "read-only") return '{"readOnly":true}';
  if (selected.kind === "operations") {
    const body = operationArgs(selected.name, args);
    const shown = selected.edit
      ? { current: await run("review_target", { ...body, operation: selected.name }, false), ...body }
      : body;
    const decision = await ask(id, conversation, "buildtrack", selected.name, shown, false);
    if (decision === reviewExpired) return '{"expired":true}';
    if (decision !== true) return '{"declined":true}';
    return JSON.stringify({ reviewCard:"approved", result:await run(selected.name, body, true) });
  }
  const fields = !selected.edit ? ["search", "after"] :
    selected.kind === "jobs" ? ["id", "expectedName", "name"] : ["id", "expectedName", "jobId", "done"];
  if (Object.keys(args).some(k => !fields.includes(k)) ||
      fields.some(k => (selected.edit || Object.hasOwn(args, k)) &&
        (k === "done" ? typeof args[k] !== "boolean" : typeof args[k] !== "string")))
    throw Error("Invalid arguments");

  if (!selected.edit) {
    const rows = await run(selected.kind, args, false);
    if (Array.isArray(rows)) return JSON.stringify(rows);
    if (!rows || typeof rows !== "object" || !("review" in rows) || rows.review !== true)
      throw Error("Access unavailable");
  }
  // The worker cannot set reviewed. Bind a single decision to these exact arguments.
  const decision = await ask(id, conversation, "buildtrack", selected.name, { ...args }, false);
  if (decision === reviewExpired) return '{"expired":true}';
  if (decision !== true) return '{"declined":true}';
  const result = await run(selected.kind, args, true);
  return JSON.stringify({ reviewCard: "approved", result });
}
