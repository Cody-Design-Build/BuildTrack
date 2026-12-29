// The sample data, and data from any source (this browser, a backup file, the database) made
// ready for the app. No React or browser code: the agent server uses it too.
import { activeOf, normalizeChoices } from "./plugins/activation";
import { coreSample, LIST_NAMES, withEveryList, type Db } from './data';
import { PLUGIN_BASES } from './plugins/bases';
import { CORE_AREAS } from './core/areas';
import type { Notable } from './core/notes/types';
import type { RecordChange } from './core/history/types';
import type { PluginBase } from './plugins/sdk';
import type { ChangeToUndo } from './core/history/undo';

type Records = { id: string }[];

/** Every list the data has: core's (LIST_NAMES) and each module's own (its base's `collections`). */
export const ALL_LISTS: string[] = [...new Set<string>([...LIST_NAMES, ...PLUGIN_BASES.flatMap((p) => p.collections ?? [])])];

/**
 * The kinds of record that take notes (`notable`), from core areas and these plugins, for the rules
 * in src/core/notes/. Pass the plugins that are on (`usePlugins()`, or `activePlugins()` in an agent
 * tool), so nothing links a note to a switched-off plugin's records.
 */
export const notableOf = (plugins: Pick<PluginBase, 'notable'>[]): Notable[] => [...CORE_AREAS, ...plugins].flatMap((p) => p.notable ?? []);

/** Every kind of record that takes notes, whichever plugins are on. */
export const NOTABLE: Notable[] = notableOf(PLUGIN_BASES);

/** The `describe` hooks of core areas and plugins, in that order, for history's descriptions (src/core/history/describe.ts). */
export const DESCRIBERS: ((entry: RecordChange, db: Db) => string | undefined)[] = [...CORE_AREAS, ...PLUGIN_BASES].flatMap((p) => (p.describe ? [p.describe] : []));

/** How plugins name their lists' records in plain words (`collectionNotes`), for history: "fileTaggings" → tags on files, tag on a file. */
export const LIST_WORDS = new Map(PLUGIN_BASES.flatMap((p) => p.collectionNotes ?? []).map((n) => [n.key as string, { label: n.label, one: n.one }]));

/** The undo hooks of core areas and plugins, for src/core/history/undo.ts: reasons to refuse, and what to recompute after. */
export const UNDO_RULES = {
  whyNot: [...CORE_AREAS, ...PLUGIN_BASES].flatMap((p) => (p.whyNotUndo ? [p.whyNotUndo] : [])) as ((db: Db, change: ChangeToUndo) => string | undefined)[],
  after: [...CORE_AREAS, ...PLUGIN_BASES].flatMap((p) => (p.afterUndo ? [p.afterUndo] : [])) as ((db: Db, restored: RecordChange[]) => Db)[],
};

/**
 * Data saved before budgets had their own lines (one budget table per job, `items`), or before
 * the schedule had its own list (`todos`), or before people and accounts (`contacts`). Only
 * browsers that ran BuildTrack in the days before it went live can hold it: it's sample data.
 */
export function isPreLaunch(saved: Record<string, unknown>) {
  const has = (k: string) => Array.isArray(saved[k]);
  return (has('items') && !has('budgetLines')) || (has('todos') && !has('scheduleEntries')) || (has('contacts') && !has('people'));
}

/**
 * Lists older versions saved that this version doesn't have: `docs` held placeholder documents
 * from before each kind of document had records of its own, `fileTags`, `fileTaggings`,
 * `fileLinks`, `fileRefs`, `recordFolders`, `folderTemplates`, `folderIgnores` belonged to the
 * retired Files plugin, and `installedPlugins`, `pluginProposals`, `skills` belonged to the
 * retired third-party plugin sandbox and skills subsystem.
 * Loading drops an empty one and keeps one that still has rows exactly as saved, so the
 * database's rows are never written back or deleted, and nothing reads them. A backup's copy
 * isn't restored, and undo never puts their records back.
 */
export const RETIRED_LISTS = [
  'docs',
  'fileTags',
  'fileTaggings',
  'fileLinks',
  'fileRefs',
  'recordFolders',
  'folderTemplates',
  'folderIgnores',
  'installedPlugins',
  'pluginProposals',
  'skills',
];

/**
 * Data saved by any version, ready for the app: every list present, and a list the company has
 * never had (a feature newer than its data) filled with the sample records of the core area
 * (src/core/areas.ts) or plugin that keeps it. Each `sample` skips records for jobs, vendors and
 * budgets that aren't there, so a company's own data gets only empty lists. Pre-launch browser data
 * becomes the sample data. See RETIRED_LISTS for lists that are gone.
 */
export function readyDb(saved: unknown): Db {
  const raw = { ...(saved && typeof saved === 'object' ? saved : {}) } as Record<string, unknown[] | undefined>;
  for (const k of RETIRED_LISTS) if (!raw[k]?.length) delete raw[k];
  const missing = new Set<string>(ALL_LISTS.filter((k) => !Array.isArray(raw[k])));
  let db = withEveryList(raw as unknown as Db, ALL_LISTS);
  for (const p of [...CORE_AREAS, ...activeOf(PLUGIN_BASES, normalizeChoices(db.plugins))]) {
    if (!missing.size) break;
    const sample = p.sample ? (Object.entries(p.sample(db)).filter(([, v]) => Array.isArray(v)) as [keyof Db, Records][]) : [];
    if (!sample.some(([k]) => missing.has(k))) continue;
    // a missing list takes the samples; a list it shares with other plugins (e.g. bills'
    // payments, alongside invoices') gets the sample records it doesn't have yet
    const next: Record<string, unknown> = { ...db };
    for (const [k, records] of sample) {
      const have = new Set((db[k] as Records).map((r) => r.id));
      next[k] = missing.delete(k) ? records : [...(db[k] as Records), ...records.filter((r) => !have.has(r.id))];
    }
    db = next as unknown as Db;
  }
  return db;
}

/**
 * A Settings → Data backup file's data, ready for the app. Throws when the text isn't a backup: not
 * JSON, without the people, accounts and jobs lists every backup has, or saved before go-live
 * (that data can't be converted any more). Restoring one and scripts/money-check.mjs both use it.
 */
export function readBackup(text: string): Db {
  const saved = JSON.parse(text) as Record<string, unknown> | null;
  if (!saved || typeof saved !== 'object' || !['people', 'accounts', 'jobs'].every((k) => Array.isArray(saved[k]))) throw new Error('not a BuildTrack backup');
  if (isPreLaunch(saved)) throw new Error('saved before BuildTrack went live');
  for (const k of RETIRED_LISTS) delete saved[k];
  return readyDb(saved);
}

/** The sample data: the core records plus every core area's and plugin's samples. */
export const seed = (): Db => readyDb(coreSample());

export function retainedCollections(db: Db) {
  const active = activeOf(PLUGIN_BASES, normalizeChoices(db.plugins));
  const used = new Set<string>([...LIST_NAMES,...active.flatMap(p=>p.collections??[])]);
  return Object.entries(db).flatMap(([key,list])=>{
    if (used.has(key) || !Array.isArray(list) || !list.length) return [];
    const owner = PLUGIN_BASES.find(p=>p.collections?.includes(key));
    return [{key,count:list.length,owner:owner?.name}];
  });
}
