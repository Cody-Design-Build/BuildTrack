import { useEffect, useState } from 'react';
import { z } from 'zod';
import { cloud, currentCompany } from '../cloud';
import { useSettingsDetail } from '../components/SettingsContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SettingsCard } from './SettingsCard';

const modes = ['disabled', 'review', 'automatic'] as const;
const action = z.object({ resource: z.string(), action: z.string(), label: z.string().optional() });
const grant = action.omit({ label: true }).extend({ agent: z.enum(modes) });
const role = z.object({ jobIds: z.array(z.string()), id: z.string(), name: z.string(), grants: z.array(grant), members: z.array(z.string()) });
const change = z.discriminatedUnion('op', [
  role.extend({ jobIds: role.shape.jobIds.optional(), op: z.literal('save'), id: z.string().nullable() }),
  z.object({ op: z.literal('delete'), id: z.string() }),
]);
const stateSchema = z.object({
  jobs: z.array(z.object({ id: z.string(), name: z.string() })),
  revision: z.string(), enabled: z.boolean(), actions: z.array(action), roles: z.array(role),
  members: z.array(z.object({ id: z.string(), email: z.string(), role: z.string() })),
  proposals: z.array(z.object({ id: z.string(), change, expires_at: z.string() })),
  audit: z.array(z.object({
    entity: z.string(), operation: z.string(), changed_at: z.string(),
    actor: z.string().nullable(), previous: z.unknown(), replacement: z.unknown(),
  })),
});
type State = z.infer<typeof stateSchema>;
type Change = z.infer<typeof change>;
type Draft = Extract<Change, { op:'save' }> & { jobIds: string[] };
type Grant = z.infer<typeof grant>;
type Action = z.infer<typeof action>;
const key = (item: Action) => item.resource + ' / ' + item.action;
const display = (item: Action) => item.label ? 'Collection · ' + item.label + ' / ' + item.action : key(item);
const blank: Draft = { op:'save', id:null, name:'', grants:[], members:[], jobIds:[] };
const email = (state: State, id: string) => state.members.find(m => m.id === id)?.email ?? id;

const jobLabel = (state: State, id: string) => {
  const job = state.jobs.find(j => j.id === id);
  return job ? job.name + ' (' + id + ')' : id;
};
const jobList = (state: State, ids: string[]) => ids.map(id => jobLabel(state,id)).join(', ') || 'None';
const assigned = (a: Action) => a.action.endsWith('_assigned');

async function request(name: string, args: Record<string, unknown> = {}) {
  if (!cloud || !currentCompany()) throw new Error('Sign in to your company first.');
  const { data, error } = await cloud.rpc(name, { company: currentCompany(), ...args });
  if (error) throw new Error(error.message);
  return data;
}

function Preview({ state }: { state: State }) {
  const [person, setPerson] = useState('');
  const member = state.members.find(m => m.id === person);
  const roles = state.roles.filter(r => r.members.includes(person));
  return <SettingsCard title="Combined grants" note="Business roles add permissions. When they overlap, the strictest Agent setting wins.">
    <select aria-label="Preview member" className="w-full" value={person} onChange={e => setPerson(e.target.value)}>
      <option value="">Choose a member</option>
      {state.members.map(m => <option key={m.id} value={m.id}>{m.email}</option>)}
    </select>
    {member && <div className="mt-3 space-y-2 text-sm">
      {member.role === 'owner' && <p>Owners keep full workspace access regardless of these grants.</p>}
      <p>{roles.map(r => r.name).join(', ') || 'No business roles assigned'}</p>
      {state.actions.map(a => {
        const sources = roles.flatMap(r => r.grants.filter(g => key(g) === key(a)).map(g => ({ name:r.name, mode:g.agent, jobIds:r.jobIds })));
        if (!sources.length) return null;
        const mode = modes.find(m => sources.some(s => s.mode === m));
        const broader = assigned(a) && roles.some(r => r.grants.some(g =>
          g.resource === a.resource && g.action + '_assigned' === a.action));
        return <div key={key(a)}>
          <p>{display(a)} · Agent {mode} · {sources.map(s => s.name).join(', ')}</p>
          {assigned(a) && <p className="text-muted-foreground">{broader
            ? 'A broader grant covers all jobs for this action.'
            : 'Selected jobs · ' + jobList(state, [...new Set(sources.flatMap(source => source.jobIds))])}</p>}
        </div>;
      })}
      <p>Unlisted actions have no business grant. Separate service and record restrictions still apply.</p>
    </div>}
  </SettingsCard>;
}

