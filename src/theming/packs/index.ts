// The themes BuildTrack ships with, grouped for Settings → Appearance. Each is a
// starting point: pick one, then change anything under Customize.
import { omarchyTheme } from '../omarchy';
import type { ThemeDefinition, ThemeStyle } from '../types';
import { BUILTIN_THEMES } from './builtin';
import { OMARCHY_THEMES } from './omarchy-data';

export interface ThemePack {
  id: string;
  name: string;
  /** One line under the group's name in Settings → Appearance. */
  note?: string;
  themes: ThemeDefinition[];
}

const SHIPPED: ThemeDefinition[] = [
  ...BUILTIN_THEMES,
  ...OMARCHY_THEMES.map((t) => ({ ...omarchyTheme(t.toml, t.id, t.name), note: t.note, style: t.style })),
];

/** The colour-scheme groups, in order; each scheme's `style` says which it's in. */
const STYLES: { id: ThemeStyle; name: string; note: string }[] = [
  { id: 'clean', name: 'BuildTrack & Field', note: 'Brand, architectural and high-contrast palettes.' },
  { id: 'soft', name: 'Warm & Natural', note: 'Calm greens, paper, wood and violet tones.' },
  { id: 'terminal', name: 'Omarchy & Editor', note: 'Classic developer palettes from the Omarchy desktop.' },
];

export const THEME_PACKS: ThemePack[] = STYLES.map((s) => ({ ...s, themes: SHIPPED.filter((t) => t.style === s.id) }));

/**
 * Themes that were removed, and the closest one still shipped. Saved looks, presets
 * and the company theme that name an old id are moved over (see cleanLook in
 * src/appearance.ts), so nobody's screen changes to something unrelated.
 */
export const RETIRED_THEMES: Record<string, string> = {
  nord: 'blueprint',
  'tokyo-night': 'blueprint',
  gruvbox: 'kraft',
  catppuccin: 'sage',
  'rose-pine': 'walnut',
  solarized: 'sage',
  'omarchy-catppuccin': 'omarchy-tokyo-night',
  'omarchy-catppuccin-latte': 'omarchy-flexoki-light',
  'omarchy-rose-pine': 'omarchy-flexoki-light',
  'omarchy-ethereal': 'omarchy-tokyo-night',
  'omarchy-everforest': 'omarchy-gruvbox',
  'omarchy-hackerman': 'omarchy-tokyo-night',
  'omarchy-jade-horse': 'omarchy-gruvbox',
  'omarchy-kanagawa': 'omarchy-tokyo-night',
  'omarchy-last-horizon': 'omarchy-tokyo-night',
  'omarchy-lumon': 'omarchy-tokyo-night',
  'omarchy-lupine': 'omarchy-flexoki-light',
  'omarchy-matte-black': 'omarchy-gruvbox',
  'omarchy-miasma': 'omarchy-gruvbox',
  'omarchy-nord': 'omarchy-tokyo-night',
  'omarchy-retro-82': 'omarchy-tokyo-night',
  'omarchy-ristretto': 'omarchy-gruvbox',
  'omarchy-solitude': 'omarchy-tokyo-night',
  'omarchy-starship': 'omarchy-tokyo-night',
  'omarchy-vantablack': 'omarchy-tokyo-night',
  'omarchy-white': 'omarchy-flexoki-light',
};
