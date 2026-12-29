// Tests point-in-time backup reconstruction, hourly/daily restore point bucketing,
// named checkpoint preservation, and filesInUse protection (src/core/history/backups.ts).
// Run with `node scripts/agent-test.mjs scripts/backups.test.ts`.

import {
  backupFilename,
  backupsArea,
  buildRestorePoints,
  diffBackupSummary,
  mergeCheckpointsOnRestore,
  reconstructDbAtSeq,
  summarizeDbCounts,
} from '../src/core/history/backups';
import type { ResolvedEntry } from '../src/core/history/source';
import type { BackupCheckpoint, Job } from '../src/data';
import { META, SCHEMA } from '../src/records';
import { readBackup, readyDb, seed } from '../src/seed';

let passed = 0;
let failed = 0;

function check(cond: unknown, label: string, detail?: string): void {
  if (cond) {
    passed++;
    console.log(`✓ ${label}`);
  } else {
    failed++;
    console.error(`✗ ${label}${detail ? `: ${detail}` : ''}`);
  }
}

const mkEntry = (partial: Partial<ResolvedEntry> & Pick<ResolvedEntry, 'seq' | 'collection' | 'recordId' | 'op' | 'at' | 'changeId'>): ResolvedEntry => ({
  before: null,
  after: null,
  by: null,
  clientId: null,
  description: null,
  context: null,
  who: { name: 'Dana Cole' },
  via: { kind: 'person' },
  ...partial,
});

// 1. Seed baseline and simulate sequential edits
const db0 = seed();
const origJob = db0.jobs[0];
const editedJob: Job = { ...origJob, name: 'Renamed Job v2', status: 'In Progress' };
const addedJob: Job = {
  id: 'j-new-99',
  name: 'Brand New ADU',
  address: '99 Oak St',
  status: 'Lead',
  total: 50000,
  projectedCost: 40000,
  start: '2026-12-01',
  end: '',
  progress: 0,
};
const deletedJob = db0.jobs[1];

const cp1: BackupCheckpoint = {
  id: 'cp-1',
  name: 'Before Q4 cleanup',
  createdAt: '2026-12-02T12:00:00.000Z',
  createdBy: 'Dana Cole',
  counts: summarizeDbCounts(db0),
  file: {
    fileId: 'bk-file-1',
    name: 'buildtrack-checkpoint-before-q4-cleanup-2026-12-02-1200.json',
    type: 'application/json',
    size: 42000,
    uploaded: '2026-12-02T12:00:00.000Z',
  },
};

// Current state after:
// - seq 10 (3 days ago): rename origJob -> v1
// - seq 20 (3 hours ago): rename origJob v1 -> v2, update companyName
// - seq 21 (3 hours ago): schema change (ignored)
// - seq 30 (1 hour ago): insert addedJob, delete deletedJob, insert checkpoint (ignored)
const currentDb = {
  ...db0,
  companyName: 'Renamed Co.',
  jobs: [...db0.jobs.filter((j) => j.id !== deletedJob.id).map((j) => (j.id === origJob.id ? editedJob : j)), addedJob],
  backupCheckpoints: [cp1],
};

const now = new Date('2026-12-02T15:30:00.000Z');
const entries: ResolvedEntry[] = [
  mkEntry({
    seq: 32,
    collection: 'backupCheckpoints',
    recordId: cp1.id,
    op: 'insert',
    before: null,
    after: cp1,
    at: '2026-12-02T14:40:00.000Z',
    changeId: 'ch-cp',
    description: 'Saved backup checkpoint "Before Q4 cleanup"',
  }),
  mkEntry({
    seq: 31,
    collection: 'jobs',
    recordId: deletedJob.id,
    op: 'delete',
    before: deletedJob,
    after: null,
    at: '2026-12-02T14:25:00.000Z',
    changeId: 'ch-3',
    description: `Deleted ${deletedJob.name}`,
    who: { name: 'Jordan Ellis' },
  }),
  mkEntry({
    seq: 30,
    collection: 'jobs',
    recordId: addedJob.id,
    op: 'insert',
    before: null,
    after: addedJob,
    at: '2026-12-02T14:20:00.000Z',
    changeId: 'ch-3',
    description: `Added ${addedJob.name}`,
    who: { name: 'Jordan Ellis' },
  }),
  mkEntry({
    seq: 21,
    collection: SCHEMA,
    recordId: 'collections',
    op: 'update',
    before: ['jobs'],
    after: ['jobs', 'backupCheckpoints'],
    at: '2026-12-02T12:15:00.000Z',
    changeId: 'ch-schema',
  }),
  mkEntry({
    seq: 20,
    collection: META,
    recordId: 'companyName',
    op: 'update',
    before: db0.companyName,
    after: 'Renamed Co.',
    at: '2026-12-02T12:10:00.000Z',
    changeId: 'ch-2',
    description: 'Renamed company',
  }),
  mkEntry({
    seq: 19,
    collection: 'jobs',
    recordId: origJob.id,
    op: 'update',
    before: { ...origJob, name: 'Renamed Job v1' },
    after: editedJob,
    at: '2026-12-02T12:05:00.000Z',
    changeId: 'ch-2',
    description: 'Updated job to v2',
  }),
  mkEntry({
    seq: 10,
    collection: 'jobs',
    recordId: origJob.id,
    op: 'update',
    before: origJob,
    after: { ...origJob, name: 'Renamed Job v1' },
    at: '2026-11-28T10:00:00.000Z',
    changeId: 'ch-1',
    description: 'Updated job to v1',
  }),
];

