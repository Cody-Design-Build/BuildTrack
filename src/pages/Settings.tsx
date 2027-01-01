import { SettingsContext } from '../components/SettingsContext';
import { MemorySettings } from './MemorySettings';
import { SkillSettings } from './SkillSettings';
import { defaultStarts, nextNumber, series } from '../core/money-in/numbering';
import { Connections } from './Connections';
import { BrandSettings } from './BrandSettings';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Brain, BookOpen, Bot, Table2, ShieldCheck, Plug, Building2, Database, Hash, Blocks, Palette, PanelLeft, User, Users, X } from 'lucide-react';
import { CollectionsSettings } from './CollectionsSettings';
import { PermissionsSettings } from './PermissionsSettings';
import { TeamSettings } from './TeamSettings';
import { AgentSettings } from './AgentSettings';
import { AppearanceSettings } from './AppearanceSettings';
import { ModuleSettings } from './ModuleSettings';
import { NavigationSettings } from './NavigationSettings';
import { CostCodesSettings } from './CostCodesSettings';
import { DataSettings } from './DataSettings';
import { SettingsCard } from './SettingsCard';
import { PageHeader } from '../components/Layout';
import { Field } from '../components/Forms';
import { useStore } from '../store';
import { meOf } from '../model';
import { useIsAdmin } from '../lib/useIsAdmin';
import { cn } from '@/lib/utils';
import { cloud, useCloudStatus } from '../cloud';
import { signOut } from '../components/CloudGate';
import { useSlot } from '../plugins/registry';
import type { SettingsPage } from '../plugins/sdk';

/** Settings' own pages; plugins add theirs (`settingsPages`) and the menu lists all of them by `order`. */
const PAGES: SettingsPage[] = [
  { id: 'general', label: 'General', icon: Building2, order: 10, component: General },
  { id: 'profile', label: 'Profile', icon: User, order: 15, component: Profile },
  { id: 'members', label: 'Team & Members', icon: Users, order: 20, component: TeamSettings },
  { id: 'permissions', label: 'Permissions', icon: ShieldCheck, order: 21, component: PermissionsSettings },
  { id: 'plugins', label: 'Modules & features', icon: Blocks, order: 22, component: ModuleSettings },
  { id: 'collections', label: 'Collections', icon: Table2, order: 23, component: CollectionsSettings },
  { id: 'connections', label: 'Connections', icon: Plug, order: 25, component: Connections },
  { id: 'skills', label: 'Skills', icon: BookOpen, order: 26, component: SkillSettings },
  { id: 'memory', label: 'Personal memory', icon: Brain, order: 27, component: MemorySettings },
  { id: 'appearance', label: 'Appearance', icon: Palette, order: 30, component: AppearanceSettings },
  { id: 'navigation', label: 'Navigation', icon: PanelLeft, order: 32, component: NavigationSettings },
  { id: 'cost-codes', label: 'Cost codes', icon: Hash, order: 40, component: CostCodesSettings },
  { id: 'agents', label: 'Agents', icon: Bot, order: 50, component: AgentSettings },
  { id: 'data', label: 'Data', icon: Database, order: 60, component: DataSettings },
];

export default function SettingsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const extra = useSlot('settingsPages');
  const owner = useIsAdmin(true);
  const pages = useMemo(() => [...PAGES, ...extra].filter(page => page.id !== 'collections' || cloud).filter(page => page.id !== 'permissions' || owner).filter(page => page.id !== 'connections' || import.meta.env.VITE_CONNECTIONS === '1').sort((a, b) => a.order - b.order), [extra, owner]);
  const sectionId = params.get('section');
  const page = pages.find((s) => s.id === sectionId) ?? PAGES[0];
  const Page = page.component;
  return (
    <div className="page scroll">
      {/* Match the section rail, gap, card and padding below. */}
      <div className="flex max-w-[63.5rem] items-center justify-between pr-4">
        <PageHeader title="Settings" />
        <Button variant="outline" size="icon-lg" aria-label="Close Settings" title="Close Settings"
          onClick={() => window.history.state?.idx > 0 ? navigate(-1) : navigate('/', { replace: true })}>
          <X className="size-5" />
        </Button>
      </div>
      <div className="flex flex-col gap-6 p-4 md:flex-row md:items-start">
        <nav className="flex shrink-0 gap-1 overflow-x-auto md:sticky md:top-4 md:w-48 md:flex-col" aria-label="Settings sections">
          {pages.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setParams(id === 'general' ? {} : { section: id }, { replace: true })}
              aria-current={page.id === id ? 'page' : undefined}
              className={cn(
                'flex items-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-left text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
                page.id === id && 'bg-muted text-foreground',
              )}
            >
              <Icon className="size-4" />
              {label}
            </button>
          ))}
        </nav>
        <div className="flex min-w-0 max-w-3xl flex-1 flex-col gap-[var(--section-gap,16px)]">
          <SettingsContext key={page.id} section={page.id} label={page.label}><Page /></SettingsContext>
        </div>
      </div>
    </div>
  );
}

