// What a color scheme is: a name and the colours for light and/or dark mode.
// Only background, foreground and primary are required; the engine (./engine.ts)
// works out every other colour from them. Built-in schemes spell everything out;
// imported and agent-written schemes can give as little or as much as they like.
//
// A complete Theme / Look combines a color scheme with typography, corner radius,
// surface elevation, spacing density, and text size.

/** The ten category colours behind statuses, task types, avatars and the Accent choice. */
export type PaletteSlot = 'red' | 'orange' | 'amber' | 'green' | 'teal' | 'cyan' | 'blue' | 'purple' | 'pink' | 'gray';
export const PALETTE_SLOTS: PaletteSlot[] = ['red', 'orange', 'amber', 'green', 'teal', 'cyan', 'blue', 'purple', 'pink', 'gray'];

/** Any CSS colour: '#509475', 'oklch(0.64 0.175 44)', 'rgb(…)'. */
type Color = string;

export interface ThemeColors {
  /** The page behind everything. */
  background: Color;
  /** Headings and strong text. */
  foreground: Color;
  /** The accent: primary buttons, links, highlights. */
  primary: Color;

  // Optional: worked out from the three above when left out.
  /** Body text, a touch softer than foreground. */
  text?: Color;
  /** Cards, tables, panels. */
  card?: Color;
  sidebar?: Color;
  /** Subtle surfaces: hover rows, tab strips, chips. */
  muted?: Color;
  /** Secondary text. */
  mutedForeground?: Color;
  /** Placeholder and disabled text. */
  faint?: Color;
  /** Hover tint on menus and selected items. */
  accent?: Color;
  /** Text on primary-coloured buttons. */
  primaryForeground?: Color;
  destructive?: Color;
  border?: Color;
  borderStrong?: Color;
  info?: Color;
  success?: Color;
  warning?: Color;
  /** Category colours; any left out are worked out from the others. */
  palette?: Partial<Record<PaletteSlot, Color>>;
}

export type FontId = 'inter' | 'jakarta' | 'dm-sans' | 'plex' | 'nunito' | 'jetbrains-mono' | 'system';
export type SurfaceStyle = 'flat' | 'standard' | 'elevated';
export type Density = 'compact' | 'default' | 'spacious';
export type TextSize = 'compact' | 'default' | 'comfortable';

/** The color-scheme groups in Settings → Appearance (see THEME_PACKS in ./packs). */
export type ThemeStyle = 'clean' | 'soft' | 'terminal';

export interface ThemeDefinition {
  /** Lower-case, dashes: 'osaka-jade'. Prefix your own, e.g. 'acme-brand'. */
  id: string;
  name: string;
  note?: string;
  /** Which group it's shown in. Imported schemes are listed on their own. */
  style?: ThemeStyle;
  /** At least one of light or dark. A scheme with only one keeps it whatever mode is chosen. */
  light?: ThemeColors;
  dark?: ThemeColors;
  /** Optional style hints carried in exported/imported BuildTrack theme files and legacy migrations. */
  font?: FontId;
  radius?: number;
  surface?: SurfaceStyle;
  density?: Density;
  textSize?: TextSize;
  numbers?: 'proportional' | 'mono';
}

export const defineTheme = (t: ThemeDefinition): ThemeDefinition => t;

// ---------- A person's complete theme / look (Settings → Appearance) ----------

export type Mode = 'light' | 'dark' | 'system';
/** 'theme' keeps the colour scheme's own accent; anything else is one of its category colours. */
export type Accent = 'theme' | PaletteSlot;
/** Legacy corner choice kept for migrating older saved looks. */
export type Corners = 'sharp' | 'standard' | 'round';
/** Legacy font choice kept for migrating older saved looks ('theme' migrates to a concrete FontId). */
export type FontChoice = 'theme' | FontId;
/** The colours a person changed on top of their colour scheme, per mode. */
export type ColorKey = Exclude<keyof ThemeColors, 'palette'>;
export type ColorOverrides = Partial<Record<ColorKey, string>>;

export interface Look {
  /** The colour scheme id (e.g. 'buildtrack', 'concrete', 'omarchy-tokyo-night'). */
  theme: string;
  mode: Mode;
  accent: Accent;
  /** Corner rounding in px (0..20). */
  radius: number;
  /** Legacy field accepted on load from older saves and migrated into `radius`. */
  corners?: Corners;
  /** The UI typeface. */
  font: FontId;
  /** Money and other numbers in a monospaced font, so columns line up. */
  numbers?: 'proportional' | 'mono';
  /** Overall text size scale. */
  textSize?: TextSize;
  /** Card/panel elevation and border style. */
  surface?: SurfaceStyle;
  /** Padding, row height and control spacing. */
  density?: Density;
  colors?: { light?: ColorOverrides; dark?: ColorOverrides };
}

/** A curated, ready-to-use complete theme bundling colour scheme, font, corners, surface and spacing. */
export interface StarterTheme {
  id: string;
  name: string;
  note: string;
  look: Look;
}

export interface Preset {
  id: string;
  name: string;
  look: Look;
}

/** A person's saved look and presets, kept with the company data so they follow them between devices. */
export interface Preferences {
  id: string; // the team member's id
  look: Look;
  presets: Preset[];
  updated: string; // ISO time of the last change
}
