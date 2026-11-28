// Installed plugins: plugins a company adds without rebuilding BuildTrack (Settings → Plugins →
// Install). Each is one record in db.installedPlugins holding its code and a copy of what it
// declares (the manifest), so the agent server can offer its records and skills without ever
// running its code. Only owners and admins can add, change or remove these records (the access
// rules in supabase/migrations/20261128090000_plugin_admins.sql).
//
// No React or browser code here: the agent server uses it too.
import type { Db, SkillRecord } from '../data';
import { plural } from '../model';
import type { Slot } from './bridge';
import type { Plugin, PluginBase, PluginNavItem, SkillDefault } from './sdk';

/** How an installed plugin runs. */
export type Trust =
  /** Inside the app, like BuildTrack's own plugins: it can do anything the person using it can. */
  | 'full'
  /** In a sandboxed frame: it sees only the records it declared and can't reach anything else. */
  | 'sandboxed';

/** What a plugin says about itself: everything but its code. */
export interface PluginManifest {
  id: string;
  name: string;
  description: string;
  version: string;
  author?: string;
  apiVersion: number;
  requires?: string[];
  role?: { id: string; label: string };
  collections?: string[];
  reads?: string[];
  writes?: string[];
  skills?: SkillDefault[];
  /** What it adds, for the install screen and Settings → Plugins (e.g. "Punch list in the menu"). */
  adds?: string[];
  /** Where its screens go, so a sandboxed plugin's menu items and pages can be set up without running it. */
  ui?: PluginSlots;
  /** The data hooks it provides (see Plugin), which only run inside the app. */
  provides?: DataHook[];
}

/** A plugin's screens, without the screens themselves. */
export interface PluginSlots {
  nav?: (Omit<PluginNavItem, 'icon'> & { icon?: string })[];
  routes?: { path: string }[];
  jobTabs?: { id: string; label: string; order: number }[];
  jobSummary?: { order: number }[];
  accountSections?: { id: string; order: number }[];
}

export interface InstalledPlugin {
  id: string; // the plugin's id, so there's one record per plugin
  manifest: PluginManifest;
  /** The plugin's JavaScript module (see docs/plugins.md). */
  code: string;
  /** Styles it brings (built by `npm run plugin -- build`). */
  css?: string;
  trust: Trust;
  installed: string; // local date and time
  installedBy: string; // name
  updated?: string;
  updatedBy?: string;
}

/**
 * A plugin someone (usually an agent) has written and proposed. Anyone can propose one; only an
 * owner or admin can install it, from Settings → Plugins.
 */
export interface PluginProposal {
  id: string;
  manifest: PluginManifest;
  code: string;
  css?: string;
  note: string; // what it's for, from whoever proposed it
  proposed: string;
  proposedBy: string;
}

/** The plugin kit version this build of BuildTrack offers (see kit.ts). Bump on breaking changes only. */
export const KIT_API_VERSION = 1;

/** Lists the core app keeps, which no installed plugin may claim as its own. */
const isNamespaced = (pluginId: string, collection: string) => collection.startsWith(pluginId + '.') && collection.length > pluginId.length + 1;


/** Every place a plugin's screens go: what it adds there, in plain words, and what the manifest keeps of each. */
export const SLOTS = {
  nav: { adds: (labels: string[]) => `${labels.join(', ')} in the menu`, keep: ['to', 'label', 'group', 'order'] },
  routes: { adds: (labels: string[]) => plural(labels.length, 'page'), keep: ['path'] },
  jobTabs: { adds: (labels: string[]) => `${labels.join(', ')} tab on jobs`, keep: ['id', 'label', 'order'] },
  jobSummary: { adds: () => 'rows on the job Overview', keep: ['order'] },
  accountSections: { adds: (labels: string[]) => plural(labels.length, 'section') + ' on company pages', keep: ['id', 'order'] },
} as const;

/** The slots that show a screen (a component), as opposed to a menu item. */
export const SCREENS = ['routes', 'jobTabs', 'jobSummary', 'accountSections'] as const;
export type Screen = (typeof SCREENS)[number];

/**
 * Pieces of other pages (buttons, sections, figures, New menu entries). Only a plugin running
 * inside the app can add these: a sandboxed plugin's frames can't sit in a page header or open a
 * form over the page, so they're left out of its manifest.
 */
export const INLINE_SCREENS = ['jobActions', 'jobOverview', 'partyActions', 'partySections', 'recordActions', 'recordSections', 'homeStats', 'homeLists', 'quickAdd'] as const;

/** How a sandbox frame names one of a plugin's screens. */
export function slotOf(screen: Screen, item: object, index: number): Slot {
  const { path, id } = item as { path?: string; id?: string };
  if (screen === 'routes') return { kind: 'route', path: path ?? '' };
  if (screen === 'jobTabs') return { kind: 'jobTab', id: id ?? '' };
  if (screen === 'jobSummary') return { kind: 'jobSummary', index };
  return { kind: 'accountSection', id: id ?? '' };
}