function General() {
  const { db, update } = useStore();
  const isAdmin = useIsAdmin();
  const [starts, setStarts] = useState(db.numberStarts ?? defaultStarts);
  const [name, setName] = useState(db.companyName);
  const [license, setLicense] = useState(db.companyLicense ?? '');
  return (
    <>
      <BrandSettings />
      <SettingsCard title="Company">
        <Field label="Company name">
          <input value={name} onChange={(e) => setName(e.target.value)} disabled={!isAdmin} />
        </Field>
        <Field label="Contractor licence number">
          <input
            value={license}
            onChange={(e) => setLicense(e.target.value)}
            placeholder="Shown on proposals, invoices and bid requests"
            disabled={!isAdmin}
          />
        </Field>
        {!isAdmin && (
          <p className="form-note mt-2 text-muted-foreground">
            Only company admins can change company settings.
          </p>
        )}
        <div className="row-end">
          <button
            type="button"
            className="btn primary"
            disabled={!isAdmin}
            onClick={() =>
              update((d) => ({
                ...d,
                companyName: name.trim() || d.companyName,
                companyLicense: license.trim() || undefined,
              }))
            }
          >
            Save
          </button>
        </div>
      </SettingsCard>
      <SettingsCard title="Document numbering">
        <form className="grid gap-3" onSubmit={e => {
          e.preventDefault();
          if (isAdmin) update(d => ({ ...d, numberStarts: starts }));
        }}>
          <p className="text-sm text-muted-foreground">Starting numbers apply across all jobs. Each series continues above its highest existing number. Existing documents keep their numbers.</p>
          {series.map(prefix => (
            <Field key={prefix} label={{ P: 'Proposals', CO: 'Change orders', INV: 'Invoices' }[prefix]}>
              <div className="flex items-center gap-3">
                <input type="number" required min={1} max={999999999} disabled={!isAdmin}
                  value={starts[prefix] || ''} onChange={e => setStarts({ ...starts, [prefix]: Number(e.target.value) })} />
                <span className="shrink-0 text-sm text-muted-foreground">Next {starts[prefix] > 0 ? nextNumber({ ...db, numberStarts: starts }, prefix) : '—'}</span>
              </div>
            </Field>
          ))}
          <div className="row-end"><button type="submit" className="btn primary" disabled={!isAdmin}>Save numbering</button></div>
        </form>
      </SettingsCard>
    </>
  );
}

function Profile() {
  const { db } = useStore();
  const [email, setEmail] = useState('');
  const { status } = useCloudStatus();
  useEffect(() => {
    cloud?.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? ''));
  }, []);
  const label = { local: 'This browser only', connecting: 'Connecting…', online: 'Connected', saving: 'Saving…', offline: 'Offline — changes will save when you reconnect', error: 'Couldn’t save — retrying', outdated: 'Couldn’t save — the database needs an update' }[status];
  return (
    <SettingsCard title="Your account">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="break-words text-sm font-medium">{meOf(db)?.name ?? 'You'} · {db.companyName}</div>
          {cloud && <div className="break-words text-sm">{email || '…'}</div>}
          <div className="text-xs text-muted-foreground">{cloud && 'Shared team data · '}{label}</div>
        </div>
        {cloud && <button type="button" className="btn" onClick={signOut}>Sign out</button>}
      </div>
    </SettingsCard>
  );
}
