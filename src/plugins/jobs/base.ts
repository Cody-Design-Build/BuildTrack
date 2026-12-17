import type { Job, JobLink } from '../../data';
import { partyName } from '../../model';
import { jobHref } from '../../urls';
import { definePluginBase } from '../sdk';
import { defineSource, text } from '../../core/documents/data';
import { customerOf, partyFields } from '../../core/documents/merge';
import { longDate } from '../../core/documents/model';

/** sources/v1: the job at a glance, for a cover page or a contract's parties. */
const jobSummary = defineSource({
  id: 'job_summary',
  label: 'Job summary',
  about: 'The job: its name, site, customer, dates and status.',
  fields: {
    name: text('e.g. 2243 Lincoln Way'),
    address: text('The job site'),
    customer: text("The customer's name"),
    customer_address: text("The customer's address"),
    start: text('When it starts, e.g. March 3, 2027'),
    end: text('When it ends'),
    status: text('e.g. In Progress'),
  },
  build(db, at) {
    const job = db.jobs.find((j) => j.id === at.jobId);
    if (!job) return undefined;
    const customer = partyFields(db, customerOf(db, job.id));
    return { name: job.name, address: job.address, customer: customer.name, customer_address: customer.address, start: longDate(job.start), end: longDate(job.end), status: job.status };
  },
});

export default definePluginBase({
  id: 'buildtrack.jobs',
  name: 'Jobs',
  description: 'Jobs, their status and the people on them. Everything else hangs off a job.',
  core: true,
  collections: ['jobs', 'jobLinks'],
  dataSources: [jobSummary],
  notable: [{ collection: 'jobs', about: true, label: (j: Job) => j.name, href: (j) => jobHref(j.id) }],
  // a job link has no name of its own: say who it puts on which job
  describe: (e, db) => {
    if (e.collection === 'jobs' && e.op === 'update') {
      const a = e.before as Job | null;
      const b = e.after as Job | null;
      if (a && b && Boolean(a.closed) !== Boolean(b.closed)) {
        return `${b.closed ? 'Closed' : 'Reopened'} job ${b.name}`;
      }
    }
    if (e.collection !== 'jobLinks') return undefined;
    const l = (e.after ?? e.before) as JobLink;
    const who = partyName(db, l.partyId) || 'someone';
    const job = `job ${db.jobs.find((j) => j.id === l.jobId)?.name ?? l.jobId}`;
    if (e.op === 'insert') return `Linked ${who} to ${job} as ${l.role}`;
    return e.op === 'delete' ? `Removed ${who} from ${job}` : `Made ${who} ${l.role} on ${job}`;
  },
});
