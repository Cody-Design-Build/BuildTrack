// Agent tools for history (server only, see src/agent/sdk.ts): one record's changes, recent
// changes across the company, and undoing one change or one agent run. All read through
// ctx.history, as the signed-in person.
import { z } from 'zod';
import { defineTool, refuseIf, type AgentContext } from '../../agent/sdk';
import { readableCollections } from '../../agent/tools';
import { groupChanges, groupRuns, RUN_GAP_MINUTES, runSpan, type Change } from '../../core/history/changes';
import type { HistoryFilter, ResolvedEntry } from '../../core/history/source';
import { changesToUndo, changeToUndo, notUndone, planUndo, planUndoRun, readChange, readRun, runLine, runSummary, runUndoDescription, undoDescription, undoSummary, type UndoActor } from '../../core/history/undo';
import { PLUGIN_BASES } from '../bases';
import { allBases } from '../installed';
import base from './base';

/** Changes per reply: the default and the most. */
const LIMIT = 20;
const MOST = 100;
/** Rows read per change asked for, across the company (a change can touch several records). */
const ROWS_PER_CHANGE = 10;
/** Records listed per change, characters per field value, and characters per reply, so one reply stays small. */
const RECORDS = 10;
const VALUE = 200;
const REPLY = 40_000;

/** A field value, cut with a marker when it is long. */
function clip(v: unknown): unknown {
  if (v === undefined || v === null) return v;
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  if (s.length <= VALUE) return v;
  return `${s.slice(0, VALUE)}… [cut: ${s.length} characters]`;
}

/** Collections of plugins that are off: agents don't see their records, so not their history either. */
function hiddenCollections(ctx: AgentContext): Set<string> {
  const readable = new Set(readableCollections(ctx));
  return new Set(allBases(PLUGIN_BASES, ctx.db).flatMap((p) => p.collections ?? []).filter((c) => !readable.has(c)));
}

/** The agent server's clock is UTC: times it writes in words say so. */
const ZONE = 'UTC';

/**
 * Each agent or CLI change's run id, by change id. A run the reply may hold only part of (it
 * reaches the oldest row read, starts before `since`, or the reply shows one kind of record) is
 * read whole first, so its id is the run's own, the same on every page.
 */
async function runIds(ctx: AgentContext, grouped: Change[], filter: Omit<HistoryFilter, 'limit'>, oldestRead?: string) {
  const out = new Map<string, string>();
  const gap = RUN_GAP_MINUTES * 60_000;
  for (const r of groupRuns(grouped)) {
    const reach = Date.parse(r.start) - gap;
    const partial = !!filter.collection || (oldestRead !== undefined && reach <= Date.parse(oldestRead)) || (!!filter.since && reach <= Date.parse(filter.since));
    const id = partial ? (groupRuns(groupChanges(await readRun({ list: ctx.history }, r.id, ctx.db), ctx.db))[0]?.id ?? r.id) : r.id;
    for (const c of r.changes) out.set(c.id, id);
  }
  return out;
}

/**
 * Changes matching the filter, newest first, shaped for an agent. `before` in the answer pages
 * back: pass it to get older changes. With `runs`, each agent or CLI change names its run.
 */
