import { BriefcaseBusiness, ChevronDown, CircleDollarSign, FolderOpen, Mail, PanelsTopLeft, Plug } from 'lucide-react';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { cloud, currentCompany, workspaceTeam, type WorkspaceEntry } from '../cloud';
import { useIsAdmin } from '../lib/useIsAdmin';
import { SettingsCard } from './SettingsCard';

type Connection = { id: string; name: string; connected: boolean; account?: string; paused?: boolean; disabled?: boolean; compose?: boolean; modify?: boolean; edit?: boolean };
type Action = 'list' | 'start' | 'finish' | 'disconnect' | 'pause' | 'resume' | 'admin' | 'grant' | 'statuses';
const pending = 'buildtrack.connection.state';

async function request(action: Action, fields: Record<string, string | boolean | null> = {}) {
  const session = (await cloud?.auth.getSession())?.data.session;
  if (!session) throw new Error();
  const response = await fetch('/api/connections', {
    method: 'POST', redirect: 'error', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, company: currentCompany(), ...fields }),
  });
  if (!response.ok) throw new Error();
  return response.json();
}

function connections(data: unknown): Connection[] {
  if (!Array.isArray(data) || !data.every(item => typeof item?.id === 'string' &&
    typeof item.name === 'string' && typeof item.connected === 'boolean')) throw new Error();
  return data;
}

async function load() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (!params.has('connection_state')) return connections(await request('list'));
  history.replaceState(history.state, '', location.pathname + location.search);
  const state = params.get('connection_state');
  const code = params.get('connection_code');
  const expected = sessionStorage.getItem(pending);
  sessionStorage.removeItem(pending);
  if (!state || state !== expected || !code) throw new Error();
  return connections(await request('finish', { state, code, provider: params.get('provider') ?? 'truss' }));
}

function connectionAction(item: Connection) {
  if ((item.id === 'gmail' && item.modify === false) || (item.id === 'workspace' && item.edit === false)) return 'Update permissions';
  return 'Change account';
}

function byName(a: { name: string }, b: { name: string }) {
  return a.name.localeCompare(b.name, 'en');
}

function provider(item: Connection) {
  switch (item.id) {
    case 'gmail':
      return { Icon: Mail, description: item.modify ? 'Read and draft email. Sending and organizing require approval.'
        : item.compose ? 'Read and draft email. Sending requires approval.' : 'Search and read email.' };
    case 'workspace':
      return { Icon: PanelsTopLeft, description: item.edit || (!item.connected && item.edit === false)
        ? 'Read and edit Google files, calendars and contacts.'
        : 'Read Drive files, calendars and contacts.' };
    case 'dropbox': return { Icon: FolderOpen, description: 'Browse folders and file details.' };
    case 'gusto': return { Icon: BriefcaseBusiness, description: 'Agent asks for approval each time it reads or changes Gusto data.' };
    case 'truss': return { Icon: CircleDollarSign, description: 'Look up company and payment details.' };
    default: return { Icon: Plug, description: 'Access this account from Agent chat.' };
  }
}

