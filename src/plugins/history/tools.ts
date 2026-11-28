// Agent tools for reading history (server only, see src/agent/sdk.ts): one record's changes, and
// recent changes across the company. Both read through ctx.history, as the signed-in person.
import { z } from 'zod';
import { defineTool, type AgentContext } from '../../agent/sdk';
import { readableCollections } from '../../agent/tools';
import { groupChanges, type Change } from '../../core/history/changes';
import type { HistoryFilter } from '../../core/history/source';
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

/**
 * Changes matching the filter, newest first, shaped for an agent. `before` in the answer pages
 * back: pass it to get older changes.
 */
async function changes(ctx: AgentContext, filter: Omit<HistoryFilter, 'limit'>, limit: number) {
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
      description: 'Changes across the company, newest first, optionally only by one team member, only by people in the app, only by agents or only by the command line, only to one kind of record, or only since a date. Each says what it did, who, how, when, and each record\'s fields before and after.',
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
        return changes(ctx, { by: member, via, collection, since: from, before }, limit);
      },
    }),
  ],
};