async function changes(ctx: AgentContext, filter: Omit<HistoryFilter, 'limit'>, limit: number, runs = false) {
  const hidden = hiddenCollections(ctx);
  const asked = filter.record?.collection ?? filter.collection;
  if (asked && hidden.has(asked)) throw new Error(`"${asked}" belongs to a plugin that is off, so its records are hidden.`);
  const rows = limit * (filter.record ? 1 : ROWS_PER_CHANGE);
  const read = await ctx.history({ ...filter, limit: rows });
  const full = read.length === rows;
  const entries = read.filter((e) => !hidden.has(e.collection));
  const oldest = new Map<string, number>();
  for (const e of entries) oldest.set(e.changeId, e.seq);
  let grouped: Change[] = groupChanges(entries, ctx.db);
  // the row limit may cut the oldest change short: leave it for the next page
  if (full && grouped.length > 1) grouped = grouped.slice(0, -1);
  const runOf = runs ? await runIds(ctx, grouped, filter, full ? read[read.length - 1].at : undefined) : new Map<string, string>();
  const out = [];
  let size = 0;
  for (const c of grouped.slice(0, limit)) {
    const { tool, reason, label } = c.context ?? {};
    const shaped = {
      id: c.id,
      at: c.at,
      who: c.who.name,
      ...(c.who.memberId ? { memberId: c.who.memberId } : {}),
      via: c.via.kind,
      ...(c.via.kind === 'agent' ? { agent: c.via.name } : c.via.kind === 'cli' ? { connection: c.via.name } : {}),
      ...(runOf.has(c.id) ? { run: runOf.get(c.id) } : {}),
      description: clip(c.description) as string,
      ...(tool ? { tool } : {}),
      ...(reason ? { reason } : {}),
      ...(label ? { label } : {}),
      records: c.records.slice(0, RECORDS).map((r) => ({ collection: r.collection, id: r.recordId, op: r.op, fields: r.fields.map((f) => ({ field: f.field, before: clip(f.before), after: clip(f.after) })) })),
      ...(c.records.length > RECORDS ? { recordsLeftOut: c.records.length - RECORDS } : {}),
    };
    size += JSON.stringify(shaped).length;
    if (out.length && size > REPLY) break;
    out.push(shaped);
  }
  if (!full && out.length === grouped.length) return { changes: out };
  return { changes: out, before: out.length ? oldest.get(out[out.length - 1].id) : read[read.length - 1].seq };
}

/** The signed-in person as undo sees them: their team member, their account and whether they're an owner or admin (company_team). */
async function actorOf(ctx: AgentContext): Promise<UndoActor> {
  const email = ctx.user.email.toLowerCase();
  const team = await ctx.rpc<{ user_id: string | null; email: string; role: string }[]>('company_team');
  const me = team.find((t) => t.user_id && t.email.toLowerCase() === email);
  return { memberId: ctx.db.team.find((t) => t.email?.toLowerCase() === email)?.id, accountId: me?.user_id ?? null, admin: me?.role === 'owner' || me?.role === 'admin' };
}

/** The change, what undoing it does, and in words; or a refusal an agent can act on. */
async function undoing(ctx: AgentContext, changeId: string, skipConflicts: boolean) {
  const entries = await readChange({ list: ctx.history }, changeId);
  const change = changeToUndo(entries, ctx.db);
  if (!change) throw new Error(`No change with id "${changeId}". recent_changes and record_history give each change's id.`);
  refuseHidden(ctx, entries, 'change');
  refuseSkillUndo(entries);
  const plan = planUndo(ctx.db, change, await actorOf(ctx), { skipConflicts: true });
  refuseIf(plan.refused);
  const { restores, leaves } = undoSummary(change, plan);
  if (!plan.restored.length) throw new Error(leaves.length ? `Every record of this change has changed since (${leaves.join('; ')}), so there is nothing to undo.` : 'Nothing to undo: every record of this change is already as it was before it.');
  if (leaves.length && !skipConflicts) throw new Error(`Some records of this change have changed since, and undo never overwrites later work: ${leaves.join('; ')}. Tell the person; only if they want the rest undone, call again with skipConflicts: true.`);
  return { change, plan, restores, leaves, note: notUndone(change) };
}

/** Records of plugins that are off can't be undone here: agents don't see them. */
function refuseHidden(ctx: AgentContext, entries: ResolvedEntry[], what: string) {
  const hidden = hiddenCollections(ctx);
  const off = entries.find((e) => hidden.has(e.collection));
  if (off) throw new Error(`This ${what} touches "${off.collection}", which belongs to a plugin that is off, so it can't be undone here.`);
}

