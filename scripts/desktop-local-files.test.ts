// Tests BuildTrack Local Companion's confined Local Files backend (desktop/src/local-files.ts),
// IPC handlers (desktop/src/ipc.ts), and standalone stored file attachment in buildtrack.files.
// Run with `node scripts/agent-test.mjs scripts/desktop-local-files.test.ts`.
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLocalDb } from '../desktop/src/db';
import { createIpcHandlers, IpcValidationError } from '../desktop/src/ipc';
import {
  buildLocalRoots,
  detectMirrorRecordRef,
  listLocalDirectory,
  LocalFilesError,
  MAX_TEXT_PREVIEW_BYTES,
  parseWatchedRoots,
  readLocalFileBytes,
  readLocalFilePreview,
  resolveAllowedPath,
} from '../desktop/src/local-files';
import { attachStoredFile, fileEntries, standaloneStoredFileIds, storedRefId } from '../src/plugins/files/files';
import filesBase from '../src/plugins/files/base';
import type { FilesDb } from '../src/plugins/files/types';
import { notableOf, seed } from '../src/seed';
import { PLUGIN_BASES } from '../src/plugins/bases';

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

async function rejectsCode(fn: () => Promise<unknown>, code: string): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (err) {
    return err instanceof LocalFilesError && err.code === code;
  }
}

const rootTmp = mkdtempSync(join(tmpdir(), 'bt-local-files-'));

