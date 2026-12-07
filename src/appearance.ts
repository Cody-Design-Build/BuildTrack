// How the app looks for the person using it: their complete Theme / "look"
// (colour scheme, custom colour overrides, mode, accent, font, numbers, text size,
// corners, surface elevation and spacing density) plus their saved themes.
//
// Remembered in this browser (applied by index.html before the first paint) and, when
// signed in to shared data, in the person's Preferences record so it follows them to
// any device (see AppearanceSync in src/components/AppearanceSync.tsx). A company can
// also set a company theme: the look people start with until they change their own.
import { useSyncExternalStore } from 'react';
import { FONT_IDS, complete, fontStack, modeFor, themeCss } from './theming/engine';
import { allThemes, findTheme, setLookCss, subscribeThemes, type ThemeEntry } from './theming/registry';
import type {
  Accent, ColorKey, ColorOverrides, Corners, Density, FontId, Look, Mode, Preset, SurfaceStyle, TextSize, ThemeColors, ThemeDefinition,
} from './theming/types';
import { RETIRED_THEMES } from './theming/packs';

export type { Accent, Corners, Density, FontId, Look, Mode, Preset, SurfaceStyle, TextSize };

/** Quick corner presets (clicking one sets `radius` directly). */
export const CORNER_PRESETS: { id: string; label: string; note: string; px: number }[] = [
  { id: 'square', label: 'Square', note: '0px · sharp edges', px: 0 },
  { id: 'sharp', label: 'Sharp', note: '4px · crisp corners', px: 4 },
  { id: 'standard', label: 'Standard', note: '6px · balanced', px: 6 },
  { id: 'rounded', label: 'Rounded', note: '12px · friendly', px: 12 },
  { id: 'soft', label: 'Soft', note: '16px · cozy & soft', px: 16 },
];

export const SURFACE_OPTIONS: { id: SurfaceStyle; label: string; note: string }[] = [
  { id: 'flat', label: 'Flat', note: 'No shadows, crisp borders' },
  { id: 'standard', label: 'Standard', note: 'Subtle shadows & hairline borders' },
  { id: 'elevated', label: 'Elevated', note: 'Softer borders & deeper card lift' },
];
const SURFACE_IDS: SurfaceStyle[] = SURFACE_OPTIONS.map((s) => s.id);

export const DENSITY_OPTIONS: { id: Density; label: string; note: string }[] = [
  { id: 'compact', label: 'Compact', note: 'Tighter rows & padding for dense tables' },
  { id: 'default', label: 'Default', note: 'Balanced everyday spacing' },
  { id: 'spacious', label: 'Spacious', note: 'Roomier cards, controls & breathing room' },
];
const DENSITY_IDS: Density[] = DENSITY_OPTIONS.map((d) => d.id);

export const TEXT_SIZE_OPTIONS: { id: TextSize; label: string; note: string }[] = [
  { id: 'compact', label: 'Compact', note: 'Slightly smaller for more on screen' },
  { id: 'default', label: 'Default', note: 'Standard 14px reading size' },
  { id: 'comfortable', label: 'Comfortable', note: 'Larger text for easier scanning' },
];
const TEXT_SIZE_IDS: TextSize[] = TEXT_SIZE_OPTIONS.map((t) => t.id);

/** The look's corner size in px. */
export function lookRadius(look: Look): number {
  return look.radius;
}

export const ACCENTS: { id: Accent; name: string }[] = [
  { id: 'theme', name: "Scheme's own" },
  { id: 'red', name: 'Red' },
  { id: 'orange', name: 'Orange' },
  { id: 'amber', name: 'Amber' },
  { id: 'green', name: 'Green' },
  { id: 'teal', name: 'Teal' },
  { id: 'cyan', name: 'Cyan' },
  { id: 'blue', name: 'Blue' },
  { id: 'purple', name: 'Purple' },
  { id: 'pink', name: 'Pink' },
  { id: 'gray', name: 'Mono' },
];