function Review({ state, proposal }: { state: State; proposal: State['proposals'][number] }) {
  const next = proposal.change;
  const old = state.roles.find(r => r.id === next.id);
  const before = old ?? blank;
  const after = next.op === 'delete' ? blank : next;
  return <div className="space-y-2 text-sm">
    <p className="font-medium">{next.op === 'delete' ? 'Delete ' + before.name : old ? before.name + ' → ' + after.name : 'Create ' + after.name}</p>
    <p>Expires {new Date(proposal.expires_at).toLocaleString()}</p>
    <p>Everyone assigned to this role is affected. Removing a role may loosen an overlapping Agent restriction.</p>
    <p>Members before · {before.members.map(id => email(state,id)).join(', ') || 'None'}</p>
    <p>Members after · {after.members.map(id => email(state,id)).join(', ') || 'None'}</p>
    <p>Jobs before · {jobList(state,before.jobIds)}</p>
    <p>Jobs after · {jobList(state,after.jobIds ?? before.jobIds)}</p>
    <p>Only assigned actions use these jobs. An unrestricted grant in any role still applies across the company.</p>
    {state.actions.map(a => {
      const label = (grants: Grant[]) => {
        const g = grants.find(g => key(g) === key(a));
        return g ? 'Allowed, Agent ' + g.agent : 'No grant';
      };
      const from = label(before.grants), to = label(after.grants);
      if (from === to && from === 'No grant') return null;
      return <p key={key(a)}>{display(a)} · {from === to ? to + ' (unchanged)' : from + ' → ' + to}</p>;
    })}
  </div>;
}

