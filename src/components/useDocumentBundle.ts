// The bundle documents are drawn with on screen and in print: the company's active version of its
// document templates (activeBundle in src/core/documents/bundle.ts) with Standard's Inter pointed at
// the app's own copies and the company's images and fonts written in as data: (read through
// src/files.ts, from this browser's copy or the team's bucket). Standard when none is active, and
// Standard with the reason when the active one can't be drawn, which document pages show. The
// bundle rules (and their checks) load only once a company has a version active, so the app's first
// load doesn't carry them.
import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store';
import type { BundleProblem, BundleState, BundleVersion } from '../core/documents/bundle';
import type { StoredFile } from '../data';
import type { Bundle } from '../documents/render';
import { storedDataUrl, withFiles } from '../documents/inline';
import { getFile, MISSING_FILE } from '../files';
import { INTER, SCREEN } from './DocumentFrame';

export interface ScreenBundle {
  /** What to draw with; undefined while the company's images and fonts load. */
  bundle?: Bundle;
  /** The version asked for, if any. */
  version?: BundleVersion;
  /** Why it fell back to Standard; empty when it didn't. */
  problems: BundleProblem[];
}

/** Each stored file's data: URL, once per page load (versions share files, and pages open often), its bytes checked against its id. */
const loaded = new Map<string, Promise<string>>();
function urlOf(key: string, file: StoredFile): Promise<string> {
  let url = loaded.get(key);
  if (!url) {
    url = getFile(file.fileId).then(async (blob) => {
      if (!blob) throw new Error(`${file.name} ${MISSING_FILE}`);
      return storedDataUrl(key, file, new Uint8Array(await blob.arrayBuffer()));
    });
    url.catch(() => loaded.delete(key)); // a later try may find it
    loaded.set(key, url);
  }
  return url;
}

const problem = (path: string, what: string): BundleProblem[] => [{ path, what, stops: true }];

/** Draws a version's bundle on screen: synchronously when it stores no files, else once they've loaded. Nothing while `state` is undefined (the rules are loading). */
export function useScreenBundle(state: BundleState | undefined): ScreenBundle {
  const bundle = state?.bundle;
  const ready = useMemo<ScreenBundle | undefined>(() => {
    if (!state || !bundle) return undefined;
    if (!bundle.version) return { bundle: SCREEN, version: state.version, problems: state.problems };
    if (Object.keys(bundle.stored ?? {}).length) return undefined;
    try {
      return { bundle: withFiles(bundle, INTER).bundle, version: state.version, problems: [] };
    } catch (e) {
      return { bundle: SCREEN, version: state.version, problems: problem('', (e as Error).message) };
    }
  }, [state, bundle]);
  const [later, setLater] = useState<{ for: Bundle; drawn: ScreenBundle }>();
  useEffect(() => {
    if (ready || !state || !bundle) return;
    let gone = false;
    const version = state.version;
    Promise.all(Object.entries(bundle.stored ?? {}).map(async ([key, file]) => [key, await urlOf(key, file)] as const))
      .then((urls) => ({ bundle: withFiles(bundle, { ...INTER, ...Object.fromEntries(urls) }).bundle, version, problems: [] }))
      .catch((e: Error) => ({ bundle: SCREEN, version, problems: problem('', e.message) }))
      .then((drawn) => !gone && setLater({ for: bundle, drawn }));
    return () => { gone = true; };
  }, [ready, bundle]); // eslint-disable-line react-hooks/exhaustive-deps
  return ready ?? (bundle && later?.for === bundle ? later.drawn : { version: state?.version, problems: [] });
}

type Rules = typeof import('../core/documents/bundle');
let rules: Rules | undefined;
let loading: Promise<Rules> | undefined;
const STANDARD_SCREEN: BundleState = { bundle: SCREEN, problems: [] };

/** The company's active document templates, as the screen draws them. */
export function useDocumentBundle(): ScreenBundle {
  const { db } = useStore();
  const [, loaded] = useState(rules);
  useEffect(() => {
    if (db.documentBundle && !rules) {
      loading ??= import('../core/documents/bundle');
      void loading.then((r) => loaded((rules = r)));
    }
  }, [db.documentBundle]);
  const state = !db.documentBundle ? STANDARD_SCREEN : rules?.activeBundleState(db);
  return useScreenBundle(state);
}