/** Builds each of a plugin's screens from what's there now (a loaded plugin's or a manifest's), keeping their place. */
export function mapScreens<T extends object = object>(
  from: { [K in Screen]?: readonly object[] },
  make: (item: T, slot: Slot, screen: Screen) => object,
): Pick<Plugin, Screen> {
  return Object.fromEntries(SCREENS.map((k) => [k, from[k]?.map((item, i) => make(item as T, slotOf(k, item, i), k))])) as Pick<Plugin, Screen>;
}

/** The data hooks a plugin can provide. They run only inside the app, so a plugin with any of them needs trust 'full'. */
export const DATA_HOOKS = ['costEntries', 'filesInUse', 'removeParty'] as const;
export type DataHook = (typeof DATA_HOOKS)[number];

/** What a plugin adds to the app, in plain words. */
export function addsOf(p: Partial<Plugin>): string[] {
  const out: string[] = [];
  for (const k of Object.keys(SLOTS) as (keyof typeof SLOTS)[]) {
    const items = p[k];
    if (items?.length) out.push(SLOTS[k].adds(items.map((i) => ('label' in i ? i.label : ''))));
  }
  if (p.costEntries) out.push('costs for job costing');
  if (p.skills?.length) out.push(plural(p.skills.length, 'skill') + ' for agents');
  return out;
}

/** What a plugin and its manifest have in common: everything about it but its screens and hooks. */
const BASE_FIELDS = ['id', 'name', 'description', 'version', 'author', 'apiVersion', 'requires', 'role', 'collections', 'reads', 'writes', 'skills'] as const;

const pick = <T extends object, K extends keyof T>(o: T, keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, o[k]])) as Pick<T, K>;

/** The manifest of a loaded plugin module. `iconName` names a menu icon (see kit-icons.ts). */
export function manifestOf(p: Plugin, iconName: (icon: unknown) => string | undefined = () => undefined): PluginManifest {
  return {
    ...pick(p, BASE_FIELDS),
    description: p.description ?? '',
    version: p.version ?? '0.0.0',
    apiVersion: p.apiVersion ?? KIT_API_VERSION,
    adds: addsOf(p),
    ui: {
      nav: p.nav?.map((n) => ({ ...pick(n, SLOTS.nav.keep), icon: iconName(n.icon) })),
      ...(mapScreens<Record<string, unknown>>(p, (item, _slot, screen) => pick(item, SLOTS[screen].keep)) as PluginSlots),
    },
    provides: DATA_HOOKS.filter((h) => typeof p[h] === 'function'),
  };
}

/**
 * Problems that stop a plugin being installed, in plain words (empty when it's fine).
 * `builtIn` are BuildTrack's own plugin ids; `skillNames` the skill names already taken.
 */
export function problemsWith(m: PluginManifest, builtIn: string[], skillNames: string[] = []): string[] {
  const out: string[] = [];
  if (!m.id || !/^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/.test(m.id))
    out.push(`Its id "${m.id ?? ''}" isn't valid: use your own prefix, lowercase, e.g. "acme.punch-list".`);
  if (m.id?.startsWith('buildtrack.') || builtIn.includes(m.id)) out.push(`"${m.id}" is one of BuildTrack's own plugin ids. Give it your own prefix.`);
  if (!m.name?.trim()) out.push('It has no name.');
  if (m.apiVersion > KIT_API_VERSION) out.push(`It needs a newer BuildTrack (plugin kit ${m.apiVersion}; this one has ${KIT_API_VERSION}).`);
  for (const c of m.collections ?? []) {
    if (!isNamespaced(m.id, c)) out.push(`Its records "${c}" must be named after the plugin, e.g. "${m.id}.items".`);
  }
  for (const s of m.skills ?? []) {
    if (skillNames.includes(s.name)) out.push(`Its skill "${s.name}" has the same name as one BuildTrack already has.`);
  }
  return out;
}

/** An installed plugin as the agent server sees it: what it declares, no code. */
export const baseOf = (rec: InstalledPlugin): PluginBase => pick(rec.manifest, BASE_FIELDS);

/** BuildTrack's own plugins plus the company's installed ones (bases only). */
export function allBases(builtIn: PluginBase[], db: Pick<Db, 'installedPlugins'>): PluginBase[] {
  const ids = new Set(builtIn.map((p) => p.id));
  return [...builtIn, ...db.installedPlugins.filter((r) => r?.manifest && !ids.has(r.id)).map(baseOf)];
}

/** Everything a removed plugin leaves behind: its own lists, and changes to its skills. */
export function withoutPluginData(db: Db, rec: InstalledPlugin): Db {
  const next = { ...db } as Record<string, unknown>;
  for (const c of rec.manifest.collections ?? []) delete next[c];
  const out = next as unknown as Db;
  if (db.skills) out.skills = db.skills.filter((s: SkillRecord) => s.plugin !== rec.id);
  return out;
}