/** The colours Customize offers, in the order shown. */
export const COLOR_FIELDS: { key: ColorKey; label: string; group: 'Surfaces' | 'Text' | 'Lines' | 'Accent' | 'Status' }[] = [
  { key: 'background', label: 'Page background', group: 'Surfaces' },
  { key: 'card', label: 'Cards and panels', group: 'Surfaces' },
  { key: 'sidebar', label: 'Sidebar', group: 'Surfaces' },
  { key: 'muted', label: 'Subtle surfaces', group: 'Surfaces' },
  { key: 'foreground', label: 'Headings', group: 'Text' },
  { key: 'text', label: 'Body text', group: 'Text' },
  { key: 'mutedForeground', label: 'Secondary text', group: 'Text' },
  { key: 'faint', label: 'Faint text', group: 'Text' },
  { key: 'border', label: 'Borders', group: 'Lines' },
  { key: 'borderStrong', label: 'Strong borders', group: 'Lines' },
  { key: 'primary', label: 'Accent', group: 'Accent' },
  { key: 'primaryForeground', label: 'Text on accent', group: 'Accent' },
  { key: 'accent', label: 'Hover tint', group: 'Accent' },
  { key: 'destructive', label: 'Danger', group: 'Status' },
  { key: 'success', label: 'Success', group: 'Status' },
  { key: 'warning', label: 'Warning', group: 'Status' },
  { key: 'info', label: 'Information', group: 'Status' },
];

const KEY = 'bt-appearance';
const PRESETS_KEY = 'bt-presets';
const BOOT_KEY = 'bt-theme-boot';
export const DEFAULT_LOOK: Look = {
  theme: 'buildtrack',
  mode: 'light',
  accent: 'theme',
  radius: 6,
  font: 'inter',
  textSize: 'default',
  surface: 'standard',
  density: 'default',
};
const dark = () => window.matchMedia('(prefers-color-scheme: dark)');

/** What's stored: the look, when it last changed, and whether the person ever changed it. */
interface Saved {
  look: Look;
  updated: string;
  customized: boolean;
}

let saved: Saved = load();
let presets: Preset[] = loadPresets();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/** Turns anything stored (old shapes included) into a valid, normalized look. */
export function cleanLook(a: Partial<Look> | Record<string, unknown> | undefined): Look {
  const x = (a ?? {}) as Partial<Omit<Look, 'font'>> & { font?: string };
  const okColors = (o: unknown): ColorOverrides | undefined => {
    if (!o || typeof o !== 'object') return undefined;
    const out: ColorOverrides = {};
    for (const f of COLOR_FIELDS) {
      const v = (o as Record<string, unknown>)[f.key];
      if (typeof v === 'string' && v.length < 80) out[f.key] = v;
    }
    return Object.keys(out).length ? out : undefined;
  };
  const themeId =
    typeof x.theme === 'string' && /^[a-z0-9-]+$/.test(x.theme) && x.theme !== 'look'
      ? (RETIRED_THEMES[x.theme] ?? x.theme)
      : DEFAULT_LOOK.theme;
  const legacyDef = findTheme(themeId);
  const light = okColors(x.colors?.light);
  const darkC = okColors(x.colors?.dark);

  // Migrate legacy `font: 'theme'` to an explicit FontId so switching colour schemes never surprises.
  let font: FontId = DEFAULT_LOOK.font;
  if (FONT_IDS.includes(x.font as FontId)) font = x.font as FontId;
  else if (x.font === 'theme') font = legacyDef?.font ?? DEFAULT_LOOK.font;

  // Migrate legacy `corners` ('sharp' | 'standard' | 'round') into a single explicit `radius` number.
  let radius = DEFAULT_LOOK.radius;
  if (typeof x.radius === 'number' && Number.isFinite(x.radius)) {
    radius = Math.max(0, Math.min(20, Math.round(x.radius)));
  } else if (x.corners === 'sharp') {
    radius = 2;
  } else if (x.corners === 'round') {
    radius = 12;
  } else if (x.corners === 'standard' && typeof legacyDef?.radius === 'number') {
    radius = Math.max(0, Math.min(20, Math.round(legacyDef.radius)));
  }

  return {
    theme: themeId,
    mode: x.mode === 'dark' || x.mode === 'system' || x.mode === 'light' ? x.mode : DEFAULT_LOOK.mode,
    accent: ACCENTS.some((ac) => ac.id === x.accent) ? x.accent! : DEFAULT_LOOK.accent,
    radius,
    font,
    ...(x.numbers === 'mono' ? { numbers: 'mono' as const } : {}),
    textSize: TEXT_SIZE_IDS.includes(x.textSize as TextSize) ? (x.textSize as TextSize) : DEFAULT_LOOK.textSize,
    surface: SURFACE_IDS.includes(x.surface as SurfaceStyle) ? (x.surface as SurfaceStyle) : DEFAULT_LOOK.surface,
    density: DENSITY_IDS.includes(x.density as Density) ? (x.density as Density) : DEFAULT_LOOK.density,
    ...(light || darkC ? { colors: { ...(light ? { light } : {}), ...(darkC ? { dark: darkC } : {}) } } : {}),
  };
}

