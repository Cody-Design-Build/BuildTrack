// Which plugins are installed and which are on. Kernel code imports only this file (never a
// plugin), so a plugin can be swapped without touching anything that uses its contracts.
//
// On/off choices are company-wide: they live in the data (db.plugins), so everyone on the team
// sees the same modules. <PluginChoicesSync> in main.tsx passes them in here.
import { useSyncExternalStore } from 'react';
import type { Db, PluginChoices } from '../data';
import type { AttachmentKind, CostEntry, FileUse, Plugin, ProjectRef, ScopeGroup, UploadPlace, UploadTarget, WaitingItem, WaitingList } from './sdk';
import { activeOf, chosenFor, normalizeChoices, NO_CHOICES } from './activation';
import { requestScope } from '../session';
import { CORE_AREAS } from '../core/areas';
import type { DocumentKind } from '../core/documents/kinds';

let builtIn: Plugin[] = [];
let installed: Plugin[] = [];
let choices: PluginChoices = NO_CHOICES;
let input: PluginChoices | undefined;
let active: Plugin[] = [];
const listeners = new Set<() => void>();

/** The plugin chosen for a role: the saved choice if it's installed, otherwise the first one. */
export const roleChoice = (role: string, list = installed): Plugin | undefined => chosenFor(role, list, choices);

function compute() {
  active = activeOf(installed, choices);
}

/** Use the company's saved choices (called whenever db.plugins changes). */
export function setChoices(next: PluginChoices | undefined) {
  if (next === input) return;
  input = next;
  choices = normalizeChoices(next);
  compute();
  listeners.forEach((l) => l());
}

/** Called once at start-up with BuildTrack's own plugins (src/plugins/index.ts). */
export function registerPlugins(list: Plugin[]) {
  const seen = new Set<string>();
  for (const p of list) {
    if (seen.has(p.id)) throw new Error(`Two plugins have the id ${p.id}`);
    seen.add(p.id);
  }
  builtIn = list;
  installed = list;
  compute();
}

/** BuildTrack's own plugins (not the ones a company installed). */
export const builtInPlugins = () => builtIn;

/**
 * The company's installed plugins, once loaded (src/plugins/loader.tsx). They join BuildTrack's
 * own; one with the id of a built-in plugin is ignored.
 */
export function setLoadedPlugins(list: Plugin[]) {
  const ids = new Set(builtIn.map((p) => p.id));
  installed = [...builtIn, ...list.filter((p) => !ids.has(p.id))];
  compute();
  listeners.forEach((l) => l());
}

/** Installed plugins still loading, and ones that failed (id → what went wrong). */
let status: { loading: string[]; failed: Record<string, string> } = { loading: [], failed: {} };
export const pluginStatus = () => status;
export function setPluginStatus(next: typeof status) {
  status = next;
  listeners.forEach((l) => l());
}

export const installedPlugins = () => installed;
/** The plugins that are on: the company's in the browser, or the agent request's on the server. */
const on = (): Plugin[] => (requestScope()?.plugins as Plugin[] | undefined) ?? active;
export const activePlugins = on;
export const isOn = (id: string) => on().some((p) => p.id === id);
/** Whether the user has this plugin switched on (it may still be off if something it needs is off). */
export const isSwitchedOn = (id: string) => !choices.off.includes(id);

export function usePlugins(): Plugin[] {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => active,
  );
}

type Ordered = { [K in keyof Plugin]-?: NonNullable<Plugin[K]> extends readonly { order: number }[] ? K : never }[keyof Plugin];

/** What the plugins that are on put in one place on a page (`partySections`, `homeStats`…), in order. */
export function useSlot<K extends Ordered>(place: K): NonNullable<Plugin[K]> {
  const items = usePlugins().flatMap((p) => (p[place] ?? []) as { order: number }[]);
  return items.sort((a, b) => a.order - b.order) as unknown as NonNullable<Plugin[K]>;
}

