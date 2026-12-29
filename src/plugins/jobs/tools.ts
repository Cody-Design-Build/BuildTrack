// Agent tools for jobs (server only, see src/agent/sdk.ts).
import { z } from 'zod';
import { checkParty, defineTool, findJob, names, refuseIf, type PluginTools } from '../../agent/sdk';
import { JOB_ROLES, JOB_STATUSES, type JobStatus } from '../../data';
import { buildJob, putJob, putJobLink, setJobCustomer, whyNotJobLink, whyNotJobName } from '../../jobs';
import base from './base';

const STATUS = z.enum(JOB_STATUSES.map((s) => s.name) as [JobStatus, ...JobStatus[]]);

export default {
  plugin: base.id,
  tools: [
    defineTool({
      name: 'create_job',
      title: 'Add a job',
      description: 'Adds a job (a lead, an estimate or work under way), optionally with its customer (a person or account id).',
      input: z.object({
        name: z.string().min(1).describe('e.g. "Oak Avenue Bathrooms"'),
        address: z.string().optional().describe('The job site'),
        status: STATUS.optional().describe('Default Lead'),
        customerId: z.string().optional(),
        start: z.string().optional().describe('yyyy-mm-dd'),
        end: z.string().optional().describe('yyyy-mm-dd'),
      }),
      writes: true,
      run: async (ctx, a) => {
        refuseIf(whyNotJobName(ctx.db, a.name));
        if (a.customerId) checkParty(ctx.db, a.customerId, 'customer');
        const job = buildJob({ name: a.name, address: a.address, status: a.status, start: a.start, end: a.end });
        await ctx.save(setJobCustomer(putJob(ctx.db, job), job.id, a.customerId ?? ''));
        return job;
      },
    }),
    defineTool({
      name: 'update_job',
      title: 'Change a job',
      description: "Changes a job's status, name, address, dates, percent complete, or closes/reopens it.",
      input: z.object({
        jobId: z.string(),
        status: STATUS.optional(),
        name: z.string().optional(),
        address: z.string().optional(),
        start: z.string().optional(),
        end: z.string().optional(),
        progress: z.number().min(0).max(100).optional(),
        closed: z.boolean().optional().describe('Set true to close the job (hides from active lists/alerts without changing pipeline status) or false to reopen it'),
        closedReason: z.string().optional().describe('Optional reason when closing the job (cleared automatically on reopen)'),
      }),
      writes: true,
      run: async (ctx, { jobId, ...patch }) => {
        const job = findJob(ctx.db, jobId);
        if (patch.name !== undefined) refuseIf(whyNotJobName(ctx.db, patch.name, jobId));
        const next = buildJob(patch, job);
        await ctx.save(putJob(ctx.db, next));
        return next;
      },
    }),
    defineTool({
      name: 'link_to_job',
      title: 'Put someone on a job',
      description: `Links a person or account to a job with a role, e.g. Architect or Subcontractor. Roles: ${JOB_ROLES.join(', ')} (or another).`,
      input: z.object({ jobId: z.string(), partyId: z.string(), role: z.string() }),
      writes: true,
      run: async (ctx, { jobId, partyId, role }) => {
        findJob(ctx.db, jobId);
        checkParty(ctx.db, partyId);
        refuseIf(whyNotJobLink(ctx.db, { jobId, partyId, role }));
        const next = putJobLink(ctx.db, { jobId, partyId, role });
        await ctx.save(next);
        const n = names(ctx.db);
        return { ...next.jobLinks[next.jobLinks.length - 1], job: n.job(jobId), who: n.party(partyId) };
      },
    }),
  ],
} satisfies PluginTools;
