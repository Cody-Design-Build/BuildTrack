// A job's folder, from the company's template, for any member: inside the Jobs folder, safe to
// repeat and safe when two people ask at once. It never makes a second folder or a numbered copy:
// a folder that is already there (made by hand, or by an earlier try that stopped halfway) is
// adopted, and only its missing subfolders are made. Nothing is moved, renamed or deleted.
//
// The request names the folder by the name the template gives the job (the browser has the job
// and the template; this service reads no records), or by the Dropbox id BuildTrack stored for it.
// A stored id wins whatever the folder is called now and wherever it is inside the chosen folders,
// so a job renamed in BuildTrack, or its folder renamed or moved in Dropbox, keeps its folder. A
// stored id outside the chosen folders (moved out, or deleted: the two look the same), or one that
// is a chosen folder itself, is refused as Outside, and nothing is made in its place: making a new
// one is the person's choice.
//
// Every name goes through ./names.ts before anything is written. A folder found or chosen that
// the browser names as another job's (`others`) is refused before anything is listed or made in
// it: two jobs never share a folder. Folders are made with create_folder_v2 and no autorename; a
// conflict means someone made it a moment ago, and that folder is the answer.
//
// The job's folder, made or found, is read by its id and then checked against the folders chosen
// now (./confine.ts) before any subfolder is made in it. Dropbox makes folders by path, so Jobs
// renamed or moved between the lookup and the write gets the job's folder made at its old path,
// outside the chosen folders: then the request stops there, with that one folder (and the parent
// Dropbox makes for it), as New folder does. Jobs renamed while the subfolders are being made can
// still leave the rest of them at the old path; what is returned is checked against the chosen
// folders again after the writes, so none of it is handed back.
//
// Dropbox calls, with R chosen folders and N subfolders (at most TEMPLATE_FOLDERS_MAX):
// - a stored id: 1 + R to read and confine it, 1 page to list it (more only past 2,000 entries, at
//   most LIST_PAGES), 1 per missing subfolder, R to check the result: 2R + 2 + (missing).
// - by name: 1 for Jobs, 1 for the name; if there, 1 + R to confine it and 1 page; if not, 1 to make
//   it and 1 + R to confine it. Then the missing subfolders and R: at most 2R + N + 4.
// A new job with five subfolders and two chosen folders takes 13; one whose folders are all there,
// 6 by id or 8 by name. Two people at once add, for each folder the other made first, the lookup
// after the conflict, and one listing when that was the job's folder: at most 2R + 2N + 6. A
// request refused for the allowance has cost at most R + 4 (R + 2 by id). It counts once against
// the person's allowance (./throttle.ts), and the folders it would make come out of FOLDER_BURST
// below, all or none, before anything is written.
import type { Folder, JobFolderReply, Roots, WantedFolder } from './api';
import { confined, inside, isChosen, lookup, Outside, resolveRoots, type Meta } from './confine';
import { call, DropboxError, type Session } from './dropbox';
import { childPath, findSubfolder, nameProblem } from './names';
import { slowDown } from './throttle';
import { UploadProblem } from './upload';

/** Pages of a job's folder read at most while looking for its subfolders: 10,000 entries. */
export const LIST_PAGES = 5;

const inTheWay = (name: string) => new UploadProblem(409, 'file_in_the_way', `There's a file called ${name} where its folder goes, so the folder can't be made. Rename or move the file in Dropbox.`);

const folderOf = (m: Meta): Folder => ({ id: m.id ?? '', name: m.name, path: m.path_display ?? '' });