function load(): Saved {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    // Older saves stored the look's fields at the top level.
    const look = cleanLook(raw.look ?? raw);
    return { look, updated: typeof raw.updated === 'string' ? raw.updated : '', customized: raw.customized ?? !!raw.theme };
  } catch {
    return { look: DEFAULT_LOOK, updated: '', customized: false };
  }
}

function loadPresets(): Preset[] {
  try {
    const list = JSON.parse(localStorage.getItem(PRESETS_KEY) || '[]');
    return Array.isArray(list) ? list.filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string').map((p) => ({ id: p.id, name: p.name, look: cleanLook(p.look) })) : [];
  } catch {
    return [];
  }
}

export function resolveMode(mode: Mode): 'light' | 'dark' {
  return mode === 'system' ? (dark().matches ? 'dark' : 'light') : mode;
}

/** The colour scheme with the look's custom colour overrides on top. */
export function lookTheme(look: Look): ThemeDefinition | undefined {
  const base = findTheme(look.theme) ?? findTheme(DEFAULT_LOOK.theme);
  if (!base || !look.colors) return base;
  const merge = (colors: ThemeColors | undefined, over: ColorOverrides | undefined): ThemeColors | undefined =>
    colors || over ? ({ ...(colors ?? base.dark ?? base.light)!, ...(over ?? {}) } as ThemeColors) : undefined;
  return { ...base, id: 'look', light: merge(base.light, look.colors.light), dark: merge(base.dark, look.colors.dark) };
}

function apply() {
  const root = document.documentElement;
  const look = saved.look;
  const theme = lookTheme(look);
  // A colour scheme with only one mode (most Omarchy palettes are dark only) keeps that mode.
  const mode = theme ? modeFor(theme, resolveMode(look.mode)) : resolveMode(look.mode);
  const css = theme?.id === 'look' ? themeCss(theme) : '';
  setLookCss(css);
  root.dataset.theme = theme?.id ?? DEFAULT_LOOK.theme;
  root.dataset.mode = mode;
  root.classList.toggle('dark', mode === 'dark');
  if (look.accent === 'theme') delete root.dataset.accent;
  else root.dataset.accent = look.accent;
  const radius = look.radius;
  root.style.setProperty('--radius', `${radius}px`);
  if (look.numbers === 'mono') root.dataset.numbers = 'mono';
  else delete root.dataset.numbers;
  const font = fontStack(look.font);
  root.style.setProperty('--app-font', font);
  root.dataset.font = look.font;
  const surface = look.surface ?? 'standard';
  const density = look.density ?? 'default';
  const textSize = look.textSize ?? 'default';
  root.dataset.surface = surface;
  root.dataset.density = density;
  root.dataset.textSize = textSize;
  // For index.html, so the next visit starts in the exact right colours, font, corners and spacing.
  try {
    const only = theme && !(theme.light && theme.dark) ? (theme.dark ? 'dark' : 'light') : null;
    localStorage.setItem(
      BOOT_KEY,
      JSON.stringify({ css: theme ? themeCss(theme) : '', theme: theme?.id, font, fontId: look.font, only, radius, surface, density, textSize }),
    );
  } catch {
    /* storage unavailable */
  }
}

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(saved));
    localStorage.setItem(PRESETS_KEY, JSON.stringify(presets));
  } catch {
    /* private window: remembered for this visit only */
  }
}

