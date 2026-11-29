// A job's folder, from the company's template, for any member: inside the Jobs folder, safe to
// repeat and safe when two people ask at once. It never makes a second folder or a numbered copy:
// a folder that is already there (made by hand, or by an earlier try that stopped halfway) is
// adopted, and only its missing subfolders are made. Nothing is moved, renamed or deleted.
//
// The request names the folder by the name the template gives the job (the browser has the job
// and the template; this service reads no records), or by the Dropbox id BuildTrack stored for it.
// A stored id wins whatever the folder is called now and wherever it is inside the chosen folders,
// so a job renamed in BuildTrack, or its folder renamed or moved in Dropbox, keeps its folder. A
// stored id outside the chosen folders (moved out, or deleted: the two look the same) is refused
// as Outside, and nothing is made in its place: making a new one is the person's choice.
//
// Every name goes through ./names.ts before anything is written. Folders are made with
// create_folder_v2 and no autorename; a conflict means someone made it a moment ago, and that
// folder is the answer. What is returned is checked against the chosen folders as they are after
// the writes, like ./upload.ts's makeFolder.
//
// Dropbox calls, with R chosen folders and N subfolders (at most TEMPLATE_FOLDERS_MAX): R to find
// the chosen folders, 1 to find the job's folder (by id, or by name in Jobs), 1 page to list it if
// it is there (more only past 2,000 entries, at most LIST_PAGES), 1 to make it if not, 1 per
// missing subfolder, and R to check the result: at most 2R + N + 2. A new job with five subfolders
// and two chosen folders takes 11; one whose folders are all there, 6. Two people at once can add
// a lookup and a listing for a folder the other made first. The request counts once against the
// person's allowance (./throttle.ts), and each folder it makes comes out of their second allowance,
// with the lookups of `changes`, before anything is written.
import type { Folder, JobFolderReply, Roots, WantedFolder } from './api';
import { inside, lookup, Outside, resolveRoots, type Meta } from './confine';
import { call, DropboxError, type Session } from './dropbox';
import { childPath, findSubfolder, nameProblem } from './names';
import { slowDown } from './throttle';
import { UploadProblem } from './upload';

/** Pages of a job's folder read at most while looking for its subfolders: 10,000 entries. */
export const LIST_PAGES = 5;

const inTheWay = (name: string) => new UploadProblem(409, 'file_in_the_way', `There's a file called ${name} where its folder goes, so the folder can't be made. Rename or move the file in Dropbox.`);

const folderOf = (m: Meta): Folder => ({ id: m.id ?? '', name: m.name, path: m.path_display ?? '' });

/** Makes the folder at `path` (built here, and just found empty); when someone made it a moment ago, theirs is the answer. */
async function makeOrAdopt(s: Session, path: string, name: string): Promise<{ meta: Meta; made: boolean }> {
  try {
    const got = await call<{ metadata: Meta }>(s, 'files/create_folder_v2', { path, autorename: false });
    return { meta: got.metadata, made: true };
  } catch (e) {
    // someone made it between the lookup and now: theirs is the folder
    if (!(e instanceof DropboxError && e.kind === 'refused' && e.summary.startsWith('path/conflict'))) throw e;
    const now = await lookup(s, path);
    if (now?.['.tag'] === 'folder') return { meta: now, made: false };
    throw inTheWay(name);
  }
}

type Found = Meta & { id: string };

/** The folders directly in `folder`, by id. */
async function foldersIn(s: Session, folder: string): Promise<Found[]> {
  type Page = { entries: Meta[]; cursor: string; has_more: boolean };
  const found: Found[] = [];
  let page = await call<Page>(s, 'files/list_folder', { path: folder, limit: 2000 });
  for (let read = 1; ; read++) {
    found.push(...page.entries.filter((m): m is Found => m['.tag'] === 'folder' && !!m.id));
    if (!page.has_more || read >= LIST_PAGES) return found;
    page = await call<Page>(s, 'files/list_folder/continue', { cursor: page.cursor });
  }
}

