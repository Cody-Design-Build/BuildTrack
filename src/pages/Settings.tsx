import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Bot, Building2, Database, Monitor, Palette, Pencil, Plus, Puzzle, Users } from 'lucide-react';
import { TeamSettings } from './TeamSettings';
import { PluginSettings } from './PluginSettings';
import { AgentSettings } from './AgentSettings';
import { AppearanceSettings } from './AppearanceSettings';
import { DataSettings } from './DataSettings';
import { DesktopSettings } from './DesktopSettings';
import { SettingsCard } from './SettingsCard';
import { Avatar, PageHeader } from '../components/Layout';
import { Field } from '../components/Forms';
import { ContactCreatorModal } from '../components/ContactCreatorModal';
import { useStore } from '../store';
import type { TeamMember } from '../data';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { cloud, useCloudStatus } from '../cloud';
import { signOut } from '../components/CloudGate';
import { useSlot } from '../plugins/registry';
import type { SettingsPage } from '../plugins/sdk';

/** Settings' own pages; plugins add theirs (`settingsPages`) and the menu lists all of them by `order`. */
const PAGES: SettingsPage[] = [
  { id: 'general', label: 'General', icon: Building2, order: 10, component: General },
  // who can sign in: only when connected to Supabase (shared data)
  ...(cloud ? [{ id: 'members', label: 'Members', icon: Users, order: 20, component: TeamSettings }] : []),
  { id: 'appearance', label: 'Appearance', icon: Palette, order: 30, component: AppearanceSettings },
  { id: 'plugins', label: 'Plugins', icon: Puzzle, order: 40, component: PluginSettings },
  { id: 'agents', label: 'Agents', icon: Bot, order: 50, component: AgentSettings },
  { id: 'companion', label: 'Local Companion', icon: Monitor, order: 55, component: DesktopSettings },
  { id: 'data', label: 'Data', icon: Database, order: 60, component: DataSettings },
];

export default function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const extra = useSlot('settingsPages');
  const pages = useMemo(() => [...PAGES, ...extra].sort((a, b) => a.order - b.order), [extra]);
  const rawSection = params.get('section');
  const sectionId = rawSection === 'desktop' ? 'companion' : rawSection;
  const page = pages.find((s) => s.id === sectionId) ?? PAGES[0];
  const Page = page.component;
  return (
    <div className="page scroll">
      <PageHeader title="Settings" />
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
        <div className="min-w-0 max-w-3xl flex-1 space-y-4">
          <Page key={page.id} />
        </div>
      </div>
    </div>
  );
}

function General() {
  const { db, update } = useStore();
  const [name, setName] = useState(db.companyName);
  const [license, setLicense] = useState(db.companyLicense ?? '');
  const [addingTeam, setAddingTeam] = useState(false);
  const [editingMember, setEditingMember] = useState<TeamMember | null>(null);
  return (
    <>
      {cloud && <AccountCard />}
      <SettingsCard title="Company">
        <Field label="Company name">
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Contractor licence number">
          <input value={license} onChange={(e) => setLicense(e.target.value)} placeholder="Shown on proposals, invoices and bid requests" />
        </Field>
        <div className="row-end">
          <button
            type="button"
            className="btn primary"
            onClick={() => update((d) => ({ ...d, companyName: name.trim() || d.companyName, companyLicense: license.trim() || undefined }))}
          >
            Save
          </button>
        </div>
      </SettingsCard>
      <SettingsCard
        title="Team"
        action={
          <Button type="button" size="sm" variant="outline" onClick={() => setAddingTeam(true)}>
            <Plus className="size-3.5" /> Add teammate
          </Button>
        }
      >
        {db.team.map((m) => (
          <div key={m.id} className="list-row items-center gap-3">
            <Avatar text={m.initials} color={m.color} size={28} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium text-foreground">{m.name}</div>
              {(m.title || m.email) && (
                <div className="truncate text-xs text-muted-foreground">
                  {[m.title, m.email].filter(Boolean).join(' · ')}
                </div>
              )}
            </div>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditingMember(m)}>
              <Pencil className="size-3.5" /> Edit
            </Button>
          </div>
        ))}
      </SettingsCard>
      {addingTeam && (
        <ContactCreatorModal defaultKind="team" onClose={() => setAddingTeam(false)} />
      )}
      {editingMember && (
        <ContactCreatorModal
          editingTeamMember={editingMember}
          onClose={() => setEditingMember(null)}
        />
      )}
    </>
  );
}

function AccountCard() {
  const [email, setEmail] = useState('');
  const { status } = useCloudStatus();
  useEffect(() => {
    cloud!.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? ''));
  }, []);
  const label = { local: 'This browser only', connecting: 'Connecting…', online: 'Connected', saving: 'Saving…', offline: 'Offline — changes will save when you reconnect', error: 'Couldn’t save — retrying', outdated: 'Couldn’t save — the database needs an update' }[status];
  return (
    <SettingsCard title="Your account">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{email || '…'}</div>
          <div className="text-xs text-muted-foreground">Shared team data · {label}</div>
        </div>
        <button type="button" className="btn" onClick={signOut}>Sign out</button>
      </div>
    </SettingsCard>
  );
}
