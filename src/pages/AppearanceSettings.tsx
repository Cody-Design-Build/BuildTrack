// Settings → Appearance: the person's look (mode, theme, colours, accent, font, corners),
// their presets and the company theme. The look itself lives in src/appearance.ts.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Check, Monitor, Moon, Sun, type LucideIcon } from 'lucide-react';
import { useStore } from '../store';
import {
  ACCENTS, COLOR_FIELDS, applyLook, cornerOptions, currentMode, deletePreset, lookRadius, lookTheme, renamePreset, resetColors, resolveMode, savePreset, setAppearance,
  setColor, updatePreset, useLookState, useThemes, type Accent, type FontChoice, type Look, type Mode,
} from '../appearance';
import { useIsAdmin } from '../lib/useIsAdmin';
import { FONTS, fontStack, modeFor } from '../theming/engine';
import { omarchyTheme } from '../theming/omarchy';
import { findTheme, importTheme, isTheme, removeImportedTheme, type ThemeEntry } from '../theming/registry';
import type { ThemeDefinition } from '../theming/types';
import { cn } from '@/lib/utils';
import { Switch } from '@/components/ui/switch';
import { SettingsCard } from './SettingsCard';

export function AppearanceSettings() {
  const { look, presets } = useLookState();
  // The theme as shown: the chosen one with the person's colour changes on top.
  const theme = lookTheme(look);
  return (
    <>
      <PresetsCard presets={presets} look={look} />
      <CompanyThemeCard look={look} />
      <ModeCard look={look} theme={theme} />
      <ThemeCard look={look} theme={theme} />
      <ColorsCard look={look} mode={currentMode()} />
      <AccentCard look={look} theme={theme} />
      <FontCard look={look} theme={theme} />
      <CornersCard look={look} theme={theme} />
    </>
  );
}

type CardProps = { look: Look; theme: ThemeDefinition | undefined };

const MODES: { id: Mode; label: string; icon: LucideIcon }[] = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'system', label: 'System', icon: Monitor },
];

function ModeCard({ look, theme }: CardProps) {
  const shown = { theme: theme?.id ?? look.theme, accent: look.accent, radius: lookRadius(look, theme) };
  const modeOf = (m: 'light' | 'dark') => (theme ? modeFor(theme, m) : m);
  return (
    <SettingsCard title="Mode" note="System follows your computer's light or dark setting. Themes made for one mode only keep that mode.">
      <div className="grid grid-cols-3 gap-3">
        {MODES.map(({ id, label, icon: Icon }) => (
          <Choice key={id} selected={look.mode === id} onSelect={() => setAppearance({ mode: id })} label={label} icon={<Icon className="size-4" />}>
            {id === 'system' ? (
              <div className="flex">
                <Preview {...shown} mode={modeOf('light')} className="w-1/2 rounded-r-none border-r-0" />
                <Preview {...shown} mode={modeOf('dark')} className="w-1/2 rounded-l-none border-l-0" />
              </div>
            ) : (
              <Preview {...shown} mode={modeOf(id)} />
            )}
          </Choice>
        ))}
      </div>
    </SettingsCard>
  );
}