// 2. Restore point bucketing (hourly within 48h, daily beyond 48h, ignores $schema & backupCheckpoints)
const points = buildRestorePoints(entries, now);
check(points.length === 3, `builds 3 restore points (got ${points.length})`);
check(
  points[0].granularity === 'hourly' && points[0].seq === 31 && points[0].changeCount === 1 && points[0].actors.includes('Jordan Ellis'),
  'most recent bucket is hourly (seq 31, 1 logical change across 2 row edits)',
);
check(
  points[1].granularity === 'hourly' && points[1].seq === 20,
  'second bucket is hourly (seq 20, ignoring $schema seq 21)',
);
check(
  points[2].granularity === 'daily' && points[2].seq === 10,
  'older bucket (>48h) is daily (seq 10)',
);

// 3. Point-in-time reconstruction at seq 20 (after ch-2, before ch-3)
const atSeq20 = reconstructDbAtSeq(currentDb, entries, 20);
check(!atSeq20.jobs.some((j) => j.id === addedJob.id), 'reconstruct at seq 20 removes inserted job from seq 30');
check(atSeq20.jobs.some((j) => j.id === deletedJob.id), 'reconstruct at seq 20 brings back deleted job from seq 31');
check(atSeq20.jobs.find((j) => j.id === origJob.id)?.name === 'Renamed Job v2', 'reconstruct at seq 20 keeps v2 edit');
check(atSeq20.companyName === 'Renamed Co.', 'reconstruct at seq 20 keeps companyName from seq 20');
check(atSeq20.backupCheckpoints.length === 1 && atSeq20.backupCheckpoints[0].id === cp1.id, 'reconstruct preserves named checkpoints');

// 4. Point-in-time reconstruction at seq 10 (after ch-1, before ch-2)
const atSeq10 = reconstructDbAtSeq(currentDb, entries, 10);
check(atSeq10.jobs.find((j) => j.id === origJob.id)?.name === 'Renamed Job v1', 'reconstruct at seq 10 rewinds job to v1');
check(atSeq10.companyName === db0.companyName, 'reconstruct at seq 10 rewinds $meta companyName');

// 5. Point-in-time reconstruction at seq 0 (before all entries -> exact db0 state except preserved checkpoint)
const atSeq0 = reconstructDbAtSeq(currentDb, entries, 0);
check(atSeq0.jobs.find((j) => j.id === origJob.id)?.name === origJob.name, 'reconstruct at seq 0 rewinds all the way to original job name');
check(atSeq0.jobs.length === db0.jobs.length, 'reconstruct at seq 0 restores exact job count');

// 6. Round-trip through readBackup() + readyDb()
const roundTripped = readyDb(readBackup(JSON.stringify(atSeq10)));
check(roundTripped.jobs.length === atSeq10.jobs.length && roundTripped.companyName === db0.companyName, 'reconstructed backup passes readBackup() / readyDb()');

// 7. mergeCheckpointsOnRestore preserves checkpoints from both current and restored Db
const cp2: BackupCheckpoint = { ...cp1, id: 'cp-2', name: 'Later checkpoint', createdAt: '2026-12-02T15:00:00.000Z' };
const merged = mergeCheckpointsOnRestore({ ...currentDb, backupCheckpoints: [cp2] }, { ...db0, backupCheckpoints: [cp1] });
check(merged.backupCheckpoints.length === 2 && merged.backupCheckpoints[0].id === 'cp-2', 'mergeCheckpointsOnRestore keeps checkpoints from both and sorts newest-first');

// 8. diffBackupSummary, backupFilename, filesInUse, describe
const diff = diffBackupSummary(currentDb, { ...db0, jobs: db0.jobs.slice(0, 5) });
check(diff.lines.some((l) => l.startsWith('Jobs:')), 'diffBackupSummary reports human-readable job count change');
check(backupFilename('2026-12-02T13:05:00Z', 'Before Import!').includes('buildtrack-checkpoint-before-import-'), 'backupFilename builds clean checkpoint slug');
check(backupsArea.filesInUse?.(currentDb).includes('bk-file-1'), 'backupsArea.filesInUse protects checkpoint files from pruning');
check(
  backupsArea.describe?.({ collection: 'backupCheckpoints', recordId: cp1.id, op: 'insert', before: null, after: cp1 }, currentDb) ===
    'Saved backup checkpoint "Before Q4 cleanup"',
  'backupsArea.describe formats checkpoint save for History',
);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
