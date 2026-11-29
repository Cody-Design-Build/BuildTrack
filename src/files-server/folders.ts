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
// the chosen folders, 1 to find the job's folder (by id, or by name in Jobs), 1 to make it if it
// isn't there, 1 page to list it if it was (more only past 2,000 entries, at most LIST_PAGES), 1 per
// missing subfolder, and R to check the result. A new job with five subfolders and two chosen
// folders takes 11; one whose folders are all there, 6. Two people at once can add one lookup per
// folder that the other made first. The whole request counts once against the person's allowance.
import type { Folder, JobFolderReply, Roots, WantedFolder } from './api';
import { inside, lookup, Outside, resolveRoots, type Meta } from './confine';
import { call, DropboxError, type Session } from './dropbox';
import { childPath, findSubfolder, nameProblem } from './names';
import { UploadProblem } from './upload';

/** Pages of a job's folder read at most while looking for its subfolders: 10,000 entries. */
export const LIST_PAGES = 5;

const folderOf = (m: Meta): Folder => ({ id: m.id ?? '', name: m.name, path: m.path_display ?? '' });

/**
 * The folder at `path` (built here), made now or found there; a file in the way is refused.
 * `absent`: a listing just showed nothing of that name there, so it is made without looking first.
 */
async function makeOrAdopt(s: Session, path: string, name: string, absent = false): Promise<{ meta: Meta; made: boolean }> {
  const there = absent ? null : await lookup(s, path);
  if (there?.['.tag'] === 'folder') return { meta: there, made: false };
  if (there?.['.tag'] === 'file') throw new UploadProblem(409, 'file_in_the_way', `There's a file called ${name} where its folder goes, so the folder can't be made. Rename or move the file in Dropbox.`);
  try {
    const got = await call<{ metadata: Meta }>(s, 'files/create_folder_v2', { path, autorename: false });
    return { meta: got.metadata, made: true };
  } catch (e) {
    // someone made it between the lookup and now: theirs is the folder
    if (!(e instanceof DropboxError && e.kind === 'refused' && e.summary.startsWith('path/conflict'))) throw e;
    const now = await lookup(s, path);
    if (now?.['.tag'] === 'folder') return { meta: now, made: false };
    throw new UploadProblem(409, 'file_in_the_way', `There's a file called ${name} where its folder goes, so the folder can't be made. Rename or move the file in Dropbox.`);
  }
}

/** The folders directly in `folder`, by id. */
async function foldersIn(s: Session, folder: string): Promise<Meta[]> {
  type Page = { entries: Meta[]; cursor: string; has_more: boolean };
  const found: Meta[] = [];
  let page = await call<Page>(s, 'files/list_folder', { path: folder, limit: 2000 });
  for (let read = 1; ; read++) {
    found.push(...page.entries.filter((m) => m['.tag'] === 'folder' && m.id));
    if (!page.has_more || read >= LIST_PAGES) return found;
    page = await call<Page>(s, 'files/list_folder/continue', { cursor: page.cursor });
  }
}

/** Makes or finds a job's folder and its template subfolders (see the top of this file). */
export async function ensureJobFolder(s: Session, roots: Roots, req: { name: string; folder?: string; subfolders: WantedFolder[] }): Promise<JobFolderReply> {
  // every name first, so a name Dropbox can't take stops the request before anything is written
  for (const n of [...(req.folder ? [] : [req.name]), ...req.subfolders.map((w) => w.name)]) {
    const problem = nameProblem(n);
    if (problem) throw new UploadProblem(400, 'unwritable', `“${n}”: ${problem}`);
  }
  if (!roots.jobs) throw new UploadProblem(409, 'no_jobs_folder', 'Choose the Jobs folder in Settings → Files first: job folders are made inside it.');
  const before = await resolveRoots(s, roots);
  const jobs = before.find((r) => r.kind === 'jobs')!;

  let job: { meta: Meta; made: boolean };
  if (req.folder) {
    const meta = await lookup(s, req.folder);
    if (!meta || meta['.tag'] !== 'folder' || !inside(before, meta.path_lower)) throw new Outside();
    job = { meta, made: false };
  } else {
    if (!jobs.pathLower) throw new UploadProblem(409, 'jobs_unreachable', `The Jobs folder, ${jobs.folder.name}, can no longer be reached in Dropbox. An owner or admin can choose it again in Settings → Files.`);
    const built = childPath(jobs.folder.path, req.name);
    if ('problem' in built) throw new UploadProblem(400, 'unwritable', built.problem);
    job = await makeOrAdopt(s, built.path, req.name);
  }
  const jobPath = job.meta.path_display ?? '';
  if (!job.meta.id || !jobPath) throw new Outside();

  // a folder made just now is empty; one found may hold some of its subfolders already
  const have = job.made ? [] : (await foldersIn(s, job.meta.id)).map((m) => ({ ...m, id: m.id! }));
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
    const got = await makeOrAdopt(s, built.path, w.name, true);
    have.push({ ...got.meta, id: got.meta.id ?? '' });
    subfolders.push({ key: w.key, ...got });
  }

  // what is returned is inside the chosen folders as they are now, after the writes
  const after = await resolveRoots(s, roots);
  for (const m of [job.meta, ...subfolders.map((x) => x.meta)]) if (!m.id || !inside(after, m.path_lower)) throw new Outside();
  return { folder: folderOf(job.meta), made: job.made, subfolders: subfolders.map((x) => ({ key: x.key, folder: folderOf(x.meta), made: x.made })) };
}
