// Pre-made starter themes: each is a complete Look bundling colour scheme, mode,
// typeface, corner radius, surface style, spacing density and text size.
// Clicking one applies the whole bundle; every piece can then be tuned independently.
import type { Look, StarterTheme } from './types';

export const STARTER_THEMES: StarterTheme[] = [
  {
    id: 'buildtrack',
    name: 'BuildTrack',
    note: 'Warm white & safety orange · balanced default',
    look: {
      theme: 'buildtrack',
      mode: 'light',
      accent: 'theme',
      font: 'inter',
      radius: 6,
      surface: 'standard',
      density: 'default',
      textSize: 'default',
    },
  },
  {
    id: 'cozy-walnut',
    name: 'Cozy Walnut',
    note: 'Warm wood, soft corners & roomy spacing',
    look: {
      theme: 'walnut',
      mode: 'light',
      accent: 'theme',
      font: 'nunito',
      radius: 16,
      surface: 'elevated',
      density: 'spacious',
      textSize: 'comfortable',
    },
  },
  {
    id: 'sage-studio',
    name: 'Sage Studio',
    note: 'Calm greens, elevated cards & modern sans',
    look: {
      theme: 'sage',
      mode: 'light',
      accent: 'theme',
      font: 'jakarta',
      radius: 12,
      surface: 'elevated',
      density: 'spacious',
      textSize: 'default',
    },
  },
  {
    id: 'concrete-craft',
    name: 'Concrete Craft',
    note: 'Poured grey & safety yellow · grounded & clean',
    look: {
      theme: 'concrete',
      mode: 'light',
      accent: 'theme',
      font: 'dm-sans',
      radius: 6,
      surface: 'standard',
      density: 'default',
      textSize: 'default',
    },
  },
  {
    id: 'blueprint-technical',
    name: 'Blueprint Technical',
    note: 'Drawing-set blues, crisp borders & compact rows',
    look: {
      theme: 'blueprint',
      mode: 'light',
      accent: 'theme',
      font: 'plex',
      numbers: 'mono',
      radius: 2,
      surface: 'flat',
      density: 'compact',
      textSize: 'compact',
    },
  },
  {
    id: 'graphite-minimal',
    name: 'Graphite Minimal',
    note: 'Pure monochrome with crisp flat panels',
    look: {
      theme: 'graphite',
      mode: 'light',
      accent: 'theme',
      font: 'inter',
      radius: 4,
      surface: 'flat',
      density: 'default',
      textSize: 'default',
    },
  },
  {
    id: 'site-hi-vis',
    name: 'Site Hi-Vis',
    note: 'Maximum contrast & larger type for bright sun',
    look: {
      theme: 'hi-vis',
      mode: 'light',
      accent: 'theme',
      font: 'jakarta',
      numbers: 'mono',
      radius: 4,
      surface: 'flat',
      density: 'default',
      textSize: 'comfortable',
    },
  },
  {
    id: 'tokyo-terminal',
    name: 'Tokyo Terminal',
    note: 'Deep navy, square 0px corners & monospace',
    look: {
      theme: 'omarchy-tokyo-night',
      mode: 'dark',
      accent: 'theme',
      font: 'jetbrains-mono',
      numbers: 'mono',
      radius: 0,
      surface: 'flat',
      density: 'compact',
      textSize: 'compact',
    },
  },
  {
    id: 'flexoki-paper',
    name: 'Flexoki Paper',
    note: 'Warm ink on paper, square corners & mono',
    look: {
      theme: 'omarchy-flexoki-light',
      mode: 'light',
      accent: 'theme',
      font: 'jetbrains-mono',
      numbers: 'mono',
      radius: 0,
      surface: 'flat',
      density: 'compact',
      textSize: 'default',
    },
  },
];

/** Whether two normalized looks represent the exact same visual settings. */
export function sameLook(a: Look, b: Look): boolean {
  return (
    a.theme === b.theme &&
    a.mode === b.mode &&
    a.accent === b.accent &&
    a.font === b.font &&
    a.radius === b.radius &&
    (a.numbers ?? 'proportional') === (b.numbers ?? 'proportional') &&
    (a.textSize ?? 'default') === (b.textSize ?? 'default') &&
    (a.surface ?? 'standard') === (b.surface ?? 'standard') &&
    (a.density ?? 'default') === (b.density ?? 'default') &&
    JSON.stringify(a.colors ?? null) === JSON.stringify(b.colors ?? null)
  );
}