function refuseSkillUndo(entries: ResolvedEntry[]) {
  if (entries.some((e) => e.collection === 'skills')) {
    throw new Error('Agents cannot undo changes to company skills. Review and manage skills in Settings → Agents.');
  }
}

/** The run, what undoing it does, and in words; or a refusal an agent can act on. */
async function undoingRun(ctx: AgentContext, runId: string, skipConflicts: boolean) {
  const entries = await readRun({ list: ctx.history }, runId, ctx.db);
  const [run] = groupRuns(groupChanges(entries, ctx.db));
  if (!run) throw new Error(`No agent run with id "${runId}". recent_changes gives each agent or command-line change's run.`);
  refuseHidden(ctx, entries, 'run');
  refuseSkillUndo(entries);
  const plan = planUndoRun(ctx.db, changesToUndo(entries, ctx.db), await actorOf(ctx), { skipConflicts: true });
  refuseIf(plan.refused);
  const { restores, leaves } = runSummary(changeToUndo(entries, ctx.db)!, plan);
  if (!plan.restored.length) throw new Error(leaves.length ? `Every record this run changed has changed since (${leaves.join('; ')}), so there is nothing to undo.` : 'Nothing to undo: every record this run changed is already as it was before it.');
  if (leaves.length && !skipConflicts) throw new Error(`Some records this run changed have changed since, and undo never overwrites later work: ${leaves.join('; ')}. Tell the person; only if they want the rest undone, call again with skipConflicts: true.`);
  const note = run.changes.map((c) => notUndone(c)).find(Boolean) ?? '';
  return { run, plan, restores, leaves, note };
}

const limit = z.number().int().min(1).max(MOST).default(LIMIT).describe(`How many changes, at most ${MOST}`);
const before = z.number().int().optional().describe('The `before` from the previous answer, for older changes');

