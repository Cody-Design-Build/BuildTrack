// Settings → Appearance: complete Themes (starter + saved + company), plus independent
// controls for Mode, Colour scheme, Custom colours, Typography, Corners, Surfaces and Spacing.
// The look state itself lives in src/appearance.ts.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronRight, Monitor, Moon, RotateCcw, Sun, type LucideIcon } from 'lucide-react';
import { useStore } from '../store';
import {
  ACCENTS, COLOR_FIELDS, CORNER_PRESETS, DEFAULT_LOOK, DENSITY_OPTIONS, SURFACE_OPTIONS, TEXT_SIZE_OPTIONS,
  applyLook, currentMode, deletePreset, lookTheme, renamePreset, resetColors, resolveMode, savePreset, setAppearance,
  setColor, updatePreset, useLookState, useThemes, type Accent, type Density, type Look, type Mode, type SurfaceStyle,
} from '../appearance';
import { useIsAdmin } from '../lib/useIsAdmin';
import { FONTS, fontInfo, fontStack, modeFor } from '../theming/engine';
import { omarchyTheme } from '../theming/omarchy';
import { findTheme, importTheme, isTheme, removeImportedTheme, type ThemeEntry } from '../theming/registry';
import { STARTER_THEMES, sameLook } from '../theming/starters';
import type { ThemeDefinition } from '../theming/types';
import { cn } from '@/lib/utils';
import { Switch } from '@/components/ui/switch';
import { SettingsCard } from './SettingsCard';

export function AppearanceSettings() {
  const { look, presets } = useLookState();
  const theme = lookTheme(look);
  return (
    <>
      <ActiveSummaryCard look={look} presets={presets} />
      <StarterThemesCard look={look} />
      <PresetsCard presets={presets} look={look} />
      <CompanyThemeCard look={look} />
      <ModeCard look={look} theme={theme} />
      <ColorSchemeCard look={look} theme={theme} />
      <AccentCard look={look} theme={theme} />
      <ColorsCard look={look} mode={currentMode()} />
      <TypographyCard look={look} />
      <CornersCard look={look} />
      <SurfacesCard look={look} />
      <SpacingCard look={look} />
    </>
  );
}

type CardProps = { look: Look; theme: ThemeDefinition | undefined };

function describeLook(look: Look): string {
  const scheme = findTheme(look.theme)?.name ?? look.theme;
  const font = fontInfo(look.font).name;
  const surface = SURFACE_OPTIONS.find((s) => s.id === (look.surface ?? 'standard'))?.label ?? 'Standard';
  const density = DENSITY_OPTIONS.find((d) => d.id === (look.density ?? 'default'))?.label ?? 'Default';
  return `${scheme} · ${font} · ${look.radius}px · ${surface} · ${density}`;
}

function ActiveSummaryCard({ look, presets }: { look: Look; presets: { id: string; name: string; look: Look }[] }) {
  const matchedStarter = STARTER_THEMES.find((s) => sameLook(s.look, look));
  const matchedPreset = presets.find((p) => sameLook(p.look, look));
  const activeName = matchedPreset?.name ?? matchedStarter?.name ?? 'Custom theme';
  const isDefault = sameLook(look, DEFAULT_LOOK);
  return (
    <SettingsCard
      title="Current theme"
      action={
        !isDefault ? (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => applyLook(DEFAULT_LOOK)}
            title="Reset every appearance setting back to BuildTrack’s default"
          >
            <RotateCcw className="size-3.5" /> Reset to default
          </button>
        ) : undefined
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-foreground">
            {activeName}
            {look.colors && <span className="ml-2 text-xs font-normal text-muted-foreground">(with custom colours)</span>}
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">{describeLook(look)}</div>
        </div>
      </div>
    </SettingsCard>
  );
}

