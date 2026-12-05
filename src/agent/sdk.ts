// Tools for AI agents. Each plugin can offer tools in its own tools.ts; BuildTrack's own are in
// src/agent/tools.ts. The agent server (src/agent/server.ts) offers an agent the tools of the
// plugins that are on for its company, worked out fresh on every request, so a new tool or a
// plugin switched on reaches every agent without anyone reinstalling anything.
//
// These files run only on the server (they use zod); the app never loads them.
import type { z } from 'zod';
import type { Db } from '../data';
import type { PluginBase } from '../plugins/sdk';
import type { HistoryFilter, ResolvedEntry } from '../core/history/source';
import type { FilesReply, FilesRequest } from '../files-server/api';
import type { PartSpec } from '../core/documents/package';

/** What to ask the PDF function (/api/pdf) for: one document, a document with a layout, or a package's parts. */
export interface PdfRequest {
  document: { kind: string; id: string };
  layout?: string;
  parts?: PartSpec[];
  numbering?: boolean;
  to?: string;
  name?: string;
}

export interface AgentContext<D extends Db = Db> {
  /** The company's data, as it was when the request came in. */
  db: D;
  /** The plugins that are on for this company. */
  plugins: PluginBase[];
  company: { id: string; name: string };
  /** Who the agent is acting for. */
  user: { email: string; name: string };
  /**
   * Saves the changes between ctx.db and `next` as the signed-in person, under the same access
   * rules as the app, as one change in history. Its description is worked out from what changed
   * (src/core/history/describe.ts) unless `description` gives one; the server adds the tool's
   * name, the agent's `reason` and how the person confirmed.
   */
  save(next: D, opts?: { description?: string }): Promise<void>;
  /** Calls a database function as the signed-in person (team changes go through these, e.g. invite_member). */
  rpc<T = unknown>(fn: string, args?: Record<string, unknown>): Promise<T>;
  /** The company's history as the signed-in person, under the same access rules: entries matching the filter, newest first. */
  history(filter: HistoryFilter): Promise<ResolvedEntry[]>;
  /** Whether a PDF function (/api/pdf) is available to this request (false when APP_URL isn't set or in non-connected tests). */
  hasPdf?: boolean;
  /** A PDF of one document, a layout, or a package's parts, made by the PDF function as the signed-in person: the same file the app and the CLI get. */
  pdf(request: { kind: string; id: string } | PdfRequest, opts?: { layout?: string }): Promise<PdfReply>;
  /** Work on the document templates or freezing a sent package, done by the PDF function as the signed-in person ({ templates }, { preview }, { freeze }). */
  templates(request: Record<string, unknown>): Promise<Record<string, unknown>>;
  /**
   * One operation of the company's Files service (src/files-server/http.ts) as the signed-in
   * person: the same parsing, allowances, confinement to the chosen Dropbox folders and replies as
   * the app's requests to /api/files. Only the operations in AGENT_FILES_OPS. Throws FilesRefused
   * with the service's own sentence (not connected, outside the chosen folders, try again in n seconds).
   */
  files<O extends AgentFilesOp>(req: Extract<FilesRequest, { op: O }>): Promise<FilesReply<O>>;
}

/**
 * The Files operations agents' tools may ask for: reading inside the chosen folders, the folder
 * check, and making a job's folder from the template. Never connecting, choosing folders or
 * disconnecting, links to a file's bytes, thumbnails, uploads or the change feed.
 */
export const AGENT_FILES_OPS = ['list', 'search', 'file', 'check', 'jobFolder'] as const;
export type AgentFilesOp = (typeof AGENT_FILES_OPS)[number];

/** The Files service said no: `code` is its error (`not_connected`, `outside`, `too_many_requests`…), the message its sentence. */
export class FilesRefused extends Error {
  constructor(public code: string, message: string, public retryAfter?: number) {
    super(retryAfter && !/try again in/i.test(message) ? `${message} Try again in ${retryAfter} seconds.` : message);
  }
}

/** What the PDF function (/api/pdf) answers: a link to the stored file, signed for 10 minutes, and what it holds. */
export interface PdfReply {
  url: string;
  pages: number;
  bytes: number;
  sha256: string;
  name: string; // the file name, e.g. "Invoice 12-1.pdf"
  /** The stored file's id in the company's folder of the `files` bucket (pdf-<sha256>), as a StoredFile names it. */
  fileId: string;
  /** A package's only (a layout or parts asked for): what was left out of it and why, and what its pages say is empty. */
  warnings?: string[];
}