/** The choices with one plugin switched on or off. Save the result to db.plugins. */
export function withPluginOn(id: string, on: boolean): PluginChoices {
  return { ...choices, off: on ? choices.off.filter((x) => x !== id) : [...new Set([...choices.off, id])] };
}

/** The choices with a plugin picked for its role. Save the result to db.plugins. */
export function withRoleChoice(role: string, id: string): PluginChoices {
  return { ...choices, roles: { ...choices.roles, [role]: id }, off: choices.off.filter((x) => x !== id) };
}

/** Why a switched-on plugin isn't running, e.g. "Needs Budgets". */
export function blockedBy(p: Plugin): string[] {
  const ids = new Set(active.map((x) => x.id));
  return (p.requires ?? []).filter((r) => !ids.has(r)).map((r) => installed.find((x) => x.id === r)?.name ?? r);
}

/** Installed plugins that need this one. */
export const dependents = (id: string) => installed.filter((p) => p.requires?.includes(id));

// ── Contracts ──────────────────────────────────────────────────────────────────────────────

/** Every costs/v1 entry from the plugins that are on. */
export function costEntries(db: Db, jobId?: string): CostEntry[] {
  return on().flatMap((p) => p.costEntries?.(db, jobId) ?? []);
}

/** One of Home's waiting/v1 lists, from the plugins that are on; undefined when none fills it. */
export function waiting(db: Db, list: WaitingList): WaitingItem[] | undefined {
  const fill = on().flatMap((p) => p.waiting?.[list] ?? []);
  return fill.length ? fill.flatMap((f) => f(db)) : undefined;
}

/** Every scope/v1 group for a job, from the plugins that are on. */
export function scopeGroups(db: Db, jobId: string): ScopeGroup[] {
  return on().flatMap((p) => p.scopeGroups?.(db, jobId) ?? []);
}

/** Every fileUses/v1 entry from the plugins that are on: each stored file, once per record that holds it. */
export function fileUses(db: Db): FileUse[] {
  return on().flatMap((p) => p.fileUses?.(db) ?? []);
}

/** Every projectRefs/v1 entry from the plugins that are on. */
export function projectRefs(db: Db): ProjectRef[] {
  return on().flatMap((p) => p.projectRefs?.(db) ?? []);
}
/** Where files attached at `place` go instead of BuildTrack's own store: the first plugin that's on and gives a target, else undefined (the store). */
export async function uploadTarget(db: Db, place: UploadPlace): Promise<UploadTarget | undefined> {
  for (const p of on()) {
    const target = await p.uploadTarget?.(db, place);
    if (target) return target;
  }
  return undefined;
}

/** The kinds of record that take attachments, from the plugins that are on (in a component, pass usePlugins() so the list follows them). */
export const attachmentKinds = (plugins: Pick<Plugin, 'attachmentKinds'>[] = on()): AttachmentKind[] => plugins.flatMap((p) => p.attachmentKinds ?? []);
/** Every documents/v1 kind from the plugins that are on (in a component, pass usePlugins() so the list follows them). */
export const documentKinds = (plugins: Pick<Plugin, 'documentKinds'>[] = on()): DocumentKind[] => plugins.flatMap((p) => p.documentKinds ?? []);

/** How far along a job is: what a plugin that's on says (the schedule), otherwise the job's own figure. */
export function jobProgress(db: Db, job: { id: string; progress: number }): number {
  for (const p of on()) {
    const n = p.jobProgress?.(db, job.id);
    if (n !== undefined) return n;
  }
  return job.progress;
}

/** Every file id core's records and any installed plugin's still use. */
export function filesInUse(db: Db): string[] {
  return [...CORE_AREAS, ...installed].flatMap((p) => p.filesInUse?.(db) ?? []);
}

/** Let core and every installed plugin tidy their records when a person or company is deleted. */
export function partyRemoved(db: Db, partyId: string): Db {
  return [...CORE_AREAS, ...installed].reduce((d, p) => (p.removeParty ? p.removeParty(d, partyId) : d), db);
}

export function usePluginStatus() {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => status,
  );
}
