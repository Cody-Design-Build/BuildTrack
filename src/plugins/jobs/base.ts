import type { Job, JobLink } from '../../data';
import { partyName } from '../../model';
import { definePluginBase } from '../sdk';

export default definePluginBase({
  id: 'buildtrack.jobs',
  name: 'Jobs',
  description: 'Jobs, their status and the people on them. Everything else hangs off a job.',
  core: true,
  collections: ['jobs', 'jobLinks'],
  notable: [{ collection: 'jobs', about: true, label: (j: Job) => j.name, href: (j) => `/jobs?job=${j.id}` }],
  // a job link has no name of its own: say who it puts on which job
  describe: (e, db) => {
    if (e.collection !== 'jobLinks') return undefined;
    const l = (e.after ?? e.before) as JobLink;
    const who = partyName(db, l.partyId) || 'someone';
    const job = `job ${db.jobs.find((j) => j.id === l.jobId)?.name ?? l.jobId}`;
    if (e.op === 'insert') return `Linked ${who} to ${job} as ${l.role}`;
    return e.op === 'delete' ? `Removed ${who} from ${job}` : `Made ${who} ${l.role} on ${job}`;
  },
});