function StarterThemesCard({ look }: { look: Look }) {
  const pickStarter = (next: Look) => {
    if (look.colors && !confirm('Switching to a starter theme clears the individual colours you customized. Save your current look first if you want to keep them. Switch?')) return;
    applyLook(next);
  };
  return (
    <SettingsCard
      title="Starter themes"
      note="A theme bundles everything together — colour scheme, font, corners, surfaces and spacing. Pick one to transform the whole app, then fine-tune any piece below."
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {STARTER_THEMES.map((s) => {
          const scheme = findTheme(s.look.theme);
          const previewMode = scheme ? modeFor(scheme, s.look.mode === 'dark' ? 'dark' : 'light') : 'light';
          const selected = sameLook(look, s.look);
          const spec = `${fontInfo(s.look.font).name} · ${s.look.radius}px · ${SURFACE_OPTIONS.find((x) => x.id === s.look.surface)?.label ?? 'Standard'}`;
          return (
            <Choice
              key={s.id}
              selected={selected}
              onSelect={() => pickStarter(s.look)}
              label={s.name}
              labelFont={fontStack(s.look.font)}
              note={`${s.note} (${spec})`}
            >
              <ThemePreview
                theme={s.look.theme}
                mode={previewMode}
                accent={s.look.accent}
                radius={s.look.radius}
                font={s.look.font}
                surface={s.look.surface ?? 'standard'}
                density={s.look.density ?? 'default'}
              />
            </Choice>
          );
        })}
      </div>
    </SettingsCard>
  );
}

const MODES: { id: Mode; label: string; icon: LucideIcon }[] = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'system', label: 'System', icon: Monitor },
];

function ModeCard({ look, theme }: CardProps) {
  const shown = {
    theme: theme?.id ?? look.theme,
    accent: look.accent,
    radius: look.radius,
    font: look.font,
    surface: look.surface ?? 'standard',
    density: look.density ?? 'default',
  };
  const modeOf = (m: 'light' | 'dark') => (theme ? modeFor(theme, m) : m);
  return (
    <SettingsCard title="Mode" note="System follows your computer's light or dark setting. Colour schemes made for one mode only keep that mode.">
      <div className="grid grid-cols-3 gap-3">
        {MODES.map(({ id, label, icon: Icon }) => (
          <Choice key={id} selected={look.mode === id} onSelect={() => setAppearance({ mode: id })} label={label} icon={<Icon className="size-4" />}>
            {id === 'system' ? (
              <div className="flex">
                <ThemePreview {...shown} mode={modeOf('light')} className="w-1/2 rounded-r-none border-r-0" compact />
                <ThemePreview {...shown} mode={modeOf('dark')} className="w-1/2 rounded-l-none border-l-0" compact />
              </div>
            ) : (
              <ThemePreview {...shown} mode={modeOf(id)} compact />
            )}
          </Choice>
        ))}
      </div>
    </SettingsCard>
  );
}