/**
 * Makes or finds a job's folder and its template subfolders (see the top of this file). `writes`
 * takes the folders it would make from the person's allowance, all or none, and says how many
 * seconds until it can when it can't; then nothing is made and the request is refused.
 */
export async function ensureJobFolder(s: Session, roots: Roots, req: { name: string; folder?: string; subfolders: WantedFolder[] }, writes: (n: number) => number): Promise<JobFolderReply> {
  // every name first, so a name Dropbox can't take stops the request before anything is written
  for (const n of [...(req.folder ? [] : [req.name]), ...req.subfolders.map((w) => w.name)]) {
    const problem = nameProblem(n);
    if (problem) throw new UploadProblem(400, 'unwritable', `“${n}”: ${problem}`);
  }
  if (!roots.jobs) throw new UploadProblem(409, 'no_jobs_folder', 'Choose the Jobs folder in Settings → Files first: job folders are made inside it.');
  const before = await resolveRoots(s, roots);
  const jobs = before.find((r) => r.kind === 'jobs')!;

  // the job's folder: by its stored id, else the one of that name in Jobs, else none yet
  let job: Meta | null;
  let path = '';
  if (req.folder) {
    job = await lookup(s, req.folder);
    if (!job || job['.tag'] !== 'folder' || !inside(before, job.path_lower)) throw new Outside();
  } else {
    if (!jobs.pathLower) throw new UploadProblem(409, 'jobs_unreachable', `The Jobs folder, ${jobs.folder.name}, can no longer be reached in Dropbox. An owner or admin can choose it again in Settings → Files.`);
    const built = childPath(jobs.folder.path, req.name);
    if ('problem' in built) throw new UploadProblem(400, 'unwritable', built.problem);
    path = built.path;
    job = await lookup(s, path);
    if (job?.['.tag'] === 'file') throw inTheWay(req.name);
  }
  let have: Found[] = job ? await foldersIn(s, job.id!) : [];
  const missing = () => req.subfolders.filter((w) => !findSubfolder(have, w.name, w.id)).length;

  // what it would make is paid for before anything is written
  const toMake = (job ? 0 : 1) + missing();
  const wait = toMake ? writes(toMake) : 0;
  if (wait) throw new UploadProblem(429, 'too_many_requests', slowDown(wait));

  let made = false;
  if (!job) {
    const got = await makeOrAdopt(s, path, req.name);
    job = got.meta;
    made = got.made;
    // someone made it a moment ago: it may hold some subfolders already
    if (!made) have = await foldersIn(s, job.id!);
  }
  const jobPath = job.path_display ?? '';
  if (!job.id || !jobPath) throw new Outside();

  const subfolders: { key: string; meta: Meta; made: boolean }[] = [];
  for (const w of req.subfolders) {
    const found = findSubfolder(have, w.name, w.id);
    if (found) {
      subfolders.push({ key: w.key, meta: found, made: false });
      continue;
    }
    const built = childPath(jobPath, w.name);
    if ('problem' in built) throw new UploadProblem(400, 'unwritable', built.problem);
    // one at a time: Dropbox refuses many writes at once in one folder (too_many_write_operations)
    const got = await makeOrAdopt(s, built.path, w.name);
    have = [...have, { ...got.meta, id: got.meta.id ?? '' }];
    subfolders.push({ key: w.key, ...got });
  }

  // what is returned is inside the chosen folders as they are now, after the writes
  const after = await resolveRoots(s, roots);
  for (const m of [job, ...subfolders.map((x) => x.meta)]) if (!m.id || !inside(after, m.path_lower)) throw new Outside();
  return { folder: folderOf(job), made, subfolders: subfolders.map((x) => ({ key: x.key, folder: folderOf(x.meta), made: x.made })) };
}