/** Change part of the look (the person's own choice: remembered and synced). */
export function setAppearance(next: Partial<Look>) {
  saved = { look: cleanLook({ ...saved.look, ...next }), updated: new Date().toISOString(), customized: true };
  persist();
  apply();
  notify();
}

/** Replace the whole look (e.g. applying a Starter Theme, saved Preset or Company Theme). */
export function applyLook(look: Look) {
  saved = { look: cleanLook(look), updated: new Date().toISOString(), customized: true };
  persist();
  apply();
  notify();
}

/** Change one colour of the current mode's colours, or clear it with undefined. */
export function setColor(key: ColorKey, value: string | undefined) {
  const mode = currentMode();
  const colors = { ...(saved.look.colors ?? {}) };
  const over = { ...(colors[mode] ?? {}) };
  if (value === undefined) delete over[key];
  else over[key] = value;
  if (Object.keys(over).length) colors[mode] = over;
  else delete colors[mode];
  setAppearance({ colors: Object.keys(colors).length ? colors : undefined });
}

/** Undo every colour change. */
export const resetColors = () => setAppearance({ colors: undefined });

/** The mode the app is showing right now (after the colour scheme's own limits). */
export function currentMode(): 'light' | 'dark' {
  const theme = lookTheme(saved.look);
  return theme ? modeFor(theme, resolveMode(saved.look.mode)) : resolveMode(saved.look.mode);
}

/** Every colour of the look in the current mode, filled in by the engine. */
export function currentColors() {
  const theme = lookTheme(saved.look);
  const mode = currentMode();
  const c = theme?.[mode] ?? theme?.light ?? theme?.dark;
  return c ? complete(c, mode === 'dark') : undefined;
}

// ---------- Saved themes (Presets) ----------

export function savePreset(name: string): Preset {
  const p: Preset = { id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: name.trim() || 'My theme', look: saved.look };
  presets = [...presets, p];
  touch();
  return p;
}
export function updatePreset(id: string) {
  presets = presets.map((p) => (p.id === id ? { ...p, look: saved.look } : p));
  touch();
}
export function renamePreset(id: string, name: string) {
  presets = presets.map((p) => (p.id === id ? { ...p, name: name.trim() || p.name } : p));
  touch();
}
export function deletePreset(id: string) {
  presets = presets.filter((p) => p.id !== id);
  touch();
}

function touch() {
  saved = { ...saved, updated: new Date().toISOString(), customized: true };
  persist();
  notify();
}

// ---------- Syncing with the person's Preferences record and the company theme ----------

export interface Snapshot {
  look: Look;
  presets: Preset[];
  updated: string;
  customized: boolean;
}
let snap: Snapshot = { ...saved, presets };
const refresh = () => {
  snap = { ...saved, presets };
};

/** Take a look and presets saved elsewhere (another device), without marking them as a new change. */
export function adoptRemote(remote: { look: Look; presets: Preset[]; updated: string }) {
  saved = { look: cleanLook(remote.look), updated: remote.updated, customized: true };
  presets = remote.presets.map((p) => ({ ...p, look: cleanLook(p.look) }));
  persist();
  apply();
  notify();
}

/** Start from the company theme (someone who has never changed their own look). */
export function adoptCompanyLook(look: Look) {
  saved = { look: cleanLook(look), updated: saved.updated, customized: false };
  persist();
  apply();
  notify();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
listeners.add(refresh);

/** Call once at start-up: applies the saved look and follows the system setting. */
export function initAppearance() {
  apply();
  subscribeThemes(() => {
    apply();
    notify();
  });
  dark().addEventListener('change', () => {
    if (saved.look.mode !== 'system') return;
    apply();
    notify();
  });
}

/** Every colour scheme the app knows (shipped and imported), for Settings. */
export function useThemes(): ThemeEntry[] {
  return useSyncExternalStore(subscribeThemes, allThemes);
}

/** The look, presets and sync state; re-renders on any change. */
export function useLookState(): Snapshot {
  return useSyncExternalStore(subscribe, () => snap);
}

export function useAppearance() {
  const s = useLookState();
  return { ...s.look, resolved: resolveMode(s.look.mode), presets: s.presets };
}