function ColorSchemeCard({ look, theme: effective }: CardProps) {
  const themes = useThemes();
  const current = themes.find((e) => e.theme.id === look.theme)?.theme;
  const wanted = resolveMode(look.mode);
  const file = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState('');

  // Group by colour-scheme pack, then schemes imported into this browser.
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
      let applyStyle = false;
      if (text.trim().startsWith('{')) {
        const parsed = JSON.parse(text);
        if (!isTheme(parsed)) throw new Error('That file isn’t a BuildTrack theme.');
        const id = parsed.id === 'look' ? `imported-${slug(parsed.name)}` : parsed.id.startsWith('imported-') ? parsed.id : `imported-${parsed.id}`;
        def = { ...parsed, id };
        applyStyle = true;
      } else {
        const fromName = f.name.replace(/\.toml$/i, '');
        const name = (prompt('Name this colour scheme', fromName === 'colors' ? '' : fromName) ?? '').trim();
        if (!name) return;
        def = omarchyTheme(text, `imported-${slug(name)}`, name);
      }
      importTheme(def);
      setAppearance({
        theme: def.id,
        colors: undefined,
        ...(applyStyle && def.font ? { font: def.font } : {}),
        ...(applyStyle && typeof def.radius === 'number' ? { radius: def.radius } : {}),
        ...(applyStyle && def.surface ? { surface: def.surface } : {}),
        ...(applyStyle && def.density ? { density: def.density } : {}),
        ...(applyStyle && def.textSize ? { textSize: def.textSize } : {}),
        ...(applyStyle && def.numbers ? { numbers: def.numbers } : {}),
      });
      setNote(`Imported “${def.name}”.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'Couldn’t read that file.');
    }
  };

  const download = () => {
    if (!effective) return;
    const out: ThemeDefinition = {
      ...effective,
      id: effective.id === 'look' ? `${current?.id ?? 'my'}-custom` : effective.id,
      name: effective.id === 'look' ? `${current?.name ?? 'My'} (custom)` : effective.name,
      font: look.font,
      radius: look.radius,
      surface: look.surface,
      density: look.density,
      textSize: look.textSize,
      ...(look.numbers ? { numbers: look.numbers } : {}),
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }));
    a.download = `${out.id}.buildtrack-theme.json`;
    a.click();
  };

  const pick = (id: string) => {
    if (look.colors && !confirm('Switching colour scheme clears the individual colours you changed. Save them as a theme first if you want to keep them. Switch?')) return;
    setAppearance({ theme: id, colors: undefined });
  };

  return (
    <SettingsCard
      title="Colour scheme"
      note="Changes colours only — keeps your current font, corners, surfaces and spacing. Budgets and invoices you send to customers always stay black on white."
    >
      <div className="space-y-5">
        {groups.map((g) => (
          <div key={g.key}>
            <div className="mb-2 flex flex-wrap items-baseline gap-x-2">
              <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{g.label}</span>
              {g.note && <span className="text-xs text-muted-foreground">{g.note}</span>}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {g.entries.map(({ theme: t }) => (
                <Choice key={t.id} selected={look.theme === t.id} onSelect={() => pick(t.id)} label={t.name} note={schemeNote(t)}>
                  <ThemePreview
                    theme={t.id}
                    accent={look.accent}
                    mode={modeFor(t, wanted)}
                    radius={look.radius}
                    font={look.font}
                    surface={look.surface ?? 'standard'}
                    density={look.density ?? 'default'}
                    compact
                  />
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
          <button
            type="button"
            className="btn danger"
            onClick={() => confirm(`Remove “${current.name}” from this browser?`) && (removeImportedTheme(current.id), setAppearance({ theme: 'buildtrack', colors: undefined }))}
          >
            Remove “{current.name}”
          </button>
        )}
      </div>
      <p className="form-note small mt-2 text-muted-foreground">
        Import a downloaded BuildTrack theme JSON (includes style settings) or an Omarchy <code>colors.toml</code> (colour scheme only). Imported files stay in this browser.
      </p>
      {note && <p className="form-note small mt-1">{note}</p>}
    </SettingsCard>
  );
}

function AccentCard({ look, theme }: CardProps) {
  return (
    <SettingsCard title="Accent colour" note="Buttons, links and highlights, picked from the colour scheme's own palette. To use any colour, expand Customize colours below.">
      <div className="flex flex-wrap gap-2">
        {ACCENTS.map((a) => (
          <AccentSwatch key={a.id} id={a.id} name={a.name} theme={theme?.id ?? look.theme} mode={currentMode()} selected={look.accent === a.id} />
        ))}
      </div>
    </SettingsCard>
  );
}

function TypographyCard({ look }: { look: Look }) {
  const textSize = look.textSize ?? 'default';
  return (
    <SettingsCard title="Typography" note="The app's typeface, text scale and number style. Customer documents keep their own template font.">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {FONTS.map((f) => (
          <Choice
            key={f.id}
            selected={look.font === f.id}
            onSelect={() => setAppearance({ font: f.id })}
            label={f.name}
            note={f.note}
          >
            <div className="flex h-16 flex-col justify-center rounded-md border bg-card px-3" style={{ fontFamily: f.stack }}>
              <span className="text-lg font-semibold leading-tight">Good morning</span>
              <span className="text-xs tabular-nums text-muted-foreground">$1,672,957 · 12/04</span>
            </div>
          </Choice>
        ))}
      </div>
      <div className="mt-5 border-t pt-4">
        <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Text size</div>
        <div className="grid grid-cols-3 gap-3">
          {TEXT_SIZE_OPTIONS.map((t) => {
            const samplePx = t.id === 'compact' ? 12.5 : t.id === 'comfortable' ? 15.5 : 14;
            return (
              <Choice key={t.id} selected={textSize === t.id} onSelect={() => setAppearance({ textSize: t.id })} label={t.label} note={t.note}>
                <div className="flex h-12 items-center rounded-md border bg-card px-3" style={{ fontSize: samplePx }}>
                  <span className="truncate font-medium">Kitchen Remodel · $48,200</span>
                </div>
              </Choice>
            );
          })}
        </div>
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

function CornersCard({ look }: { look: Look }) {
  const radius = look.radius;
  return (
    <SettingsCard title="Corners" note="How rounded cards, buttons and fields are. At 0px, corners are completely square everywhere. Badges and avatars stay round.">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {CORNER_PRESETS.map((c) => (
          <Choice key={c.id} selected={radius === c.px} onSelect={() => setAppearance({ radius: c.px })} label={c.label} note={c.note}>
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

function SurfacesCard({ look }: { look: Look }) {
  const surface = look.surface ?? 'standard';
  return (
    <SettingsCard title="Surfaces" note="How cards and panels sit on the page: crisp flat borders, balanced standard depth, or softer elevated lift.">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {SURFACE_OPTIONS.map((s) => (
          <Choice key={s.id} selected={surface === s.id} onSelect={() => setAppearance({ surface: s.id })} label={s.label} note={s.note}>
            <SurfaceSample surface={s.id} radius={look.radius} />
          </Choice>
        ))}
      </div>
    </SettingsCard>
  );
}

function SpacingCard({ look }: { look: Look }) {
  const density = look.density ?? 'default';
  return (
    <SettingsCard title="Spacing" note="Controls padding inside cards, height of buttons and fields, and density of rows and tables.">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {DENSITY_OPTIONS.map((d) => (
          <Choice key={d.id} selected={density === d.id} onSelect={() => setAppearance({ density: d.id })} label={d.label} note={d.note}>
            <DensitySample density={d.id} radius={look.radius} />
          </Choice>
        ))}
      </div>
    </SettingsCard>
  );
}

/** Customize colours: collapsible fine-grained colour overrides for the current mode. */
function ColorsCard({ look, mode }: { look: Look; mode: 'light' | 'dark' }) {
  const over = look.colors?.[mode] ?? {};
  const changed = Object.keys(look.colors?.light ?? {}).length + Object.keys(look.colors?.dark ?? {}).length;
  const [open, setOpen] = useState(changed > 0);
  const shown = useShownColors(look, mode, open);
  const groups = [...new Set(COLOR_FIELDS.map((f) => f.group))];
  return (
    <SettingsCard
      title="Customize individual colours"
      action={
        <button type="button" className="btn btn-sm" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          {open ? 'Hide pickers' : `Edit ${mode} colours`}
          {changed > 0 && <span className="ml-1 text-xs text-muted-foreground">({changed})</span>}
        </button>
      }
      note={`Override any colour of the ${mode} version of your colour scheme. Anything you leave alone follows the scheme. ${changed ? `${changed} changed.` : ''}`}
    >
      {open && (
        <>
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
                Reset all colours to the scheme
              </button>
            </div>
          )}
        </>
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
      <button type="button" onClick={onReset} disabled={!changed} className="h-8 w-12 text-xs text-muted-foreground hover:text-foreground disabled:invisible" title="Back to the scheme's colour">
        Reset
      </button>
    </div>
  );
}

/** The colours as the browser actually shows them (derived ones included), as #rrggbb. */
function useShownColors(look: Look, mode: 'light' | 'dark', active: boolean) {
  const [shown, setShown] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!active) return;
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
  }, [look, mode, active]);
  return shown;
}

function PresetsCard({ presets, look }: { presets: { id: string; name: string; look: Look }[]; look: Look }) {
  const [name, setName] = useState('');
  return (
    <SettingsCard title="Your saved themes" note="Save your complete setup (colour scheme, font, corners, surfaces and spacing) under a name to switch back any time. Syncs across your devices when signed in.">
      {presets.length > 0 && (
        <div className="mb-4 divide-y rounded-md border">
          {presets.map((p) => {
            const active = sameLook(p.look, look);
            const scheme = findTheme(p.look.theme);
            const pMode = scheme ? modeFor(scheme, p.look.mode === 'dark' ? 'dark' : 'light') : 'light';
            return (
              <div key={p.id} className="flex flex-wrap items-center gap-2.5 px-3 py-2">
                <span
                  data-theme={p.look.theme}
                  data-mode={pMode}
                  data-accent={p.look.accent === 'theme' ? undefined : p.look.accent}
                  className="flex size-7 shrink-0 items-center justify-center border bg-background"
                  style={{ borderRadius: Math.min(p.look.radius, 10) }}
                  aria-hidden
                >
                  <span className="size-3 bg-primary" style={{ borderRadius: Math.min(Math.round(p.look.radius * 0.5), 6) }} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {p.name}
                    {active && <span className="ml-2 text-xs font-normal text-muted-foreground">in use</span>}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">{describeLook(p.look)}</span>
                </span>
                <button type="button" className="btn btn-sm" onClick={() => applyLook(p.look)} disabled={active}>Use</button>
                <button type="button" className="btn btn-sm" onClick={() => updatePreset(p.id)} disabled={active} title="Save your current settings into this theme">Update</button>
                <button type="button" className="btn btn-sm" onClick={() => { const n = prompt('Rename theme', p.name); if (n) renamePreset(p.id, n); }}>Rename</button>
                <button type="button" className="btn btn-sm danger" onClick={() => confirm(`Delete the saved theme “${p.name}”?`) && deletePreset(p.id)}>Delete</button>
              </div>
            );
          })}
        </div>
      )}
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          savePreset(name || `My theme ${presets.length + 1}`);
          setName('');
        }}
      >
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. Cozy studio or Night shift" className="h-9 min-w-0 flex-1 rounded-md border bg-background px-3 text-sm" />
        <button type="submit" className="btn primary">Save current theme</button>
      </form>
    </SettingsCard>
  );
}

function CompanyThemeCard({ look }: { look: Look }) {
  const { db, update } = useStore();
  const company = db.companyLook;
  const canSet = useIsAdmin();
  const same = !!company && sameLook(company, look);
  return (
    <SettingsCard title="Company theme" note="The complete theme everyone starts with until they change their own, and can return to any time.">
      <p className="text-sm">
        {company ? (
          <>
            Set to <b>{describeLook(company)}</b>
            {company.colors ? ' with custom colours' : ''}.{same && <span className="ml-2 text-muted-foreground">You’re using it.</span>}
          </>
        ) : (
          <span className="text-muted-foreground">Not set: people start on BuildTrack’s default theme.</span>
        )}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {company && !same && (
          <button type="button" className="btn" onClick={() => applyLook(company)}>
            Use the company theme
          </button>
        )}
        {canSet && !same && (
          <button type="button" className="btn primary" onClick={() => confirm('Make your current theme the company default? People who haven’t chosen their own will switch to it.') && update((d) => ({ ...d, companyLook: look }))}>
            Make my theme the company default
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

/** The colour scheme's note, and whether it has only one mode. */
function schemeNote(t: ThemeDefinition) {
  const only = t.light && t.dark ? '' : t.dark ? 'Dark only' : 'Light only';
  return [t.note, only].filter(Boolean).join(' · ') || undefined;
}

/** A card with a field and a button, drawn at the given corner size using proportional math. */
function CornerSample({ px: r }: { px: number }) {
  return (
    <div aria-hidden className="flex h-16 flex-col justify-center gap-1.5 border bg-card p-2.5" style={{ borderRadius: r }}>
      <div className="h-4 w-3/4 border bg-background" style={{ borderRadius: r * 0.75 }} />
      <div className="h-4 w-12 bg-primary" style={{ borderRadius: r * 0.75 }} />
    </div>
  );
}

function SurfaceSample({ surface, radius }: { surface: SurfaceStyle; radius: number }) {
  return (
    <div
      aria-hidden
      data-surface={surface}
      className="flex h-20 items-center justify-center rounded-md border bg-background p-3"
    >
      <div
        className="flex h-full w-full flex-col justify-center gap-1.5 border bg-card px-3"
        style={{
          borderRadius: Math.round(radius * 1.1),
          borderColor: 'var(--surface-border)',
          boxShadow: 'var(--card-shadow)',
        }}
      >
        <div className="h-2 w-14 rounded-full bg-foreground/75" />
        <div className="h-1.5 w-20 rounded-full bg-muted-foreground/35" />
      </div>
    </div>
  );
}

function DensitySample({ density, radius }: { density: Density; radius: number }) {
  const gap = density === 'compact' ? 3 : density === 'spacious' ? 9 : 6;
  const pad = density === 'compact' ? 6 : density === 'spacious' ? 12 : 9;
  const rowH = density === 'compact' ? 6 : density === 'spacious' ? 11 : 8;
  return (
    <div
      aria-hidden
      className="flex h-20 flex-col justify-center border bg-card"
      style={{ borderRadius: radius, padding: pad, gap }}
    >
      {[0.75, 0.9, 0.6].map((w, i) => (
        <div key={i} className="flex items-center gap-2">
          <div className="rounded-sm bg-muted" style={{ height: rowH, width: `${w * 100}%`, borderRadius: radius * 0.4 }} />
          <div className="ml-auto shrink-0 bg-primary/70" style={{ height: rowH, width: 18, borderRadius: radius * 0.4 }} />
        </div>
      ))}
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
      <span data-theme={theme} data-mode={mode} data-accent={id === 'theme' ? undefined : id} className="flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground">
        {selected && <Check className="size-3.5" />}
      </span>
      {name}
    </button>
  );
}

/** A mini sketch of the app rendered in a specific colour scheme, mode, accent, corner radius, font and surface style. */
function ThemePreview({
  theme,
  mode,
  accent = 'theme',
  radius,
  font,
  surface = 'standard',
  density = 'default',
  compact,
  className,
}: {
  theme: string;
  mode: 'light' | 'dark';
  accent?: Accent;
  radius: number;
  font?: Look['font'];
  surface?: SurfaceStyle;
  density?: Density;
  compact?: boolean;
  className?: string;
}) {
  const pad = density === 'compact' ? 'p-1.5 gap-1' : density === 'spacious' ? 'p-2.5 gap-2' : 'p-2 gap-1.5';
  const cardRadius = Math.round(radius * 0.9);
  const innerRadius = Math.round(radius * 0.55);
  return (
    <div
      style={{ '--radius': `${radius}px`, fontFamily: font ? fontStack(font) : undefined, borderRadius: cardRadius } as CSSProperties}
      data-theme={theme}
      data-mode={mode}
      data-surface={surface}
      data-accent={accent === 'theme' ? undefined : accent}
      aria-hidden
      className={cn('flex h-24 overflow-hidden border bg-background text-foreground', className)}
    >
      <div className="flex w-9 shrink-0 flex-col gap-1.5 border-r bg-sidebar p-1.5">
        <div className="size-3 bg-primary" style={{ borderRadius: innerRadius }} />
        <div className="mt-1 h-1.5 rounded-full bg-primary/70" />
        <div className="h-1.5 rounded-full bg-muted-foreground/30" />
        <div className="h-1.5 rounded-full bg-muted-foreground/30" />
        <div className="h-1.5 rounded-full bg-muted-foreground/30" />
      </div>
      <div className={cn('flex min-w-0 flex-1 flex-col', pad)}>
        <div className="flex items-center gap-1">
          {compact ? (
            <div className="h-2 w-12 rounded-full bg-foreground/80" />
          ) : (
            <span className="truncate text-[10px] font-semibold leading-none text-foreground">Jobs · $48k</span>
          )}
          <div className="ml-auto h-3 w-7 bg-primary" style={{ borderRadius: innerRadius }} />
        </div>
        <div
          className="flex flex-1 flex-col gap-1 border bg-card p-1.5"
          style={{ borderRadius: cardRadius, borderColor: 'var(--surface-border)', boxShadow: 'var(--card-shadow)' }}
        >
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
