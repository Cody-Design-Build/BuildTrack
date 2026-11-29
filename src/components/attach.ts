// Adding one file to a record's attachments: to where a plugin sends them (Files: the job's Dropbox
// folder) when there is such a place, else to BuildTrack's own store as before. A file the place
// doesn't take is stored instead, and the note says why and where it is, so a failure there never
// loses it. Kept apart from Attachments.tsx so the tests can run it without a browser.
import type { StoredFile } from '../data';
import type { UploadTarget } from '../plugins/sdk';

/** What the record keeps, and what to tell the person (a `problem` when the file isn't where it was meant to go). */
export interface Attached { file: StoredFile; note?: { text: string; problem?: boolean } }

const words = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function attachFile(file: File, target: UploadTarget | undefined, store: (file: File) => Promise<StoredFile>, onStatus: (words: string) => void = () => {}): Promise<Attached> {
  if (!target) return { file: await store(file) };
  let why: string;
  try {
    const sent = await target.send(file, onStatus);
    return { file: sent.file, note: { text: sent.saved } };
  } catch (e) {
    why = words(e);
  }
  onStatus(`Saving ${file.name} in BuildTrack…`);
  try {
    return { file: await store(file), note: { text: `${file.name} couldn't go to ${target.label}. ${why} It's saved in BuildTrack instead.`, problem: true } };
  } catch (e) {
    throw new Error(`${file.name} couldn't go to ${target.label} (${why}) or be saved in BuildTrack (${words(e)}). It isn't attached: add it again.`);
  }
}
