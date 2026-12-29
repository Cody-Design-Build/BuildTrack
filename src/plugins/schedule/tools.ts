import { z } from 'zod';
import { find, findJob, toolsFor, type PluginTools } from '../../agent/sdk';
import { uid } from '../../model';
import base from './base';
import { nextScheduleSort, sanitizeDependencies } from './rules';
import type { ScheduleDb } from './types';

const defineTool = toolsFor<ScheduleDb>();
const date = z.union([z.iso.date(), z.literal('')]);

export default {
  plugin: base.id,
  tools: [
    defineTool({
      name: 'save_schedule_entry',
      title: 'Create or update a schedule entry',
      description: 'Give jobId and name to create, or jobId and entryId to edit. Dates are inclusive. Clear both dates with empty strings. Crew IDs come from team. dependsOn replaces predecessors on this job.',
      input: z.object({
        jobId: z.string(), entryId: z.string().min(1).optional(), name: z.string().trim().min(1).optional(),
        group: z.string().optional(), start: date.optional(), end: date.optional(),
        progress: z.number().min(0).max(100).optional(), crewIds: z.array(z.string()).optional(),
        dependsOn: z.array(z.string()).optional(),
      }).strict(),
      writes: true,
      run: async (ctx, { jobId, entryId, ...patch }) => {
        findJob(ctx.db, jobId);
        const all = ctx.db.scheduleEntries;
        const own = all.filter((e) => e.jobId === jobId);
        const entry = {
          ...(entryId ? find(own, entryId, 'schedule entry') : {
            id: uid('se'), jobId, name: '', start: '', end: '', progress: 0, crewIds: [], sort: nextScheduleSort(all, jobId),
          }),
          ...patch,
        };
        if (!entry.name || !!entry.start !== !!entry.end || entry.start > entry.end) throw new Error('Give a name and a valid date range.');
        for (const id of patch.crewIds ?? []) find(ctx.db.team, id, 'team member');
        if (patch.dependsOn && sanitizeDependencies(entryId ? own : [...own, entry], entry.id, patch.dependsOn).length !== patch.dependsOn.length)
          throw new Error('Invalid, duplicate or cyclic predecessor.');
        await ctx.save({ ...ctx.db, scheduleEntries: entryId ? all.map((e) => e.id === entryId ? entry : e) : [...all, entry] });
        return entry;
      },
    }),
  ],
} satisfies PluginTools;