export default {
  plugin: base.id,
  tools: [
    defineTool({
      name: 'record_history',
      title: 'History of a record',
      description: 'Every change to one record, newest first: what it did, who made it, whether in the app, through an agent (and which) or the command line (and which connection), when, and each field before and after. Use it to explain what happened to a job, invoice, budget, task… Deleted records keep their history.',
      input: z.object({ collection: z.string().describe('Which kind of record, as in list_records (e.g. "invoices")'), id: z.string(), limit, before }),
      run: (ctx, { collection, id, limit, before }) => changes(ctx, { record: { collection, id }, before }, limit),
    }),
    defineTool({
      name: 'recent_changes',
      title: 'Recent changes',
      description: 'Changes across the company, newest first, optionally only by one team member, only by people in the app, only by agents or only by the command line, only to one kind of record, or only since a date. Each says what it did, who, how, when, and each record\'s fields before and after. Each change by an agent or the command line has a `run`: the id of the agent run it belongs to (that connection\'s changes for that person with no pause over 30 minutes), for undo_run.',
      input: z.object({
        by: z.string().optional().describe('A team member\'s id or name'),
        via: z.enum(['person', 'agent', 'cli']).optional().describe('"person": made in the app; "agent": made by an agent acting for someone; "cli": made with the buildtrack command line'),
        collection: z.string().optional().describe('Only changes to this kind of record (e.g. "tasks")'),
        since: z.string().optional().describe('Only changes at or after this date or time (yyyy-mm-dd or ISO)'),
        limit,
        before,
      }),
      run: (ctx, { by, via, collection, since, limit, before }) => {
        let member: string | undefined;
        if (by) {
          const name = by.trim().toLowerCase();
          const m = ctx.db.team.find((t) => t.id === by) ?? ctx.db.team.find((t) => t.name.toLowerCase() === name);
          if (!m) throw new Error(`No team member "${by}". The team: ${ctx.db.team.map((t) => `${t.name} (${t.id})`).join(', ')}.`);
          member = m.id;
        }
        let from: string | undefined;
        if (since) {
          const t = Date.parse(since);
          if (Number.isNaN(t)) throw new Error(`"${since}" is not a date. Use yyyy-mm-dd or an ISO time.`);
          from = new Date(t).toISOString();
        }
        return changes(ctx, { by: member, via, collection, since: from, before }, limit, true);
      },
    }),
    defineTool({
      name: 'undo_change',
      title: 'Undo a change',
      description: 'Undoes one change from history (its id from recent_changes or record_history): each record it touched goes back to how it was before, saved as a new change "Undo: …" that can itself be undone. Records changed since are never overwritten: the tool refuses and lists them, and with skipConflicts it undoes the rest. BuildTrack\'s rules still apply (a payment\'s invoice settles again; an approval billed on an invoice can\'t be undone). Only the person who made the change, or an owner or admin, can undo it.',
      input: z.object({
        changeId: z.string().describe('The change\'s id, from recent_changes or record_history'),
        skipConflicts: z.boolean().default(false).describe('Undo the rest when some records have changed since (those are left as they are). Only once the person has agreed.'),
      }),
      writes: true,
      confirm: async (ctx, { changeId, skipConflicts }) => {
        const { change, restores, leaves, note } = await undoing(ctx, changeId, skipConflicts);
        return [`Undo "${change.description}"?`, restores.length ? `${restores.join('; ')}.` : '', leaves.length ? `Left as they are, changed since: ${leaves.join('; ')}.` : '', note].filter(Boolean).join(' ');
      },
      run: async (ctx, { changeId, skipConflicts }) => {
        const { change, plan, restores, leaves, note } = await undoing(ctx, changeId, skipConflicts);
        const description = undoDescription(change);
        await ctx.save(plan.next, { description });
        return { undone: change.id, description, restored: restores, ...(leaves.length ? { leftAlone: leaves } : {}), ...(note ? { note } : {}) };
      },
    }),
    defineTool({
      name: 'undo_run',
      title: 'Undo an agent run',
      description: 'Undoes everything one agent run did (its `run` id from recent_changes): each of its changes, newest first, as one new change "Undo: <agent>\'s run for <person>, …" that can itself be undone with undo_change. A run is one agent\'s or command-line connection\'s changes for one person with no pause over 30 minutes, so the run you are working in right now counts too: only undo a run the person asked to undo, and show them the list of what goes back and what is left alone before they say yes. Records changed since are never overwritten: the tool refuses and lists them, and with skipConflicts it undoes the rest. If BuildTrack\'s rules refuse any one change (a payment on an invoice, an approval that has been billed), nothing is undone. Only the person the run worked for, or an owner or admin, can undo it.',
      input: z.object({
        runId: z.string().describe('The run\'s id: the `run` of one of its changes in recent_changes'),
        skipConflicts: z.boolean().default(false).describe('Undo the rest when some records have changed since (those are left as they are). Only once the person has agreed.'),
      }),
      writes: true,
      confirm: async (ctx, { runId, skipConflicts }) => {
        const { run, restores, leaves, note } = await undoingRun(ctx, runId, skipConflicts);
        return [`Undo this run: ${runLine(run, ZONE)}?`, `${restores.join('; ')}.`, leaves.length ? `Left as they are, changed since: ${leaves.join('; ')}.` : '', note].filter(Boolean).join(' ');
      },
      run: async (ctx, { runId, skipConflicts }) => {
        const { run, plan, restores, leaves, note } = await undoingRun(ctx, runId, skipConflicts);
        const description = runUndoDescription(run, ZONE);
        await ctx.save(plan.next, { description });
        return { undone: run.id, description, changes: run.changes.length, from: run.start, to: run.end, span: runSpan(run, ZONE), restored: restores, ...(leaves.length ? { leftAlone: leaves } : {}), ...(note ? { note } : {}) };
      },
    }),
  ],
};
