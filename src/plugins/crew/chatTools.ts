import { z } from 'zod';
import { defineTool, names, type AgentContext } from '../../agent/sdk';
import { copyWeek, isReport } from './boardRules';
import { worksheet, gross, payrollLines } from './payrollRules';
import { correctReport, pacificDay } from './report';
import { crewState, shift, entry, type Command, type Entry } from './types';

const id = z.string().trim().min(1);
const page = { offset: z.int().nonnegative().default(0), limit: z.int().min(1).max(100).default(30) };
const read = async (ctx: AgentContext) => crewState.parse(await ctx.rpc('crew', { command: { type: 'read' } }));
function summary(e: Entry) {
  const { id, personId, jobId, site, day, minutes, start, breakMinutes, status, assignmentId, locked } = e;
  return { id, personId, jobId, site, day, minutes, start, breakMinutes, status, assignmentId, locked };
}
export const chatTools = [
  defineTool({
    name: 'crew_board',
    title: 'Find Crew shifts and weekly totals',
    description:
      'Read permitted scheduling and worked time by Pacific dates, employee, job or status. Empty jobId means non-job sites. Totals cover all matches before paging. Worked includes draft, submitted and approved. Cancelled rows only on explicit request.',
    input: z.object({
      start: z.iso.date(),
      end: z.iso.date(),
      personId: id.optional(),
      jobId: z.string().optional(),
      status: entry.shape.status.optional(),
      ...page,
    }),
    async run(ctx, { start, end, personId, jobId, status, offset, limit }) {
      if (end < start) throw Error('End precedes start.');
      const state = await read(ctx),
        lookup = names(ctx.db);
      const rows = state.entries
        .filter(
          (e) =>
            e.day >= start &&
            e.day <= end &&
            (!personId || e.personId === personId) &&
            (jobId === undefined || e.jobId === jobId) &&
            (status ? e.status === status : e.status !== 'cancelled'),
        )
        .sort((a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id));
      const sum = (test: (e: Entry) => boolean) => rows.filter(test).reduce((n, e) => n + e.minutes, 0);
      const reported = new Set(state.entries.filter(isReport).map((e) => e.assignmentId));
      const todayPacific = pacificDay();
      return {
        revision: state.revision,
        role: state.role,
        todayPacific,
        offset,
        total: rows.length,
        scheduledMinutes: sum((e) => e.status === 'planned'),
        workedMinutes: sum(isReport),
        approvedMinutes: sum((e) => e.status === 'approved'),
        rows: rows
          .slice(offset, offset + limit)
          .map((e) => ({
            ...summary(e),
            employee: lookup.party(e.personId),
            job: lookup.job(e.jobId),
            missingReport: e.status === 'planned' && e.day < todayPacific && !reported.has(e.id),
          })),
      };
    },
  }),
  defineTool({
    name: 'crew_copy_preview',
    title: 'Preview previous week’s Crew schedule',
    description:
      'Read only. For the target start date, copy the previous seven days of plans, skipping occupied employee days. Save these rows as planned using update_crew after checking the target scope.',
    input: z.object({
      start: z.iso.date(),
      personIds: z.array(id).min(1).optional(),
      jobId: z.string().optional(),
      ...page,
    }),
    async run(ctx, { start, personIds, jobId, offset, limit }) {
      const state = await read(ctx);
      const rows = copyWeek(
        state.entries,
        start,
        ctx.db.people.filter((p) => p.isEmployee && (!personIds || personIds.includes(p.id))).map((p) => p.id),
        jobId,
      );
      return { revision: state.revision, total: rows.length, offset, rows: rows.slice(offset, offset + limit) };
    },
  }),
  defineTool({
    name: 'crew_members',
    title: 'Find Crew access accounts',
    description:
      'Owner only. Match signed-in members to current Crew grants by email before changing access. Never guess a user ID from an employee contact.',
    input: z.object({ ...page }),
    async run(ctx, { offset, limit }) {
      const state = await read(ctx);
      if (state.role !== 'owner') throw Error('Owner access required.');
      const members = (
        await ctx.rpc<{ user_id: string | null; email: string; pending: boolean; role: string }[]>('company_team')
      ).filter((m) => m.user_id && !m.pending && m.role !== 'owner');
      return {
        revision: state.revision,
        total: members.length,
        offset,
        rows: members
          .slice(offset, offset + limit)
          .map((m) => ({
            userId: m.user_id,
            email: m.email,
            grant: state.grants.find((g) => g.userId === m.user_id) ?? null,
          })),
      };
    },
  }),
  defineTool({
    name: 'crew_payroll_preview',
    title: 'Check Crew hours before freezing payroll',
    description:
      'Owner or payroll only. Preview unbatched hours, blockers and exact allocation rows. Confirm premiums before freezing. Gross is for ready rows only. Page all results before using update_crew batch.',
    input: z.object({
      start: z.iso.date(),
      end: z.iso.date(),
      personId: id.optional(),
      premiums: z
        .array(z.object({ entryId: id, overtime: z.int().nonnegative(), double: z.int().nonnegative() }))
        .default([]),
      ...page,
    }),
    async run(ctx, { start, end, personId, premiums, offset, limit }) {
      const state = await read(ctx);
      if (!['owner', 'payroll'].includes(state.role)) throw Error('Payroll access required.');
      if (start > end || end > pacificDay()) throw Error('Choose a past or current period.');
      const locked = new Set(state.batches.filter((b) => !b.void).flatMap((b) => b.allocations.map((a) => a.entryId)));
      const reports = state.entries
        .filter(
          (e) =>
            isReport(e) &&
            e.day >= start &&
            e.day <= end &&
            (!personId || personId === e.personId) &&
            !locked.has(e.id),
        )
        .sort((a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id));
      const splits = Object.fromEntries(premiums.map(({ entryId, ...minutes }) => [entryId, minutes]));
      if (
        Object.keys(splits).length !== premiums.length ||
        premiums.some((p) => !reports.some((e) => e.id === p.entryId))
      )
        throw Error('Check premium entry IDs.');
      const lines = payrollLines(state, reports, splits, names(ctx.db).party);
      return {
        revision: state.revision,
        total: lines.length,
        offset,
        issues: lines.filter((l) => l.issue).length,
        readyGrossCents: gross(lines.flatMap((l) => l.parts)),
        rows: lines
          .slice(offset, offset + limit)
          .map(({ entry, issue, parts }) => ({ entry: summary(entry), issue, allocations: parts })),
      };
    },
  }),
  defineTool({
    name: 'crew_worksheet',
    title: 'Read a frozen Crew payroll worksheet',
    description:
      'Payroll or owner only. Read the same Gusto preparation rows as the Crew worksheet. Gross cents cover the full batch. Does not send payroll.',
    input: z.object({ batchId: id, ...page }),
    async run(ctx, { batchId, offset, limit }) {
      const state = await read(ctx);
      if (!['owner', 'payroll'].includes(state.role)) throw Error('Payroll access required.');
      const batch = state.batches.find((b) => b.id === batchId && !b.void);
      if (!batch) throw Error('Choose an active batch.');
      const [columns, ...rows] = worksheet(batch);
      return {
        revision: state.revision,
        batchId,
        total: rows.length,
        grossCents: gross(batch.allocations),
        columns,
        offset,
        rows: rows.slice(offset, offset + limit),
      };
    },
  }),
  defineTool({
    name: 'correct_crew_hours',
    title: 'Edit or delete submitted Crew hours',
    writes: true,
    description:
      'Use crew_board first. Edit an unlocked submitted report with only changed fields, preserving the assignment and resubmitting for review. Delete cancels the report with history. Never retry without checking the board.',
    input: z.object({
      revision: z.int().nonnegative(),
      entryId: id,
      correctionReason: id.max(500),
      action: z.enum(['edit', 'delete']),
      changes: shift.omit({ assignmentId: true, reason: true }).partial().strict().optional(),
    }),
    confirm: (_, c) =>
      c.action +
      ' submitted Crew entry ' +
      c.entryId +
      ' · ' +
      c.correctionReason +
      ' ' +
      JSON.stringify(c.changes ?? {}),
    async run(ctx, { revision, entryId, correctionReason: reason, action, changes }) {
      const state = await read(ctx);
      if (state.revision !== revision) throw Error('Crew changed. Read the board again.');
      const old = state.entries.find((e) => e.id === entryId);
      if (!old || !['owner', 'payroll', 'reviewer'].includes(state.role))
        throw Error('Choose a permitted submitted entry.');
      if (action === 'edit' ? !changes || !Object.keys(changes).length : changes !== undefined)
        throw Error('Provide changed fields only for an edit.');
      if (changes?.jobId !== undefined && changes.jobId !== old.jobId && !changes.site?.trim())
        throw Error('Specify the new site with the job.');
      const row = shift.parse({ ...old, ...changes, reason });
      if (
        changes &&
        (!ctx.db.people.some((p) => p.isEmployee && p.id === row.personId) ||
          !row.site.trim() ||
          (row.jobId ? !ctx.db.jobs.some((j) => j.id === row.jobId) : !state.shop) ||
          (row.jobId && !['owner', 'payroll'].includes(state.role) && !state.jobIds.includes(row.jobId)))
      )
        throw Error('Choose a current employee and accessible site.');
      const write = async (command: Command, revision: number) =>
        crewState.parse(await ctx.rpc('crew', { command: { ...command, revision, requestId: crypto.randomUUID() } }));
      const result = await correctReport(
        state,
        { type: 'correct', id: entryId, reason, replacement: changes ? { row, source: old.source } : undefined },
        write,
      );
      const known = new Set(state.entries.map((e) => e.id));
      const saved = result.entries.find((e) =>
        changes ? !known.has(e.id) && e.status === 'submitted' : e.id === entryId && e.status === 'cancelled',
      );
      if (!saved) throw Error('Check Crew before retrying this correction.');
      return { revision: result.revision, originalId: entryId, entry: summary(saved) };
    },
  }),
];
