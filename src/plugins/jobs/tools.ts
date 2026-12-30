// Agent tools for jobs (server only, see src/agent/sdk.ts).
import { z } from 'zod';
import { checkParty, defineTool, findJob, names, refuseIf, type PluginTools } from '../../agent/sdk';
import { JOB_ROLES, JOB_STATUSES, type JobStatus } from '../../data';
import { buildJob, putJob, putJobLink, setJobCustomer, whyNotJobLink, whyNotJobName } from '../../jobs';
import { buildPerson, putPerson } from '../../contacts';
import base from './base';

const STATUS = z.enum(JOB_STATUSES.map((s) => s.name) as [JobStatus, ...JobStatus[]]);

const jobFields = z.object({
  name: z.string().min(1).describe('e.g. "Oak Avenue Bathrooms"'),
  address: z.string().optional().describe('The job site'),
  status: STATUS.optional().describe('Default Lead'),
  start: z.string().optional().describe('yyyy-mm-dd'),
  end: z.string().optional().describe('yyyy-mm-dd'),
});

export default {
  plugin: base.id,
  tools: [
    defineTool({
      name: 'create_job',
      title: 'Add a job',
      description: 'Adds a job (a lead, an estimate or work under way), optionally with one existing customer. For owner setup use create_job_with_owners.',
      input: jobFields.extend({ customerId: z.string().optional() }),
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
      name: 'create_job_with_owners',
      title: 'Create a job with owners',
      description: 'Gather contact details and search existing contacts first. Create the job, add missing people and link all owners as customers in one save. No separate contact, link or note calls needed.',
      input: jobFields.extend({
        existingOwners: z.array(z.object({ id: z.string().min(1), name: z.string().trim().min(1) }).strict()).optional(),
        newOwners: z.array(z.object({
          firstName: z.string().trim().min(1),
          lastName: z.string().optional(),
          email: z.string().trim().email().optional(),
          phone: z.string().optional(),
          address: z.string().optional(),
        }).strict()).optional(),
      }),
      writes: true,
      run: async (ctx, { existingOwners = [], newOwners = [], ...fields }) => {
        const { db } = ctx;
        if (!existingOwners.length && !newOwners.length) throw Error('Include at least one owner.');
        refuseIf(whyNotJobName(db, fields.name));
        const job = buildJob(fields);
        let next = putJob(db, job);
        const labels = names(db);
        for (const owner of existingOwners) {
          checkParty(db, owner.id, 'owner');
          if (labels.party(owner.id) !== owner.name) throw Error('Refresh owner names before creating the job.');
          next = setJobCustomer(next, job.id, owner.id);
        }
        for (const fields of newOwners) {
          const person = buildPerson(fields);
          if (person.email && next.people.some(p => p.email?.trim().toLowerCase() === person.email.toLowerCase()))
            throw Error('An owner email is already in use. Check for an existing contact or shared address.');
          next = setJobCustomer(putPerson(next, person), job.id, person.id);
        }
        await ctx.save(next);
        return job;
      },
    }),
    defineTool({
      name: 'rename_and_create_job',
      title: 'Rename a job and create another at the same address',
      description: 'Use for a requested rename plus a separate new job at the same site. Both save together. Existing records stay with the original job. Supply verified current names and address.',
      input: z.object({
        jobId: z.string().min(1),
        currentName: z.string().min(1),
        renameTo: z.string().trim().min(1),
        address: z.string().min(1),
        newJobName: z.string().trim().min(1),
        newJobStatus: STATUS,
        customers: z.array(z.object({ id: z.string().min(1), name: z.string().min(1) })).describe('New job customers only. Use full person or account names.'),
      }),
      writes: true,
      run: async (ctx, a) => {
        const { db } = ctx;
        const job = findJob(db, a.jobId);
        if (job.name !== a.currentName || job.address !== a.address)
          throw Error('Job name or address changed. Refresh the proposal.');
        refuseIf(whyNotJobName(db, a.renameTo, job.id));
        refuseIf(whyNotJobName(putJob(db, { ...job, name: a.renameTo }), a.newJobName));
        const labels = names(db);
        for (const customer of a.customers) {
          checkParty(db, customer.id, 'customer');
          if (labels.party(customer.id) !== customer.name) throw Error('Refresh the new job customers.');
        }
        const renamed = { ...job, name: a.renameTo };
        const created = buildJob({ name: a.newJobName, address: a.address, status: a.newJobStatus });
        let next = putJob(putJob(ctx.db, renamed), created);
        for (const customer of a.customers) next = setJobCustomer(next, created.id, customer.id);
        await ctx.save(next);
        return { renamed, created };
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