function Status({ item }: { item: Connection }) {
  const [label, color] = item.disabled ? ['Access removed', 'bg-destructive/10 text-destructive']
    : item.paused ? ['Paused', 'bg-amber-500/10 text-amber-800 dark:text-amber-300']
    : item.connected ? ['Connected', 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300']
    : ['Not connected', 'bg-muted text-muted-foreground'];
  return <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${color}`}>
    <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />{label}
  </span>;
}

export function Connections({ inline = false }: { inline?: boolean } = {}) {
  const [expanded, setExpanded] = useState<string>();
  const [items, setItems] = useState<Connection[]>();
  const [busy, setBusy] = useState(Boolean(cloud));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!cloud) return;
    const timer = window.setTimeout(() => {
      void (inline ? request("list").then(connections) : load()).then(setItems).catch(() => { setItems([]); setFailed(true); }).finally(() => setBusy(false));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [inline]);

  async function change(item: Connection, action: 'disconnect' | 'start' | 'pause' | 'resume') {
    setBusy(true);
    setFailed(false);
    try {
      if (action !== 'start') {
        setItems(connections(await request(action, { id: item.id })));
        setExpanded(undefined);
        return;
      }
      const edit = item.id === 'workspace' && typeof item.edit === 'boolean';
      const data = await request('start', { id: item.id, edit });
      const url = new URL(data.url);
      const state = url.searchParams.get('state');
      if (url.protocol !== 'https:' || !state) throw new Error();
      sessionStorage.setItem(pending, state);
      location.assign(url.href);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }

  return <div data-agent-ui className="space-y-4"><SettingsCard title="My Connections" note="Only you can use these accounts.">
    {!cloud ? <p className="text-sm">Sign in to your company workspace to connect accounts.</p> :
      <div className="divide-y" aria-busy={busy}>
        {failed && <p role="alert" className="py-3 text-sm">Couldn’t update connections. <button className="underline" onClick={() => location.reload()}>Reload</button></p>}
        {!failed && !items?.length && <p className="py-2 text-sm">{busy ? 'Checking connections…' : 'No apps have been enabled for your account.'}</p>}
        {items?.slice().sort(byName).map(item => {
          const { Icon, description } = provider(item);
          const open = expanded === item.id;
          const manage = item.connected && !item.disabled;
          return <section key={item.id} aria-label={item.name} className="space-y-3 py-4 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex min-w-0 flex-[1_1_18rem] items-start gap-3">
                <span className="grid size-9 shrink-0 place-items-center rounded-lg border bg-muted/50">
                  <Icon aria-hidden="true" className="size-[18px]" />
                </span>
                <div className="min-w-0 space-y-1 text-sm">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <h3 className="font-semibold">{item.name}</h3>
                    <Status item={item} />
                  </div>
                  {item.account && <div className="[overflow-wrap:anywhere]">{item.account}</div>}
                  <p className="text-muted-foreground">{description}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {manage && item.paused && <button className="btn btn-sm" disabled={busy} onClick={() => void change(item, 'resume')}>Resume</button>}
                {manage ? <button className="btn btn-sm" aria-expanded={open} onClick={() => setExpanded(open ? undefined : item.id)}>
                  Manage<span className="sr-only"> {item.name}</span><ChevronDown aria-hidden="true" className={open ? 'size-4 rotate-180' : 'size-4'} />
                </button> : !item.disabled && <button className="btn btn-sm" disabled={busy} onClick={() => void change(item, 'start')}>
                  Connect<span className="sr-only"> {item.name}</span>
                </button>}
              </div>
            </div>
            {item.connected && (open || item.disabled) && <div className="flex flex-wrap justify-end gap-2">
              {manage && !item.paused && <button className="btn btn-sm" disabled={busy} onClick={() => void change(item, 'pause')}>Pause</button>}
              {manage && <button className="btn btn-sm" disabled={busy} onClick={() => void change(item, 'start')}>
                {connectionAction(item)}<span className="sr-only"> {item.name}</span>
              </button>}
              <button className="btn btn-sm text-destructive" disabled={busy} onClick={() => void change(item, 'disconnect')}>
                Disconnect<span className="sr-only"> {item.name}</span>
              </button>
            </div>}
          </section>;
        })}
      </div>}
  </SettingsCard>
  {!inline && cloud && <Access items={items} onChange={setItems} />}
  </div>;
}

const bankFeed = z.object({
  environment: z.enum(['sandbox', 'production']),
  items: z.array(z.object({
    name: z.string(), accounts: z.number().int().nonnegative(),
    quiet_accounts: z.number().int().nonnegative(),
    posted: z.number().int().nonnegative(), pending: z.number().int().nonnegative(),
    last_success: z.string().datetime({ offset: true }).nullable(),
    latest_posted: z.string().date().nullable(),
    stale: z.boolean(), error: z.string().nullable(),
  })),
});

function BankFeed({ data }: { data: unknown }) {
  if (data === undefined) return null;
  const result = bankFeed.safeParse(data);
  if (!result.success) return <SettingsCard title="Plaid bank feeds">
    <p role="alert">Feed status unavailable. Check the connector configuration and import log.</p>
  </SettingsCard>;
  const { items, environment } = result.data;
  return <SettingsCard title="Plaid bank feeds" action={<a className="text-sm font-medium underline underline-offset-4" href="/banking">View transactions</a>} note={environment === 'sandbox'
    ? 'Sandbox · Test accounts only'
    : 'Company accounts · Read-only imports. Check statement dates before reconciling.'}>
    <div className="divide-y">
      {items.length === 0 && <p>No banks configured.</p>}
      {items.map(item => <section key={item.name} className="space-y-1 py-3 text-sm first:pt-0 last:pb-0">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-semibold [overflow-wrap:anywhere]">{item.name}</h3>
          <span className={item.error ? 'text-destructive' : 'text-muted-foreground'}>
            {item.error ? 'Import failed' : !item.last_success ? 'Awaiting first import'
              : item.stale ? 'Check activity' : 'Imported'}
          </span>
        </div>
        <p>{item.accounts} {item.accounts === 1 ? 'account' : 'accounts'} · {item.posted} posted · {item.pending} pending</p>
        {item.quiet_accounts > 0 && <p className="text-muted-foreground">
          {item.quiet_accounts} {item.quiet_accounts === 1 ? 'account has' : 'accounts have'} no recent postings (over 7 days).
        </p>}
        <p className="text-muted-foreground">Last successful import {item.last_success
          ? new Date(item.last_success).toLocaleString() : '—'} · Latest posting {item.latest_posted ?? '—'}</p>
      </section>)}
    </div>
  </SettingsCard>;
}

type Policy = {
  plaid?: unknown;
  apps: { id: string; name: string; ready: boolean; ownerId?: string }[];
  roles: Record<string, string[]>;
  members: Record<string, Record<string, boolean>>;
};

const connectionStatus = z.enum(['connected', 'paused', 'disconnected', 'unavailable']);
const statusLabels: Record<z.infer<typeof connectionStatus>, string> = {
  connected: 'Connected', paused: 'Paused', disconnected: 'Not connected', unavailable: 'Status unavailable',
};
const teamStatuses = z.record(z.string(), z.record(z.string(), connectionStatus));

function Access({ items, onChange }: { items: Connection[] | undefined; onChange: (items: Connection[]) => void }) {
  const admin = useIsAdmin();
  const [team, setTeam] = useState<WorkspaceEntry[]>([]);
  const [statuses, setStatuses] = useState<z.infer<typeof teamStatuses>>();
  const [policy, setPolicy] = useState<Policy>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!admin) return;
    void Promise.all([workspaceTeam(), request('admin')]).then(([people, data]) => {
      setTeam(people.filter(m => m.user_id && m.workspace_enabled));
      setPolicy(data);
    }).catch(() => setError(true));
  }, [admin]);

  useEffect(() => {
    if (!admin || !items) return;
    let current = true;
    setStatuses(undefined);
    void request('statuses').then(data => teamStatuses.parse(data)).catch(() => ({}))
      .then(data => { if (current) setStatuses(data); });
    return () => { current = false; };
  }, [admin, items]);

  async function grant(target: 'roles' | 'members', subject: string, id: string, value: boolean | null) {
    setBusy(true);
    setError(false);
    try {
      setPolicy(await request('grant', { target, subject, id, value }));
      onChange(connections(await request('list')));
    } catch { setError(true); }
    finally { setBusy(false); }
  }

  if (!admin) return null;
  return <>
  <BankFeed data={policy?.plaid} />
  <SettingsCard title="Team Connector Permissions" note="Choose who can connect their own account. Changes save immediately. Individual choices override role defaults. Denying access blocks use but keeps the account connected.">
    {error && <p role="alert">Couldn’t refresh team connector permissions. Reload to check current settings.</p>}
    {policy?.apps.slice().sort(byName).map(app => <details key={app.id} className="border-b py-3">
      <summary className="cursor-pointer font-medium">{app.name}{!app.ready && ' · Server setup required'}</summary>
      {app.id === 'gusto' && <p className="my-2 text-sm">Only the owner linked to a Gusto administrator on the server can connect. Choose Allow to enable access.</p>}
      {app.id !== 'gusto' && <fieldset disabled={busy || !app.ready} className="my-3 flex flex-wrap gap-4">
        <legend className="mb-2 text-sm text-muted-foreground">Role defaults</legend>
        {['owner', 'admin', 'member'].map(role =>
          <label key={role} className="flex items-center gap-2 capitalize">
            <input type="checkbox" checked={policy.roles[role]?.includes(app.id) ?? false}
              onChange={e => void grant('roles', role, app.id, e.target.checked)} />{role}
          </label>)}
      </fieldset>}
      {team.map(({user_id, email, role}) => {
        if (!user_id || (app.id === 'gusto' && (role !== 'owner' || user_id !== app.ownerId))) return null;
        const enabled = app.id !== 'gusto' && policy.roles[role]?.includes(app.id);
        const status = statuses?.[user_id]?.[app.id] ?? 'unavailable';
        return <label key={user_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="break-all">{email} · {role}</span>
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <span aria-hidden="true" className={`size-2 rounded-full ${status === 'connected' ? 'bg-emerald-500' : status === 'paused' ? 'bg-amber-500' : 'bg-current opacity-60'}`} />
              {statuses ? statusLabels[status] : 'Checking…'}
            </span>
          </span>
          <select className="rounded border bg-background p-2" disabled={busy || !app.ready}
            value={String(policy.members[user_id]?.[app.id] ?? '')}
            onChange={e => void grant('members', user_id, app.id, e.target.value === '' ? null : e.target.value === 'true')}>
            <option value="">Default ({enabled ? 'allowed' : 'off'})</option>
            <option value="true">Allow</option><option value="false">Deny</option>
          </select>
        </label>;
      })}
    </details>)}
  </SettingsCard>
  </>;
}
