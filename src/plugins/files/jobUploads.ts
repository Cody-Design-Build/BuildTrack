// Files' upload target: a file attached to a job's bill, bid package or bid goes to the job's
// Dropbox folder, into the template's subfolder for its kind (./folders.ts: uploadPlan), and the
// record keeps it as a linked file. Only while Dropbox is connected and the job's folder is stored:
// otherwise there is no target and the file is stored in BuildTrack as before, and a job with no
// folder or a browser-only run asks the Files service nothing. When Dropbox doesn't take a file,
// `send` throws with the reason, and Attachments stores it in BuildTrack instead.
import type { UploadPlace, UploadTarget } from '../sdk';
import { nameProblem } from '../../files-server/names';
import { fileSize } from '../../files';
import { askFiles, dropboxUsable, FilesFailure, hasFilesService } from './client';
import { sendFile, type Progress } from './transfer';
import { linkedFile } from './files';
import { savedWords, uploadFolder, uploadPlan, whyNotUploaded } from './folders';
import type { FilesDb } from './types';

/** How an upload is going, in words, for the line under the attachments. */
function progressWords(file: File, p: Progress): string {
  switch (p.step) {
    case 'hashing': return `Reading ${file.name}…`;
    case 'sending': return `Sending ${file.name} to Dropbox: ${file.size ? Math.floor((p.sent / file.size) * 100) : 100}% of ${fileSize(file.size)}`;
    case 'waiting': return `Waiting ${p.seconds} s: too many requests to Dropbox right now`;
    case 'saving': return `Saving ${file.name} in Dropbox…`;
  }
}

/** What the upload's own steps say when the connection drops (./transfer.ts), for a request that got no answer at all. */
const CUT_OFF = new FilesFailure('unavailable', 'The upload was cut off. Check the connection and try again.');

export async function jobUploads(db: FilesDb, place: UploadPlace): Promise<UploadTarget | undefined> {
  const plan = place.job ? uploadPlan(db, place.record.collection, place.job) : undefined;
  if (!plan || !hasFilesService || !(await dropboxUsable())) return undefined;
  return {
    label: 'Dropbox',
    async send(file, onStatus) {
      try {
        const problem = nameProblem(file.name);
        if (problem) throw new FilesFailure('unwritable', problem);
        onStatus(`Sending ${file.name} to Dropbox…`);
        const folder = await uploadFolder(plan, (id) => askFiles({ op: 'list', folder: id }));
        // nothing cancels it: leaving the page asks first (Attachments), and the record is saved when it ends
        const saved = await sendFile(file, folder, file.name, new AbortController().signal, (p) => onStatus(progressWords(file, p)));
        return { file: linkedFile(saved.entry), saved: savedWords(file.name, saved, plan.sub && folder === plan.top.folderId ? plan.sub : undefined) };
      } catch (e) {
        // no answer at all (offline, the connection dropped): the browser's own words ("Failed to fetch") mean nothing to people
        throw new Error(whyNotUploaded(e instanceof FilesFailure ? e : CUT_OFF, plan.where));
      }
    },
  };
}