try {
  const mirrorDir = join(rootTmp, 'BuildTrack');
  const watchedDir = join(rootTmp, 'WatchedPlans');
  const outsideDir = join(rootTmp, 'SecretOutside');

  mkdirSync(join(mirrorDir, 'jobs', 'maple-st'), { recursive: true });
  mkdirSync(join(mirrorDir, '.agents', 'skills'), { recursive: true });
  mkdirSync(join(watchedDir, 'Subfolder'), { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  const jobBriefPath = join(mirrorDir, 'jobs', 'maple-st', 'BRIEF.md');
  writeFileSync(
    jobBriefPath,
    '---\nid: "job-1"\nname: "Maple St"\n---\n\n# Maple St Brief\n\nAll framing complete.\n',
    'utf8',
  );
  writeFileSync(join(mirrorDir, '.DS_Store'), 'junk');
  writeFileSync(join(mirrorDir, '.agents', 'skills', 'SKILL.md'), '# Skill');

  const pngBytes = Buffer.from(
    '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8ffff3f0005fe02fea73581840000000049454e44ae426082',
    'hex',
  );
  const imgPath = join(watchedDir, 'site-photo.png');
  writeFileSync(imgPath, pngBytes);

  const pdfPath = join(watchedDir, 'FloorPlan.pdf');
  writeFileSync(pdfPath, '%PDF-1.4\n%fake\n', 'utf8');

  const bigTextPath = join(watchedDir, 'huge.log');
  writeFileSync(bigTextPath, 'A'.repeat(MAX_TEXT_PREVIEW_BYTES + 1024), 'utf8');

  const outsideFile = join(outsideDir, 'private.txt');
  writeFileSync(outsideFile, 'TOP SECRET', 'utf8');

  const escapeSymlink = join(watchedDir, 'escape.txt');
  symlinkSync(outsideFile, escapeSymlink);

  // 1. Roots construction & parsing
  const roots = await buildLocalRoots(mirrorDir, [{ id: 'root_plans', label: 'WatchedPlans', path: watchedDir }]);
  check(
    roots.length === 2 &&
      roots[0].kind === 'mirror' &&
      roots[0].exists &&
      roots[1].kind === 'watched' &&
      roots[1].exists,
    'buildLocalRoots constructs mirror and watched roots with existence flags',
  );
  check(
    parseWatchedRoots('not-json').length === 0 && parseWatchedRoots(null).length === 0,
    'parseWatchedRoots safely ignores null or malformed JSON',
  );

  // 2. Strict root confinement (outside path, .. traversal, symlink escape, null byte)
  check(
    await rejectsCode(() => resolveAllowedPath(outsideFile, roots), 'OUTSIDE_ROOTS'),
    'resolveAllowedPath refuses files outside watched roots',
  );
  check(
    await rejectsCode(() => resolveAllowedPath(join(watchedDir, '..', 'SecretOutside', 'private.txt'), roots), 'OUTSIDE_ROOTS'),
    'resolveAllowedPath refuses .. traversal outside watched roots',
  );
  check(
    await rejectsCode(() => resolveAllowedPath(escapeSymlink, roots), 'OUTSIDE_ROOTS'),
    'resolveAllowedPath refuses symlink escaping outside watched roots',
  );
  check(
    await rejectsCode(() => resolveAllowedPath(`${imgPath}\0.png`, roots), 'INVALID_PATH'),
    'resolveAllowedPath refuses null bytes in path',
  );

  // 3. Directory listing (OS junk hidden, dotfiles gated by showHidden, escaping symlink omitted, dirs first)
  const mirrorListingDefault = await listLocalDirectory(mirrorDir, roots);
  check(
    mirrorListingDefault.entries.length === 1 && mirrorListingDefault.entries[0].name === 'jobs',
    'listLocalDirectory hides OS junk (.DS_Store) and dotfiles (.agents) by default',
  );
  const mirrorListingHidden = await listLocalDirectory(mirrorDir, roots, { showHidden: true });
  check(
    mirrorListingHidden.entries.some((e) => e.name === '.agents') &&
      !mirrorListingHidden.entries.some((e) => e.name === '.DS_Store'),
    'listLocalDirectory reveals .agents when showHidden is true while still hiding .DS_Store',
  );
  const watchedListing = await listLocalDirectory(watchedDir, roots);
  check(
    watchedListing.entries[0].isDir &&
      watchedListing.entries[0].name === 'Subfolder' &&
      !watchedListing.entries.some((e) => e.name === 'escape.txt'),
    'listLocalDirectory sorts folders first and omits symlinks escaping the watched root',
  );

  // 4. Previews (Markdown + mirrorRecord detection, Image dataUrl, PDF metadata, truncated text)
  const mdPreview = await readLocalFilePreview(jobBriefPath, roots);
  check(
    mdPreview.kind === 'markdown' &&
      mdPreview.text?.includes('Maple St Brief') &&
      mdPreview.mirrorRecord?.collection === 'jobs' &&
      mdPreview.mirrorRecord?.id === 'job-1',
    'readLocalFilePreview returns markdown text and detects mirrored job record ref',
  );
  check(
    detectMirrorRecordRef('projects/siding/README.md', '---\nid: proj-7\n---\n# Siding')?.id === 'proj-7' &&
      detectMirrorRecordRef('contacts/alice.md', '---\nid: p-1\n---') === null,
    'detectMirrorRecordRef resolves jobs/ and projects/ frontmatter ids only',
  );
  const imgPreview = await readLocalFilePreview(imgPath, roots);
  check(
    imgPreview.kind === 'image' &&
      imgPreview.mimeType === 'image/png' &&
      Boolean(imgPreview.dataUrl?.startsWith('data:image/png;base64,')),
    'readLocalFilePreview encodes image files as base64 data URLs',
  );
  const pdfPreview = await readLocalFilePreview(pdfPath, roots);
  check(
    pdfPreview.kind === 'pdf' && pdfPreview.mimeType === 'application/pdf' && !pdfPreview.text,
    'readLocalFilePreview classifies PDF files without dumping binary text',
  );
  const bigPreview = await readLocalFilePreview(bigTextPath, roots);
  check(
    bigPreview.kind === 'text' && bigPreview.truncated === true && (bigPreview.text?.length ?? 0) === MAX_TEXT_PREVIEW_BYTES,
    'readLocalFilePreview truncates oversized text files at MAX_TEXT_PREVIEW_BYTES',
  );

  // 5. Byte read & size cap for explicit BuildTrack upload
  const pdfBytes = await readLocalFileBytes(pdfPath, roots);
  check(
    pdfBytes.name === 'FloorPlan.pdf' &&
      pdfBytes.mimeType === 'application/pdf' &&
      Buffer.from(pdfBytes.base64, 'base64').toString('utf8').startsWith('%PDF-1.4'),
    'readLocalFileBytes returns base64 payload for allowed file',
  );
  check(
    await rejectsCode(() => readLocalFileBytes(bigTextPath, roots, 1024), 'TOO_LARGE'),
    'readLocalFileBytes enforces maxBytes size limit',
  );

  // 6. IPC handler integration (add/remove watched root, confined open/reveal, validation)
  const dbPath = join(rootTmp, 'local.db');
  const localDb = openLocalDb(dbPath);
  localDb.setSetting('workspacePath', mirrorDir);
  let openedPath = '';
  let revealedPath = '';
  const ipc = createIpcHandlers(
    localDb,
    { version: '1.2.0', dbPath },
    {
      onPickLocalFolder: async () => watchedDir,
      onOpenLocalPath: async (p) => { openedPath = p; },
      onRevealLocalPath: async (p) => { revealedPath = p; },
    },
  );

  const initialRoots = await ipc.listLocalRoots();
  check(initialRoots.length === 1 && initialRoots[0].id === 'mirror', 'IPC listLocalRoots starts with BuildTrack Mirror');

  const added = await ipc.pickAndAddLocalRoot();
  check(!added.canceled && added.roots.length === 2 && added.root?.path === watchedDir, 'IPC pickAndAddLocalRoot persists watched folder');

  await ipc.openLocalPath(pdfPath);
  await ipc.revealLocalPath(imgPath);
  check(openedPath.endsWith('FloorPlan.pdf') && revealedPath.endsWith('site-photo.png'), 'IPC openLocalPath and revealLocalPath invoke hooks with confined realpaths');

  let openBlocked = false;
  try {
    await ipc.openLocalPath(outsideFile);
  } catch (err) {
    openBlocked = err instanceof LocalFilesError && err.code === 'OUTSIDE_ROOTS';
  }
  check(openBlocked, 'IPC openLocalPath blocks paths outside watched folders before invoking shell');

  let badInputBlocked = false;
  try {
    await ipc.listLocalDir({ dirPath: '', showHidden: 'nope' });
  } catch (err) {
    badInputBlocked = err instanceof IpcValidationError;
  }
  check(badInputBlocked, 'IPC listLocalDir validates input shape');

  const removed = await ipc.removeLocalRoot(added.root!.id);
  check(removed.ok && removed.roots.length === 1 && removed.roots[0].id === 'mirror', 'IPC removeLocalRoot removes watched folder');

  const hideMirror = await ipc.removeLocalRoot('mirror');
  check(hideMirror.ok && hideMirror.roots.length === 0, 'IPC removeLocalRoot allows hiding the default BuildTrack Mirror root');
  localDb.close();

  // 7. Standalone stored file attachment in buildtrack.files (attachStoredFile + fileEntries + filesInUse)
  const baseDb = seed() as FilesDb;
  const notable = notableOf(PLUGIN_BASES);
  const firstJob = baseDb.jobs[0];
  const storedFile = {
    fileId: 'local-upload-001',
    name: 'FloorPlan.pdf',
    type: 'application/pdf',
    size: 2048,
    uploaded: '2026-12-01T16:00:00Z',
  };
  const attachedDb = attachStoredFile(baseDb, notable, storedFile, { collection: 'jobs', id: firstJob.id });
  const entries = fileEntries(attachedDb, notable, []);
  const uploadedEntry = entries.find((e) => e.ref === storedRefId(storedFile.fileId));
  const inUse = filesBase.filesInUse ? filesBase.filesInUse(attachedDb) : [];

  check(
    Boolean(uploadedEntry) &&
      uploadedEntry?.file.fileId === 'local-upload-001' &&
      uploadedEntry?.places.some((p) => p.record.collection === 'jobs' && p.record.id === firstJob.id),
    'attachStoredFile makes standalone uploaded file visible in fileEntries under target job',
  );
  check(
    standaloneStoredFileIds(attachedDb).includes('local-upload-001') && inUse.includes('local-upload-001'),
    'buildtrack.files filesInUse keeps standalone uploaded files from IndexedDB pruning',
  );
} finally {
  rmSync(rootTmp, { recursive: true, force: true });
}

console.log(`\ndesktop-local-files: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
