import assert from 'node:assert/strict';
import { seed, readyDb } from '../src/seed';
import { annotate, library, targets } from '../src/plugins/documents/file-library';
import type { DocumentsDb } from '../src/plugins/documents/types';
import documents from '../src/plugins/documents/base';
const db = seed() as DocumentsDb;
const pkg = db.packages[0];
assert.ok(pkg);
const list = (d: DocumentsDb) => library(d, documents.fileUses!(d), targets(d, []));
assert.equal(list(db).length, 0);
const file = {
  fileId: 'f123',
  type: 'application/pdf',
  name: 'Quote.pdf',
  size: 12,
  uploaded: '2026-04-01T12:00:00Z',
};
pkg.sent = {
  at: file.uploaded,
  by: 'example',
  bundle: 'standard',
  copies: [
    { to: 'a', pdf: file },
    { to: 'b', pdf: file },
  ],
  snapshot: { ...file, fileId: 'snapshot' },
};
pkg.status = 'Sent';
assert.equal(list(db).length, 1);
const row = list(db)[0];
assert.match(row.name, /Issued/);
assert.equal(row.records[0].jobId, pkg.jobId);
pkg.signedCopy = { ...file, fileId: 'f124' };
assert.match(list(db)[1].name, /Signed/);
const choices = targets(db, []);
const linked = annotate(db, row, [' Plans ', 'plans'], [choices[0].key], choices);
assert.deepEqual(list(readyDb(linked) as DocumentsDb)[0].tags, ['plans']);
assert.ok(list(linked)[0].records.some((r) => r.key === choices[0].key));
assert.throws(() => annotate(linked, row, [], [], choices));
assert.throws(() => annotate(db, row, [], ['bogus'], choices));
assert.equal(list({ ...linked, packages: [] }).length, 0);
console.log('PASS library filing, deduplication, tags, links and stale edits');

import { collectPreviews } from '../src/documents/server/preview-storage';
const old = Date.now() - 7200000;
const suffix = '-' + 'a'.repeat(64);
const expired = old + suffix;
const removed: string[] = [];
await collectPreviews(
  {
    list: async (folder: string) => {
      assert.equal(folder, 'company/preview-tmp');
      return {
        data: [expired, Date.now() + suffix, 'pdf-' + suffix, '../' + expired, 'preview-' + suffix].map(
          (name) => ({ name, created_at: new Date(old).toISOString() }),
        ),
      };
    },
    remove: async (keys: string[]) => removed.push(...keys),
  } as unknown as Parameters<typeof collectPreviews>[0],
  'company',
);
assert.deepEqual(removed, ['company/preview-tmp/' + expired]);
const ref = {
  id: 'dropbox:id:test',
  name: 'Team drawing',
  source: 'dropbox' as const,
  records: [],
  tags: [],
  folders: [],
  links: [],
};
const shared = annotate(db, ref, ['plans'], [choices[0].key], choices);
assert.deepEqual(shared.libraryFiles?.at(-1), {
  id: ref.id,
  alias: ref.name,
  tags: ['plans'],
  links: [choices[0].key],
});
assert.equal(list(shared).at(-1)?.source, 'dropbox');
assert.throws(() => annotate(shared, ref, [], [], choices));
console.log('PASS temporary preview cleanup and Dropbox references');
