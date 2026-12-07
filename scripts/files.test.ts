// Tests BuildTrack's stored files, tags, links and standalone uploads (src/plugins/files/files.ts).
// Run with `node scripts/agent-test.mjs scripts/files.test.ts` (part of `npm run test:agent`).
import { isLinked, type StoredFile } from '../src/data';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { editBill } from '../src/core/money-out/bills';
import { NOTABLE, seed } from '../src/seed';
import {
  attachStoredFile,
  fileEntries,
  filesOn,
  linkedGroups,
  linkFiles,
  newTag,
  putTag,
  removeTag,
  searchEntries,
  standaloneStoredFileIds,
  storedRefId,
  storedSubject,
  subjectOf,
  tagCounts,
  tagFiles,
  tagFilesWithNew,
  tagGroups,
  typeOf,
  unlinkFiles,
  unlinkParty,
  untagFiles,
  whyNotLinkFiles,
  whyNotPutTag,
  whyNotTagFiles,
} from '../src/plugins/files/files';
import type { FilesDb } from '../src/plugins/files/types';

let passed = 0;
let failed = 0;
const check = (ok: unknown, what: string) => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}`);
};

const sample = seed() as FilesDb;
const [bill] = sample.bills;
const job2 = sample.jobs.find((j) => j.id !== bill.jobId)!;
const person = sample.people[0];

const file = (fileId: string, name: string, type: string, uploaded: string): StoredFile => ({
  fileId,
  name,
  type,
  size: 4096,
  uploaded,
});

const lien = file('f-lien', 'Lien release.pdf', 'application/pdf', '2026-11-20T09:00:00Z');
const photo = file('f-photo', 'Site photo.jpg', 'image/jpeg', '2026-11-22T11:00:00Z');
const legacyDropbox = file('dropbox:id:old-plans', 'Legacy Plans.pdf', 'application/pdf', '2026-11-18T10:00:00Z');

const usesOf = (db: FilesDb) => PLUGIN_BASES.flatMap((p) => p.fileUses?.(db) ?? []);
const entriesOf = (db: FilesDb) => fileEntries(db, NOTABLE, usesOf(db));

// 1. Stored attachments & legacy Dropbox tolerance
let db = editBill(sample, bill.id, () => ({ attachments: [lien, legacyDropbox] })) as FilesDb;
let entries = entriesOf(db);
check(entries.length === 1 && entries[0].ref === storedRefId(lien.fileId), 'fileEntries lists stored attachments and ignores legacy dropbox: attachments without error');
check(isLinked(legacyDropbox.fileId) && !isLinked(lien.fileId), 'isLinked identifies legacy dropbox: fileIds');
check(typeOf('Floor.PDF') === 'application/pdf' && typeOf('Photo.JPG') === 'image/jpeg' && typeOf('notes.txt') === '', 'typeOf infers PDF and image MIME types from filename');

// 2. Standalone stored file attached from Local Files
db = attachStoredFile(db, NOTABLE, photo, { collection: 'jobs', id: job2.id });
entries = entriesOf(db);
check(entries.length === 2 && entries.some((e) => e.ref === storedRefId(photo.fileId)), 'attachStoredFile registers a standalone stored file visible in fileEntries');
check(standaloneStoredFileIds(db).join() === photo.fileId, 'standaloneStoredFileIds tracks standalone stored files for filesInUse');

// 3. Tagging & tag management
const survey = { ...newTag(), name: 'Survey', color: 'teal' as const, description: 'Site surveys' };
check(whyNotPutTag(db, { ...survey, name: '' }).includes('name'), 'whyNotPutTag rejects empty tag names');
db = putTag(db, survey);
check(db.fileTags.some((t) => t.id === survey.id && t.name === 'Survey'), 'putTag creates a new tag');
check(whyNotPutTag(db, { ...newTag(), name: 'survey' }).includes('already'), 'whyNotPutTag rejects duplicate tag names case-insensitively');

const lienSubj = storedSubject(lien);
const photoSubj = subjectOf(entries.find((e) => e.ref === storedRefId(photo.fileId))!);
check(whyNotTagFiles(db, [lienSubj], ['no-tag']).includes('no tag'), 'whyNotTagFiles rejects unknown tags');
db = tagFiles(db, [lienSubj, photoSubj], ['tag-plans', survey.id]);
entries = entriesOf(db);
check(tagCounts(entries).get('tag-plans') === 2 && tagCounts(entries).get(survey.id) === 2, 'tagFiles tags multiple stored files and tagCounts reflects them');

const quickTag = { ...newTag(), name: 'Urgent', color: 'red' as const, description: 'Needs attention' };
db = tagFilesWithNew(db, quickTag, [lienSubj]);
check(db.fileTags.some((t) => t.id === quickTag.id) && entriesOf(db).find((e) => e.ref === lienSubj.id)?.tags.some((t) => t.id === quickTag.id), 'tagFilesWithNew creates a tag and applies it in one update');

db = untagFiles(db, [photoSubj], [survey.id]);
check(tagCounts(entriesOf(db)).get(survey.id) === 1, 'untagFiles removes a tag from a file');

db = removeTag(db, quickTag.id);
check(!db.fileTags.some((t) => t.id === quickTag.id) && !db.fileTaggings.some((t) => t.tag === quickTag.id), 'removeTag deletes the tag and its taggings');

// 4. Linking, unlinking, search & grouping
check(whyNotLinkFiles(db, NOTABLE, [lienSubj], { collection: 'jobs', id: 'no-such' }).includes('no jobs'), 'whyNotLinkFiles rejects missing target records');
db = linkFiles(db, NOTABLE, [lienSubj], { collection: 'jobs', id: job2.id });
db = linkFiles(db, NOTABLE, [lienSubj], { collection: 'people', id: person.id });
entries = entriesOf(db);

const onJob2 = filesOn(entries, { collection: 'jobs', id: job2.id });
check(onJob2.length === 2 && onJob2[0].entry.file.fileId === photo.fileId && onJob2[1].entry.file.fileId === lien.fileId, 'filesOn lists linked and standalone files on a job, newest first');
check(searchEntries(db, entries, 'survey').length === 1 && searchEntries(db, entries, 'lien').length === 1, 'searchEntries matches by tag name or file name');
check(linkedGroups(db, entries).length >= 2 && tagGroups(db, entries).some((g) => g.id === 'tag-plans' && g.rows.length === 2), 'linkedGroups and tagGroups group stored files cleanly');

db = unlinkFiles(db, NOTABLE, [lienSubj], { collection: 'jobs', id: job2.id });
check(filesOn(entriesOf(db), { collection: 'jobs', id: job2.id }).length === 1, 'unlinkFiles removes a link from a record');

db = unlinkParty(db, person.id);
check(!db.fileLinks.some((l) => l.to.collection === 'people' && l.to.id === person.id), 'unlinkParty removes links when a person is deleted');

console.log(`\n${passed} ✓, ${failed} ✗`);
if (failed) process.exit(1);