export function PermissionsSettings() {
  const [state, setState] = useState<State>();
  const [draft, setDraft] = useState<Draft>();
  const [review, setReview] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [filter, setFilter] = useState('');
  const [jobFilter, setJobFilter] = useState('');
  const proposal = state?.proposals.find(p => p.id === review);
  useSettingsDetail(draft || proposal ? {
    label: draft ? 'Role editor' : 'Role review',
    target: { id: draft?.id ?? review ?? 'new', version:state?.revision, unsaved:!!draft },
  } : undefined);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try { await work(); }
    catch (e) { setMessage(e instanceof Error ? e.message : 'Could not load permissions.'); }
    finally { setBusy(false); }
  }
  async function refresh() {
    const data = stateSchema.parse(await request('permissions_state'));
    setState(data);
  }
  useEffect(() => { void run(refresh); }, []);
  function edit(value?: Draft) {
    setDraft(value);
    setFilter('');
    setJobFilter('');
    setMessage('');
  }
  function propose(value: Change) {
    void run(async () => {
      const id = z.string().parse(await request('propose_permissions', { revision:state?.revision, change:value }));
      await refresh();
      edit();
      setReview(id);
    });
  }
  function update(item: Action, mode: string) {
    if (!draft) return;
    const grants = draft.grants.filter(g => key(g) !== key(item));
    if (mode) grants.push(grant.parse({ ...item, agent:mode }));
    setDraft({ ...draft, grants });
  }

  return <div data-agent-ui className="grid min-w-0 gap-4 [overflow-wrap:anywhere]">
    {message && <p role="status" className="text-sm">{message}</p>}
    {!state && (busy ? <p>Loading permissions…</p> : <Button onClick={() => run(refresh)}>Retry</Button>)}
    {state && <>
      <div className="rounded-md border bg-muted p-3 text-sm">
        <strong>{state.enabled ? 'Record enforcement is on.' : 'Staging only. Existing access is unchanged.'}</strong>{' '}
        Owners retain full access. Restricted members need jobs.financials grants for job totals and projected costs. The accounts.sensitive / read grant reveals tax IDs and bank routing and account numbers on visible contact accounts. For enrolled members, grant workspace.chat / use for hosted chat and workspace.connections / use for personal connections. Provider tools require Automatic on the connections grant and separate provider authorization. Enabling Agent access to financial actions can allow reviewed changes to live records. Banking requires workspace enrollment and both banking read grants. Readers see all configured accounts and transactions. Grants never connect a provider.
      </div>
      {proposal ? <SettingsCard title="Review permission change">
        <Review state={state} proposal={proposal} />
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => setReview(undefined)}>Back</Button>
          <Button variant="outline" disabled={busy} onClick={event => {
            if (!event.isTrusted) return;
            void run(async () => {
              await request('discard_permissions', { proposal:proposal.id });
              setReview(undefined);
              await refresh();
              setMessage('Proposal discarded.');
            });
          }}>Discard proposal</Button>
          <Button disabled={busy} onClick={event => {
            if (!event.isTrusted) return;
            void run(async () => {
              await request('apply_permissions', { proposal:proposal.id });
              setReview(undefined);
              setState(undefined);
              await refresh();
              setMessage('Permissions updated. Reload affected sessions.');
            });
          }}>Approve change</Button>
        </div>
      </SettingsCard> : draft ? <SettingsCard title={draft.id ? 'Edit role' : 'New role'}>
        <fieldset disabled={busy} className="grid min-w-0 gap-4 text-sm">
          <label>Role name<Input maxLength={100} value={draft.name} onChange={e => setDraft({ ...draft, name:e.target.value })} /></label>
          <div><h3 className="mb-2 font-medium">Members</h3>
            {state.members.map(m => <label key={m.id} className="flex items-center gap-2 py-1">
              <input type="checkbox" checked={draft.members.includes(m.id)} onChange={e => setDraft({ ...draft,
                members:e.target.checked ? [...draft.members,m.id] : draft.members.filter(id => id !== m.id) })} />
              {m.email} ({m.role})
            </label>)}
          </div>
          <div className="space-y-2">
            <h3 className="font-medium">Assigned jobs · {draft.jobIds.length} selected</h3>
            <p>Everyone on this role shares the selection. Use read_assigned or update_assigned to limit an action to these jobs. Regular read and update apply across the company, even from another role.</p>
            {!!state.jobs.length && <Input aria-label="Find jobs" placeholder="Find jobs by name or ID" value={jobFilter} onChange={e => setJobFilter(e.target.value)} />}
            <div className="max-h-56 overflow-y-auto">
              {!state.jobs.length && <p>No jobs available.</p>}
              {state.jobs.filter(j => (j.name + ' ' + j.id).toLowerCase().includes(jobFilter.trim().toLowerCase())).map(j =>
                <label key={j.id} className="flex items-center gap-2 py-1">
                  <input type="checkbox" checked={draft.jobIds.includes(j.id)} onChange={e => setDraft({ ...draft,
                    jobIds:e.target.checked ? [...draft.jobIds,j.id] : draft.jobIds.filter(id => id !== j.id) })} />
                  <span>{j.name} <span className="text-muted-foreground">({j.id})</span></span>
                </label>)}
            </div>
            {!draft.jobIds.length && draft.grants.some(assigned) && <p role="status">Assigned actions grant no access until you select jobs.</p>}
          </div>
          <div><h3 className="mb-2 font-medium">Actions · {draft.grants.length} granted</h3>
            <Input aria-label="Filter actions" placeholder="Filter actions" value={filter} onChange={e => setFilter(e.target.value)} />
            {state.actions.filter(a => display(a).toLowerCase().includes(filter.trim().toLowerCase())).map(a =>
              <label key={key(a)} className="flex flex-wrap items-center justify-between gap-2 border-b py-2">
                {display(a)}
                <select aria-label={display(a)} className="max-w-full" value={draft.grants.find(g => key(g) === key(a))?.agent ?? ''} onChange={e => update(a,e.target.value)}>
                  <option value="">No grant</option>
                  {modes.map(mode => <option key={mode} value={mode}>Allow · Agent {mode}</option>)}
                </select>
              </label>)}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button disabled={!draft.name.trim()} onClick={() => propose({ ...draft, name:draft.name.trim() })}>Review changes</Button>
            <Button variant="outline" onClick={() => edit()}>Cancel</Button>
            {draft.id && <Button variant="destructive" onClick={() => draft.id && propose({ op:'delete', id:draft.id })}>Review deletion</Button>}
          </div>
        </fieldset>
      </SettingsCard> : <>
        <SettingsCard title="Business roles" action={<Button size="sm" disabled={busy} onClick={() => edit(blank)}>New role</Button>}>
          {!state.roles.length && <p className="text-sm">Create a role to group actions and assign members.</p>}
          {state.roles.map(r => <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-b py-3 text-sm">
            <div><strong>{r.name}</strong><p>{r.members.length} members · {r.grants.length} grants</p></div>
            <Button variant="outline" size="sm" aria-label={'Edit ' + r.name} onClick={() => edit({ ...r, op:'save' })}>Edit</Button>
          </div>)}
        </SettingsCard>
        <SettingsCard title="Pending reviews" action={<Button variant="outline" size="sm" disabled={busy} onClick={() => run(refresh)}>Refresh</Button>}>
          {!state.proposals.length && <p className="text-sm">Refresh after asking Agent for a change. Proposals expire after 15 minutes.</p>}
          {state.proposals.map(p => <div key={p.id} className="my-2">
            <Button variant="outline" className="max-w-full" onClick={() => setReview(p.id)}>
              <span className="truncate">Review {p.change.op === 'save' ? p.change.name : 'deletion'}</span>
            </Button>
          </div>)}
        </SettingsCard>
        <Preview state={state} />
        <SettingsCard title="Recent activity">
          {!state.audit.length && <p className="text-sm">No changes recorded.</p>}
          {state.audit.map((row,i) => <details key={i} className="py-1 text-sm">
            <summary>{new Date(row.changed_at).toLocaleString()} · {row.entity} · {row.operation} · {row.actor ? email(state,row.actor) : 'Operator'}</summary>
            <pre className="whitespace-pre-wrap">{JSON.stringify({ before:row.previous, after:row.replacement }, null, 2)}</pre>
          </details>)}
        </SettingsCard>
      </>}
    </>}
  </div>;
}