function ThemeCard({ look, theme: effective }: CardProps) {
  const themes = useThemes();
  const current = themes.find((e) => e.theme.id === look.theme)?.theme;
  // each theme in the chosen mode, or the one it has
  const wanted = resolveMode(look.mode);
  const file = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState('');

  // Group by where each theme comes from: each shipped pack, then those imported here.
  const groups: { key: string; label: string; note?: string; entries: ThemeEntry[] }[] = [];
  for (const e of themes) {
    const key = e.pack?.id ?? 'imported';
    let g = groups.find((x) => x.key === key);
    if (!g) groups.push((g = { key, label: e.pack?.name ?? 'Imported into this browser', note: e.pack?.note, entries: [] }));
    g.entries.push(e);
  }

  const importFile = async (f: File) => {
    setNote('');
    try {
      const text = await f.text();
      let def: ThemeDefinition;
      if (text.trim().startsWith('{')) {
        const parsed = JSON.parse(text);
        if (!isTheme(parsed)) throw new Error('That file isn’t a BuildTrack theme.');
        const id = parsed.id === 'look' ? `imported-${slug(parsed.name)}` : parsed.id.startsWith('imported-') ? parsed.id : `imported-${parsed.id}`;
        def = { ...parsed, id };
      } else {
        const fromName = f.name.replace(/\.toml$/i, '');
        const name = (prompt('Name this theme', fromName === 'colors' ? '' : fromName) ?? '').trim();
        if (!name) return;
        def = omarchyTheme(text, `imported-${slug(name)}`, name);
      }
      importTheme(def);
      setAppearance({ theme: def.id, colors: undefined });
      setNote(`Imported “${def.name}”.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'Couldn’t read that file.');
    }
  };

  const download = () => {
    if (!effective) return;
    const out = { ...effective, id: effective.id === 'look' ? `${current?.id ?? 'my'}-custom` : effective.id, name: effective.id === 'look' ? `${current?.name ?? 'My'} (custom)` : effective.name };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }));
    a.download = `${out.id}.buildtrack-theme.json`;
    a.click();
  };

  const pick = (id: string) => {
    if (look.colors && !confirm('Switching theme clears the colours you changed. Save them as a preset first if you want to keep them. Switch?')) return;
    setAppearance({ theme: id, colors: undefined });
  };

  return (
    <SettingsCard title="Theme" note="A starting point: pick one, then change anything below. Budgets and invoices you send to customers always stay black on white.">
      <div className="space-y-5">
        {groups.map((g) => (
          <div key={g.key}>
            <div className="mb-2 flex flex-wrap items-baseline gap-x-2">
              <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{g.label}</span>
              {g.note && <span className="text-xs text-muted-foreground">{g.note}</span>}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {g.entries.map(({ theme: t }) => (
                <Choice key={t.id} selected={look.theme === t.id} onSelect={() => pick(t.id)} label={t.name} labelFont={fontStack(t.font)} note={themeNote(t)}>
                  {/* the corners picking this theme would give: the person's Corners choice, or the theme's own */}
                  <Preview theme={t.id} accent={look.accent} mode={modeFor(t, wanted)} radius={lookRadius({ ...look, theme: t.id }, t)} />
                </Choice>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-2 border-t pt-4">
        <input
          ref={file}
          type="file"
          accept=".toml,.json,application/json,text/plain"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void importFile(f);
          }}
        />
        <button type="button" className="btn" onClick={() => file.current?.click()}>
          Import theme…
        </button>
        <button type="button" className="btn" onClick={download} disabled={!effective}>
          Download this theme
        </button>
        {current?.id.startsWith('imported-') && (
          <button type="button" className="btn danger" onClick={() => confirm(`Remove “${current.name}” from this browser?`) && (removeImportedTheme(current.id), setAppearance({ theme: 'buildtrack', colors: undefined }))}>
            Remove “{current.name}”
          </button>
        )}
      </div>
      <p className="form-note small mt-2 text-muted-foreground">
        Import a downloaded BuildTrack theme or an Omarchy <code>colors.toml</code>. Imported themes stay in this browser.
      </p>
      {note && <p className="form-note small mt-1">{note}</p>}
    </SettingsCard>
  );
}

function AccentCard({ look, theme }: CardProps) {
  return (
    <SettingsCard title="Accent colour" note="Buttons, links and highlights, picked from the theme's own palette. To use any colour, change Accent under Customize colours.">
      <div className="flex flex-wrap gap-2">
        {ACCENTS.map((a) => (
          <AccentSwatch key={a.id} id={a.id} name={a.name} theme={theme?.id ?? look.theme} mode={currentMode()} selected={look.accent === a.id} />
        ))}
      </div>
    </SettingsCard>
  );
}

const FONT_OPTIONS: { id: FontChoice; name: string }[] = [{ id: 'theme', name: 'Theme’s font' }, ...FONTS.map((f) => ({ id: f.id, name: f.name }))];

function FontCard({ look, theme }: CardProps) {
  return (
    <SettingsCard title="Font" note="The app's typeface. Customer documents keep the standard font.">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {FONT_OPTIONS.map((f) => (
          <Choice
            key={f.id}
            selected={look.font === f.id}
            onSelect={() => setAppearance({ font: f.id })}
            label={f.name}
            note={f.id === 'theme' ? FONTS.find((x) => x.id === (theme?.font ?? 'inter'))?.name : undefined}
          >
            <div className="flex h-16 flex-col justify-center rounded-md border bg-card px-3" style={{ fontFamily: fontStack(f.id === 'theme' ? theme?.font : f.id) }}>
              <span className="text-lg font-semibold leading-tight">Good morning</span>
              <span className="text-sm tabular-nums text-muted-foreground">$1,672,957 · 12/04</span>
            </div>
          </Choice>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <div>
          <div className="text-sm font-medium">Numbers in a monospaced font</div>
          <div className="text-xs text-muted-foreground">Money and figures line up in columns, like a spreadsheet.</div>
        </div>
        <Switch checked={look.numbers === 'mono'} onCheckedChange={(on) => setAppearance({ numbers: on ? 'mono' : undefined })} aria-label="Numbers in a monospaced font" />
      </div>
    </SettingsCard>
  );
}

function CornersCard({ look, theme }: CardProps) {
  const radius = lookRadius(look, theme);
  return (
    <SettingsCard title="Corners" note="How rounded cards, buttons and fields are. Badges and avatars stay round.">
      <div className="grid grid-cols-3 gap-3">
        {cornerOptions(theme).map((c) => (
          <Choice key={c.id} selected={look.radius === undefined && look.corners === c.id} onSelect={() => setAppearance({ corners: c.id, radius: undefined })} label={c.label} note={c.note}>
            <CornerSample px={c.px} />
          </Choice>
        ))}
      </div>
      <label className="mt-4 flex items-center gap-3 border-t pt-4 text-sm">
        <span className="w-28 shrink-0 font-medium">Exact size</span>
        <input type="range" min={0} max={20} value={radius} onChange={(e) => setAppearance({ radius: Number(e.target.value) })} className="flex-1 accent-[var(--primary)]" />
        <span className="w-12 text-right tabular-nums text-muted-foreground">{radius}px</span>
      </label>
    </SettingsCard>
  );
}

/** Customize colours: every colour of the current mode, with the value actually showing. */
function ColorsCard({ look, mode }: { look: Look; mode: 'light' | 'dark' }) {
  const over = look.colors?.[mode] ?? {};
  const changed = Object.keys(look.colors?.light ?? {}).length + Object.keys(look.colors?.dark ?? {}).length;
  const shown = useShownColors(look, mode);
  const groups = [...new Set(COLOR_FIELDS.map((f) => f.group))];
  return (
    <SettingsCard
      title="Customize colours"
      note={`Change any colour of the ${mode} version of your theme. Anything you leave alone follows the theme. ${changed ? `${changed} changed.` : ''}`}
    >
      <div className="space-y-4">
        {groups.map((g) => (
          <div key={g}>
            <div className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">{g}</div>
            <div className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
              {COLOR_FIELDS.filter((f) => f.group === g).map((f) => (
                <ColorField key={f.key} label={f.label} value={shown[f.key] ?? '#000000'} changed={f.key in over} onChange={(v) => setColor(f.key, v)} onReset={() => setColor(f.key, undefined)} />
              ))}
            </div>
          </div>
        ))}
      </div>
      {changed > 0 && (
        <div className="mt-4 border-t pt-4">
          <button type="button" className="btn" onClick={() => confirm('Undo every colour you changed (light and dark)?') && resetColors()}>
            Reset all colours to the theme
          </button>
        </div>
      )}
    </SettingsCard>
  );
}

function ColorField({ label, value, changed, onChange, onReset }: { label: string; value: string; changed: boolean; onChange: (v: string) => void; onReset: () => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const v = text.trim();
    if (v && v !== value && CSS.supports('color', v)) onChange(v);
    else setText(value);
  };
  return (
    <div className="flex items-center gap-2 py-1">
      <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} className="size-8 shrink-0 cursor-pointer rounded-md border bg-transparent p-0.5" />
      <span className={cn('min-w-0 flex-1 truncate text-sm', changed && 'font-medium')}>{label}</span>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
        aria-label={`${label} colour code`}
        className="h-8 w-24 rounded-md border bg-background px-2 font-mono text-xs"
      />
      <button type="button" onClick={onReset} disabled={!changed} className="h-8 w-12 text-xs text-muted-foreground hover:text-foreground disabled:invisible" title="Back to the theme's colour">
        Reset
      </button>
    </div>
  );
}

/** The colours as the browser actually shows them (derived ones included), as #rrggbb. */
function useShownColors(look: Look, mode: 'light' | 'dark') {
  const [shown, setShown] = useState<Record<string, string>>({});
  useEffect(() => {
    const probe = document.createElement('div');
    probe.hidden = true;
    document.body.append(probe);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const out: Record<string, string> = {};
    for (const f of COLOR_FIELDS) {
      probe.style.color = `var(--${f.key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())})`;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = getComputedStyle(probe).color;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      out[f.key] = '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('');
    }
    probe.remove();
    setShown(out);
  }, [look, mode]);
  return shown;
}

function PresetsCard({ presets, look }: { presets: { id: string; name: string; look: Look }[]; look: Look }) {
  const [name, setName] = useState('');
  const same = (a: Look) => JSON.stringify(a) === JSON.stringify(look);
  return (
    <SettingsCard title="Presets" note="Save your whole look (theme, colours, font, corners) under a name and switch back to it any time. Your settings and presets are remembered on this device and, when signed in, follow you to others.">
      {presets.length > 0 && (
        <div className="mb-4 divide-y rounded-md border">
          {presets.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-sm font-medium">
                {p.name}
                {same(p.look) && <span className="ml-2 text-xs font-normal text-muted-foreground">in use</span>}
              </span>
              <button type="button" className="btn btn-sm" onClick={() => applyLook(p.look)} disabled={same(p.look)}>Use</button>
              <button type="button" className="btn btn-sm" onClick={() => updatePreset(p.id)} disabled={same(p.look)} title="Save your current look into this preset">Update</button>
              <button type="button" className="btn btn-sm" onClick={() => { const n = prompt('Rename preset', p.name); if (n) renamePreset(p.id, n); }}>Rename</button>
              <button type="button" className="btn btn-sm danger" onClick={() => confirm(`Delete the preset “${p.name}”?`) && deletePreset(p.id)}>Delete</button>
            </div>
          ))}
        </div>
      )}
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          savePreset(name || `Look ${presets.length + 1}`);
          setName('');
        }}
      >
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. Night shift" className="h-9 min-w-0 flex-1 rounded-md border bg-background px-3 text-sm" />
        <button type="submit" className="btn primary">Save current look</button>
      </form>
    </SettingsCard>
  );
}

function CompanyThemeCard({ look }: { look: Look }) {
  const { db, update } = useStore();
  const company = db.companyLook;
  const canSet = useIsAdmin();
  const themeName = (l: Look) => findTheme(l.theme)?.name ?? l.theme;
  const same = !!company && JSON.stringify(company) === JSON.stringify(look);
  return (
    <SettingsCard title="Company theme" note="The look everyone starts with until they change their own, and can return to any time.">
      <p className="text-sm">
        {company ? (
          <>
            Set to <b>{themeName(company)}</b>
            {company.colors ? ' with custom colours' : ''}.{same && <span className="ml-2 text-muted-foreground">You’re using it.</span>}
          </>
        ) : (
          <span className="text-muted-foreground">Not set: people start on BuildTrack’s default look.</span>
        )}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {company && !same && (
          <button type="button" className="btn" onClick={() => applyLook(company)}>
            Use the company theme
          </button>
        )}
        {canSet && !same && (
          <button type="button" className="btn primary" onClick={() => confirm('Make your current look the company theme? People who haven’t chosen their own look will switch to it.') && update((d) => ({ ...d, companyLook: look }))}>
            Make my look the company theme
          </button>
        )}
        {canSet && company && (
          <button type="button" className="btn danger" onClick={() => confirm('Remove the company theme?') && update((d) => ({ ...d, companyLook: undefined }))}>
            Remove company theme
          </button>
        )}
      </div>
      {!canSet && <p className="form-note small mt-2 text-muted-foreground">Owners and admins can set the company theme.</p>}
    </SettingsCard>
  );
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'theme';

/** The theme's own note, and whether it has only one mode. */
function themeNote(t: ThemeDefinition) {
  const only = t.light && t.dark ? '' : t.dark ? 'Dark only' : 'Light only';
  return [t.note, only].filter(Boolean).join(' · ') || undefined;
}

/** A card with a button and a field, drawn at the given corner size. */
function CornerSample({ px: r }: { px: number }) {
  return (
    <div aria-hidden className="flex h-20 flex-col justify-center gap-2 border bg-card p-3" style={{ borderRadius: r }}>
      <div className="h-5 w-3/4 border bg-background" style={{ borderRadius: Math.max(0, r - 2) }} />
      <div className="h-5 w-16 bg-primary" style={{ borderRadius: Math.max(0, r - 2) }} />
    </div>
  );
}

function Choice({
  selected,
  onSelect,
  label,
  note,
  icon,
  labelFont,
  children,
}: {
  selected: boolean;
  onSelect: () => void;
  label: string;
  note?: string;
  /** Show the label in this font (a theme's name in the theme's own font). */
  labelFont?: string;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        'group flex flex-col gap-2 rounded-lg border p-2 text-left transition-colors hover:border-foreground/30',
        selected && 'border-primary ring-2 ring-primary/25 hover:border-primary',
      )}
    >
      {children}
      <span className="flex items-start gap-2 px-1 pb-0.5">
        {icon && <span className="mt-0.5 text-muted-foreground">{icon}</span>}
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium" style={labelFont ? { fontFamily: labelFont } : undefined}>{label}</span>
          {note && <span className="block text-xs text-muted-foreground">{note}</span>}
        </span>
        {selected && <Check className="mt-0.5 size-4 shrink-0 text-primary" />}
      </span>
    </button>
  );
}

function AccentSwatch({ id, name, theme, mode, selected }: { id: Accent; name: string; theme: string; mode: 'light' | 'dark'; selected: boolean }) {
  return (
    <button
      type="button"
      onClick={() => setAppearance({ accent: id })}
      aria-pressed={selected}
      title={name}
      className={cn(
        'flex items-center gap-2 rounded-full border py-1 pl-1 pr-3 text-sm transition-colors hover:border-foreground/30',
        selected && 'border-primary ring-2 ring-primary/25 hover:border-primary',
      )}
    >
      {/* drawn inside its own theme scope so "Theme's own" shows the theme's accent, not the chosen one */}
      <span data-theme={theme} data-mode={mode} data-accent={id === 'theme' ? undefined : id} className="flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground">
        {selected && <Check className="size-3.5" />}
      </span>
      {name}
    </button>
  );
}

/** A tiny sketch of the app, drawn in the given theme, mode, accent and corner size. */
function Preview({ theme, mode, accent = 'theme', radius, className }: { theme: string; mode: 'light' | 'dark'; accent?: Accent; radius: number; className?: string }) {
  return (
    <div
      style={{ '--radius': `${radius}px` } as CSSProperties}
      data-theme={theme}
      data-mode={mode}
      data-accent={accent === 'theme' ? undefined : accent}
      aria-hidden
      className={cn('flex h-24 overflow-hidden rounded-md border bg-background text-foreground', className)}
    >
      <div className="flex w-9 shrink-0 flex-col gap-1.5 border-r bg-sidebar p-1.5">
        <div className="size-3 rounded-sm bg-primary" />
        <div className="mt-1 h-1.5 rounded-full bg-primary/70" />
        <div className="h-1.5 rounded-full bg-muted-foreground/30" />
        <div className="h-1.5 rounded-full bg-muted-foreground/30" />
        <div className="h-1.5 rounded-full bg-muted-foreground/30" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-2">
        <div className="flex items-center gap-1">
          <div className="h-2 w-12 rounded-full bg-foreground/80" />
          <div className="ml-auto h-3 w-7 rounded-sm bg-primary" />
        </div>
        <div className="flex flex-1 flex-col gap-1 rounded-sm border bg-card p-1.5 shadow-xs">
          <div className="flex items-center gap-1">
            <div className="h-1.5 w-8 rounded-full bg-muted-foreground/40" />
            <div className="ml-auto h-1.5 w-3 rounded-full" style={{ background: 'var(--success)' }} />
          </div>
          <div className="flex items-center gap-1">
            <div className="h-1.5 w-10 rounded-full bg-muted-foreground/40" />
            <div className="ml-auto h-1.5 w-3 rounded-full" style={{ background: 'var(--warning)' }} />
          </div>
          <div className="mt-auto h-1.5 overflow-hidden rounded-full bg-muted">
            <div className="h-full w-3/5 rounded-full" style={{ background: 'var(--info)' }} />
          </div>
        </div>
      </div>
    </div>
  );
}
