// Fresh names: when Files or a job's Files tab opens, asks the Files service what changed in
// Dropbox for the company's tagged and linked Dropbox files, and writes what did (applyChanges), so
// a renamed or moved file shows its new name and path and a deleted one shows as missing. At most
// once a minute per company in this browser (remembered across tabs), and never in a browser-only
// run, where there is no Files service to ask.
import { useEffect, useRef } from 'react';
import { currentCompany } from '../../cloud';
import { useStoreOf } from '../../store';
import { applyChanges, watchedFiles } from './files';
import { askFiles, hasFilesService } from './client';
import type { FilesDb } from './types';

export const ASK_EVERY_MS = 60_000;
const KEY = 'buildtrack-files-fresh';
/** When this tab last asked, by company: what counts when this browser's storage can't be used. */
const asked = new Map<string, number>();

/** True, and remembered, when this browser hasn't asked for the company's changes in the last minute. */
function claim(company: string, now: number): boolean {
  let last = asked.get(company) ?? 0;
  try {
    last = Math.max(last, Number(localStorage.getItem(`${KEY}:${company}`)) || 0);
  } catch {
    /* storage refused: this tab's own record decides */
  }
  if (now - last < ASK_EVERY_MS) return false;
  asked.set(company, now);
  try {
    localStorage.setItem(`${KEY}:${company}`, String(now));
  } catch {
    /* as above */
  }
  return true;
}

/** Asks once when the screen opens. `first`: the files on this screen (ids in the plugin's records), checked first. */
export function useFreshNames(first: string[]) {
  const { db, update } = useStoreOf<FilesDb>();
  const latest = useRef(db);
  latest.current = db;
  useEffect(() => {
    if (!hasFilesService) return;
    const refs = watchedFiles(latest.current, first);
    if (!refs.length || !claim(currentCompany() ?? '', Date.now())) return;
    askFiles({ op: 'changes', refs }).then(
      ({ changes }) => {
        if (applyChanges(latest.current, changes) !== latest.current) update((d) => applyChanges(d, changes));
      },
      () => {
        /* not connected, or Dropbox busy: asked again when a Files screen next opens, a minute on */
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
