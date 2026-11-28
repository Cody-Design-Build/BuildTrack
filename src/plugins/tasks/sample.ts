// Sample tasks. Ones for jobs or contacts that aren't there are skipped.
import type { Db } from '../../data';
import type { Task } from './types';

const TASKS: Task[] = [
  { id: 't1', name: 'Follow up with client about the next steps for the project', partyId: 'c2', jobId: 'j6', due: '', type: 'Project Management', assignees: ['u1'], done: false },
  { id: 't2', name: 'Make an appointment with clients to be able to walk the project before starting it', partyId: 'c3', jobId: 'j9', due: '2026-12-02', type: 'Site Visit', assignees: ['u1','u2'], done: false },
  { id: 't3', name: 'Make an appointment with clients to be able to walk the project before starting it', partyId: 'c3', jobId: 'j10', due: '2026-12-09', type: 'Site Visit', assignees: ['u1'], done: false },
  { id: 't4', name: 'Order tile samples', partyId: 'c4', jobId: 'j7', due: '2026-12-04', type: 'Purchasing', assignees: ['u1'], done: false },
  { id: 't5', name: 'Vendor intake', partyId: 'v1', jobId: '', due: '', type: '', assignees: ['u1','u2','u3','u4'], done: false },
];

export const sampleTasks = (db: Pick<Db, 'jobs' | 'people' | 'accounts'>): Pick<Db, 'tasks'> => ({
  tasks: TASKS.filter((t) => (!t.jobId || db.jobs.some((j) => j.id === t.jobId)) && (!t.partyId || [...db.people, ...db.accounts].some((p) => p.id === t.partyId))),
});
