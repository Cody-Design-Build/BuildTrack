import { submitReport, pacificDay } from './report';
import { z } from 'zod';
import { defineTool, type PluginTools } from '../../agent/sdk';
import base from './base';
import { batch, crewState, grant, payment, rate, shift } from './types';

const id = z.string().min(1);
const command = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('save'),
    planned: z.boolean(),
    source: z.string(),
    rows: z.array(shift).min(1),
    replaceId: id.optional(),
  }),
  z.object({
    type: z.literal('transition'),
    ids: z.array(id).min(1),
    status: z.enum(['cancelled', 'submitted', 'approved', 'draft', 'absent']),
    reason: z.string().optional(),
  }),
  z.object({ type: z.literal('grant'), grant }),
  z.object({ type: z.literal('link'), personId: id, teamId: z.string() }),
  z.object({ type: z.literal('rate'), rate }),
  z.object({ type: z.literal('map'), personId: id, employeeId: z.string() }),
  z.object({ type: z.literal('batch'), batch }),
  z.object({ type: z.literal('void'), batchId: id }),
  z.object({ type: z.literal('payment'), payment }),
]);

export default {
  plugin: base.id,
  tools: [
    defineTool({
      name: 'report_crew_hours',
      title: 'Submit worked hours for review',
      writes: true,
      description:
        'For a natural-language time report, resolve employee IDs from people and job IDs from jobs. Ask about ambiguous names. Read crew entries first for revision and Pacific date. Enter one row per employee, date and location. Convert hours to minutes. Use job address or name for site, or empty jobId with site for non-job work. No schedule required. Verify returned entries. Never retry without checking Timesheets. Does not approve or pay.',
      input: z.object({
        revision: z.int().nonnegative(),
        source: z.string().default('Crew report'),
        rows: z
          .array(shift.pick({ personId: true, day: true, jobId: true, site: true, minutes: true }))
          .min(1)
          .max(500),
      }),
      async run(ctx, { revision, source, rows }) {
        const before = crewState.parse(await ctx.rpc('crew', { command: { type: 'read' } }));
        if (before.revision !== revision) throw Error('Crew changed. Check entries before submitting.');
        if (rows.some((r) => !ctx.db.people.some((p) => p.isEmployee && p.id === r.personId)))
          throw Error('Choose a current employee.');
        const result = await submitReport(before, rows, source, async (command, revision) =>
          crewState.parse(await ctx.rpc('crew', { command: { ...command, revision, requestId: crypto.randomUUID() } })),
        );
        const known = new Set(before.entries.map((e) => e.id));
        return {
          revision: result.revision,
          entries: result.entries
            .filter((e) => !known.has(e.id))
            .map(({ id, personId, day, jobId, site, minutes, status }) => ({
              id,
              personId,
              day,
              jobId,
              site,
              minutes,
              status,
            })),
        };
      },
    }),
    defineTool({
      name: 'read_crew',
      title: 'Read Crew records',
      description:
        'Read one permitted Crew section and its revision. Restricted to signed-in app sessions. Entries include assignments and reported hours. Only request private compensation when necessary.',
      input: z.object({
        section: crewState.keyof(),
        offset: z.int().min(0).default(0),
        limit: z.int().min(1).max(100).default(30),
      }),
      async run(ctx, { section, offset, limit }) {
        const state = crewState.parse(await ctx.rpc('crew', { command: { type: 'read' } }));
        const value = state[section];
        const rows = Array.isArray(value) ? value : typeof value === 'object' ? Object.entries(value) : [value];
        return {
          revision: state.revision,
          todayPacific: pacificDay(),
          role: state.role,
          section,
          total: rows.length,
          offset,
          rows: rows.slice(offset, offset + limit),
        };
      },
    }),
    defineTool({
      name: 'update_crew',
      title: 'Update Crew records',
      writes: true,
      description:
        'Read the current revision first. Use a unique requestId per operation and reuse it only for an identical retry. Days are Pacific dates, start is minutes after midnight, rates and amounts are cents. Use empty jobId for non-job sites. Payments record evidence only. No payroll is sent.',
      input: z.object({ revision: z.int().nonnegative(), requestId: id, command }),
      confirm: (_, { command: c }) =>
        c.type === 'save' || (c.type === 'transition' && c.status === 'submitted')
          ? ''
          : 'Confirm Crew change: ' + JSON.stringify(c),
      async run(ctx, { revision, requestId, command }) {
        const state = crewState.parse(await ctx.rpc('crew', { command: { ...command, revision, requestId } }));
        return { revision: state.revision, action: command.type };
      },
    }),
  ],
} satisfies PluginTools;
