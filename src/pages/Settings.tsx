import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Bot, Building2, Database, Palette, Puzzle, Users, type LucideIcon } from 'lucide-react';
import { TeamSettings } from './TeamSettings';
import { PluginSettings } from './PluginSettings';
import { AgentSettings } from './AgentSettings';
import { AppearanceSettings } from './AppearanceSettings';
import { DataSettings } from './DataSettings';
import { SettingsCard } from './SettingsCard';
import { PageHeader } from '../components/Layout';
import { Field } from '../components/Forms';
import { useStore } from '../store';
import { cn } from '@/lib/utils';
import { cloud, useCloudStatus } from '../cloud';
import { signOut } from '../components/CloudGate';

const SECTIONS: { id: string; label: string; icon: LucideIcon }[] = [
  { id: 'general', label: 'General', icon: Building2 },
  // who can sign in: only when connected to Supabase (shared data)
  ...(cloud ? [{ id: 'members', label: 'Members', icon: Users }] : []),
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'plugins', label: 'Plugins', icon: Puzzle },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'data', label: 'Data', icon: Database },
];

export default function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const section = SECTIONS.some((s) => s.id === params.get('section')) ? params.get('section')! : 'general';
  return (
    <div className="page scroll">
      <PageHeader title="Settings" />
      <div className="flex flex-col gap-6 p-4 md:flex-row md:items-start">
        <nav className="flex shrink-0 gap-1 overflow-x-auto md:sticky md:top-4 md:w-48 md:flex-col" aria-label="Settings sections">
          {SECTIONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setParams(id === 'general' ? {} : { section: id }, { replace: true })}
              aria-current={section === id ? 'page' : undefined}
              className={cn(
                'flex items-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-left text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
                section === id && 'bg-muted text-foreground',
              )}
            >
              <Icon className="size-4" />
              {label}
            </button>
          ))}
        </nav>
        <div className="min-w-0 max-w-3xl flex-1 space-y-4">
          {section === 'general' && <General />}
          {section === 'members' && <TeamSettings />}
          {section === 'appearance' && <AppearanceSettings />}
          {section === 'plugins' && <PluginSettings />}
          {section === 'agents' && <AgentSettings />}
          {section === 'data' && <DataSettings />}
        </div>
      </div>
    </div>
  );
}

function General() {
  const { db, update } = useStore();
  const [name, setName] = useState(db.companyName);
  const [license, setLicense] = useState(db.companyLicense ?? '');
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
      <SettingsCard title="Team">
        {db.team.map((m) => (
          <div key={m.id} className="list-row">
            <span className="grow">{m.name}</span>
            <span className="muted">{m.initials}</span>
          </div>
        ))}
      </SettingsCard>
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
