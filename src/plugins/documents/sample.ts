// The sample draft package: Proposal 12-1 with a cover letter, the job's schedule and the
// construction agreement, for the Harper Household. Skipped when the proposal or its job isn't in the data.
import type { DocumentsDb } from './types';

export function samplePackages(db: Pick<DocumentsDb, 'jobs' | 'budgets' | 'people' | 'accounts'>): Pick<DocumentsDb, 'packages' | 'packageParts'> {
  const proposal = db.budgets.find((b) => b.id === 'bud-j12');
  if (!proposal || !db.jobs.some((j) => j.id === proposal.jobId)) return { packages: [], packageParts: [] };
  const to = [proposal.partyId].filter((id) => db.people.some((p) => p.id === id) || db.accounts.some((a) => a.id === id));
  const id = 'pk-j12';
  return {
    packages: [{
      id,
      jobId: proposal.jobId,
      name: 'Proposal 12-1 - Proposal + contract',
      about: { kind: 'proposal', id: proposal.id },
      to,
      layout: 'proposal-contract',
      status: 'Draft',
      created: '2026-11-24T09:30:00',
      createdBy: 'u1',
      updated: '2026-11-24T09:45:00',
    }],
    packageParts: [
      { id: 'pp-j12-1', packageId: id, part: { page: 'cover-letter' } },
      { id: 'pp-j12-2', packageId: id, part: { document: 'this' } },
      { id: 'pp-j12-3', packageId: id, part: { data: 'schedule_milestones' } },
      { id: 'pp-j12-4', packageId: id, part: { page: 'construction-agreement' } },
    ],
  };
}