/** Makes the folder at `path` (built here, and just found empty); when someone made it a moment ago, theirs is the answer. */
async function makeOrAdopt(s: Session, path: string, name: string, adopted: { n: number }): Promise<{ meta: Meta; made: boolean }> {
  try {
    const got = await call<{ metadata: Meta }>(s, 'files/create_folder_v2', { path, autorename: false });
    return { meta: got.metadata, made: true };
  } catch (e) {
    // someone made it between the lookup and now: theirs is the folder
    if (!(e instanceof DropboxError && e.kind === 'refused' && e.summary.startsWith('path/conflict'))) throw e;
    const now = await lookup(s, path);
    if (now?.['.tag'] === 'folder') return adopted.n++, { meta: now, made: false };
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
 * Folders one person's `jobFolder` may make: FOLDER_BURST at once, then FOLDERS_PER_SECOND, all of
 * a request's or none. 126 at once is an owner making folders for six new jobs, each the job's own
 * folder and twenty subfolders, one straight after another; then one every 2 seconds, 30 a minute,
 * as many as New folder (`mkdir`, one folder a request at 30 requests a minute) lets a looping
 * member make.
 */
export const FOLDER_BURST = 6 * (1 + 20);
export const FOLDERS_PER_SECOND = 0.5;

const otherJobs = (name: string) => new UploadProblem(409, 'other_jobs_folder', `“${name}” is already another job's folder in BuildTrack. Two jobs never share a folder.`);

/**
 * The folder with this id, read now and then checked against the folders chosen now (./confine.ts),
 * or Outside. A job's folder is inside a chosen folder, never one of them: a chosen folder gets the
 * same refusal after the same calls, so it reveals nothing new.
 */
async function confirmed(s: Session, roots: Roots, id: string): Promise<Meta & { id: string }> {
  const { meta, resolved } = await confined(s, roots, id);
  if (meta['.tag'] !== 'folder' || !meta.id || !meta.path_display || isChosen(resolved, meta.path_lower)) throw new Outside();
  return meta as Meta & { id: string };
}

/**
 * Makes or finds a job's folder and its template subfolders (see the top of this file). `others`
 * are the folders other jobs have: one of them is refused before anything is listed or made in it.
 * `writes` takes the folders it would make from the person's allowance for folders, all or none,
 * and says how many seconds until it can when it can't; then nothing is made.
 */
export async function ensureJobFolder(s: Session, roots: Roots, req: { name: string; folder?: string; others?: string[]; subfolders: WantedFolder[] }, writes: (n: number) => number): Promise<JobFolderReply> {
  // every name first, so a name Dropbox can't take stops the request before anything is written
  for (const n of [...(req.folder ? [] : [req.name]), ...req.subfolders.map((w) => w.name)]) {
    const problem = nameProblem(n);
    if (problem) throw new UploadProblem(400, 'unwritable', `“${n}”: ${problem}`);
  }
  if (!roots.jobs) throw new UploadProblem(409, 'no_jobs_folder', 'Choose the Jobs folder in Settings → Files first: job folders are made inside it.');
  const others = new Set(req.others ?? []);
  const notTheirs = (m: Meta) => {
    if (m.id && others.has(m.id)) throw otherJobs(m.name);
  };

  // the job's folder: by its stored id, else the one of that name in Jobs, else none yet
  let job: (Meta & { id: string }) | null = null;
  let path = '';
  if (req.folder) {
    job = await confirmed(s, roots, req.folder);
    notTheirs(job);
  } else {
    const jobs = await lookup(s, roots.jobs.id);
    if (jobs?.['.tag'] !== 'folder' || !jobs.path_display) throw new UploadProblem(409, 'jobs_unreachable', `The Jobs folder, ${roots.jobs.name}, can no longer be reached in Dropbox. An owner or admin can choose it again in Settings → Files.`);
    const built = childPath(jobs.path_display, req.name);
    if ('problem' in built) throw new UploadProblem(400, 'unwritable', built.problem);
    path = built.path;
    const there = await lookup(s, path);
    if (there?.['.tag'] === 'file') throw inTheWay(req.name);
    if (there?.id) {
      notTheirs(there);
      job = await confirmed(s, roots, there.id);
    }
  }
  let have: Found[] = job ? await foldersIn(s, job.id) : [];
  const missing = () => req.subfolders.filter((w) => !findSubfolder(have, w.name, w.id)).length;

  // what it would make is paid for before anything is written
  const toMake = (job ? 0 : 1) + missing();
  const wait = toMake ? writes(toMake) : 0;
  if (wait) throw new UploadProblem(429, 'too_many_requests', slowDown(wait));

  const adopted = { n: 0 };
  let made = false;
  if (!job) {
    const got = await makeOrAdopt(s, path, req.name, adopted);
    notTheirs(got.meta);
    // by its id, inside the folders chosen now, before anything is made in it: Jobs renamed or
    // moved since its lookup means Dropbox made this folder at Jobs' old path, outside them
    job = await confirmed(s, roots, got.meta.id ?? '');
    made = got.made;
    // someone made it a moment ago: it may hold some subfolders already
    if (!made) have = await foldersIn(s, job.id);
  }
  const jobPath = job.path_display ?? '';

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
    const got = await makeOrAdopt(s, built.path, w.name, adopted);
    have = [...have, { ...got.meta, id: got.meta.id ?? '' }];
    subfolders.push({ key: w.key, ...got });
  }
  if (adopted.n) console.info(`[files] jobFolder adopted ${adopted.n} folder${adopted.n === 1 ? '' : 's'} someone else made a moment ago`);

  // what is returned is inside the chosen folders as they are now, after the writes
  const after = await resolveRoots(s, roots);
  for (const m of [job, ...subfolders.map((x) => x.meta)]) if (!m.id || !inside(after, m.path_lower)) throw new Outside();
  return { folder: folderOf(job), made, subfolders: subfolders.map((x) => ({ key: x.key, folder: folderOf(x.meta), made: x.made })) };
}