export interface AgentTool<S extends z.ZodObject = z.ZodObject, D extends Db = Db> {
  /** Letters, numbers and underscores, e.g. 'job_costs'. Unique across all plugins. */
  name: string;
  title: string;
  /** What it does and when to use it. Agents choose tools by this, so be specific. */
  description: string;
  input: S;
  /** Changes data. Tools without it are marked read-only, so agents may run them without asking. */
  writes?: boolean;
  /** Company skill name (slug) required before executing this write tool under SkillGate. */
  skill?: string;
  /**
   * For changes that matter (sending, approving, paying, team changes): what will happen, in a
   * sentence the person can say yes or no to. The server asks the person before running the tool:
   * with a form in the agent (MCP elicitation) where the client supports it, otherwise by making
   * the agent show it and call again with `confirmed: true`. Return '' to skip asking this time.
   * Refuse here, too, when the change isn't allowed (`refuseIf(whyNot…)`), so nobody is asked
   * about something that would fail. The server always calls it before `run`. It may read first
   * (history, the team) and return a promise.
   */
  confirm?(ctx: AgentContext<D>, args: z.infer<S>): string | Promise<string>;
  run(ctx: AgentContext<D>, args: z.infer<S>): unknown | Promise<unknown>;
}

/**
 * Tools whose `ctx.db` is a plugin's own view of the data (see Db in src/data.ts), for a plugin
 * with lists of its own: `const defineTool = toolsFor<TasksDb>()`. The data a tool is given always
 * has every list (src/seed.ts), so it does get that view.
 */
export const toolsFor = <D extends Db>() => <S extends z.ZodObject>(t: AgentTool<S, D>): AgentTool => t as unknown as AgentTool;
export const defineTool = toolsFor<Db>();

/** A plugin's tools, keyed to the plugin they belong to. */
export interface PluginTools {
  plugin: string;
  tools: AgentTool[];
}

/** Common lookups for tool results: names instead of ids. */
export function names(db: Db) {
  const job = new Map(db.jobs.map((j) => [j.id, j.name] as const));
  const party = new Map<string, string>([
    ...db.accounts.map((a) => [a.id, a.name] as const),
    ...db.people.map((p) => [p.id, `${p.firstName} ${p.lastName}`.trim()] as const),
  ]);
  const code = new Map(db.costCodes.map((c) => [c.id, `${c.number} ${c.name}`] as const));
  return {
    job: (id: string) => job.get(id) ?? '',
    party: (id: string) => party.get(id) ?? '',
    code: (id: string) => (id ? code.get(id) ?? '' : 'Not coded'),
  };
}

/**
 * Refuses a change with a rule's reason. Each rule that can say no has a reason function beside it
 * (`whyNotAward`, `whyNotInvoiceStatus`…: '' when the change is allowed), which the rule itself and
 * the app's buttons use too, so an agent is refused exactly when the app would refuse, in the same words.
 */
export function refuseIf(reason: string) {
  if (reason) throw new Error(reason);
}

/** A record by id, or a readable error. */
export function find<T extends { id: string }>(list: T[], id: string, what: string, hint = ''): T {
  const r = list.find((x) => x.id === id);
  if (!r) throw new Error(`No ${what} with id "${id}".${hint ? ` ${hint}` : ''}`);
  return r;
}

/** The job, or a readable error an agent can act on. */
export function findJob(db: Db, jobId: string) {
  const job = db.jobs.find((j) => j.id === jobId);
  if (!job) throw new Error(`No job with id "${jobId}". Use search_records or list_records with collection "jobs" to find it.`);
  return job;
}

/** The job's customer (the person or account linked as Customer), or ''. */
export const jobCustomer = (db: Db, jobId: string) => db.jobLinks.find((l) => l.jobId === jobId && l.role === 'Customer')?.partyId ?? '';

/** Throws unless the id is a cost code ('' is allowed: not coded). */
export function checkCostCode(db: Db, id: string) {
  if (id && !db.costCodes.some((c) => c.id === id)) throw new Error(`No cost code with id "${id}". list_records with collection "costCodes" lists them.`);
}

/** Throws unless the id is a person or account. */
export function checkParty(db: Db, id: string, what = 'person or account') {
  if (id && !db.people.some((p) => p.id === id) && !db.accounts.some((a) => a.id === id)) throw new Error(`No ${what} with id "${id}". Use search_records to find them.`);
}

/** "$1,234.50" for confirmation messages. */
export const usd = (n: number) => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
