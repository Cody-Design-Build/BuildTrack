// Settings → Team & Members: the company's internal team roster (always available) plus,
// when connected to Supabase, user accounts and invite-only sign-in management.
import { Link } from 'react-router-dom';
import { contactHref } from '../urls';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Copy, Mail, Pencil, Plus, RotateCw, Trash2, UserPlus } from 'lucide-react';
import { cancelInvite, cloud, workspaceTeam, inviteMember, setMemberRole, setWorkspaceAccess, type Role, type WorkspaceEntry, SSO_PROVIDER } from '../cloud';
import { workspaceOrigin } from '../companyLogin';
import { Avatar } from '../components/Layout';
import type { TeamMember } from '../data';
import { useIsAdmin } from '../lib/useIsAdmin';
import { useStore } from '../store';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { SettingsCard } from './SettingsCard';
import { TeamMemberSheet } from './TeamMemberSheet';

/** "Expires in 3 days", "Expires today" or "Expired". */
function expiry(at: string | null) {
  if (!at) return '';
  const days = Math.ceil((new Date(at).getTime() - Date.now()) / 86_400_000);
  return days <= 0 ? 'Expired' : days === 1 ? 'Expires within a day' : `Expires in ${days} days`;
}

const ROLE_HELP: Record<Role, string> = {
  owner: 'Full access, including managing owners and admins',
  admin: 'Full access, including team, settings, and document templates',
  member: 'Uses jobs, contacts, documents, procurement, and finances; admin settings are read-only',
};

const workspace = workspaceOrigin(import.meta.env.VITE_WORKSPACE_URL);

function inviteText(company: string, invite: WorkspaceEntry) {
  const setup = SSO_PROVIDER ? '' : ' Choose “Set or reset password” to create a password using an emailed code.';
  const access = workspace && invite.workspace_enabled ? ' Open AI workspace from your account menu and connect your own Codex account.' : '';
  const url = window.location.origin;
  return {
    subject: `Join ${company} on BuildTrack`,
    body: `You're invited to ${company} on BuildTrack.\n\nGo to ${url} within 7 days and sign in with ${invite.email}. You'll join ${company} automatically.${setup}${access}`,
  };
}

export function TeamSettings() {
  const { db } = useStore();
  const isAdmin = useIsAdmin();
  const [team, setTeam] = useState<WorkspaceEntry[] | null>(null);
  const [me, setMe] = useState('');
  const [error, setError] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [enableWorkspace, setEnableWorkspace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');
  const [addingTeammate, setAddingTeammate] = useState(false);
  const [editingTeammate, setEditingTeammate] = useState<TeamMember | null>(null);

  const load = useCallback(() => {
    if (!cloud) return Promise.resolve();
    return workspaceTeam().then(setTeam).catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!cloud) return;
    void load();
    cloud.auth.getUser().then(({ data }) => setMe(data.user?.id ?? ''));
  }, [load]);

  const myRole = team?.find((t) => t.user_id === me)?.role;
  const canManage = myRole === 'owner' || myRole === 'admin';
  const act = async (fn: () => Promise<unknown>) => {
    setError('');
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const invite = async (e: FormEvent) => {
    e.preventDefault();
    await act(async () => {
      await inviteMember(email.trim(), role, enableWorkspace);
      setEmail('');
      setEnableWorkspace(false);
    });
  };
  const copy = async (invite: WorkspaceEntry) => {
    const t = inviteText(db.companyName, invite);
    await navigator.clipboard?.writeText(`${t.subject}\n\n${t.body}`).catch(() => {});
    setCopied(invite.email);
    setTimeout(() => setCopied(''), 2000);
  };

  const members = team?.filter((t) => !t.pending) ?? [];
  const invites = team?.filter((t) => t.pending) ?? [];
  const activeEmails = new Set(members.map((m) => m.email.trim().toLowerCase()));
  const invitedEmails = new Set(invites.map((i) => i.email.trim().toLowerCase()));

  return (
    <>
      <SettingsCard
        title="Team roster"
        action={
          isAdmin ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setAddingTeammate(true)}>
              <Plus className="size-3.5" /> Add teammate
            </Button>
          ) : undefined
        }
        note="Internal company staff. People here appear as Team in Email (never external CRM contacts) and can be assigned tasks, projects, and schedules. When you invite their email below, their login binds to their profile automatically."
      >
        {!isAdmin && (
          <p className="form-note mb-3 text-muted-foreground">
            Only company admins can manage the team.
          </p>
        )}
        <div className="space-y-1">
          {db.team.map((m) => {
            const normEmail = m.email?.trim().toLowerCase() ?? '';
            const loginStatus =
              cloud && team
                ? normEmail && activeEmails.has(normEmail)
                  ? 'active'
                  : normEmail && invitedEmails.has(normEmail)
                    ? 'pending'
                    : 'none'
                : null;
            const employee = db.people.find(p => p.teamMemberId === m.id);
            const meta = [m.title, m.email, m.phone].filter(Boolean).join(' · ');
            return (
              <div
                key={m.id}
                className="flex flex-wrap items-center gap-3 rounded-lg px-2 py-2 hover:bg-muted/50"
              >
                <Avatar text={m.initials} color={m.color} size={28} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium text-foreground">{m.name}</span>
                    {employee && <Link className="text-xs text-primary hover:underline" to={contactHref('person', employee.id)}>Employee profile</Link>}
                    {loginStatus && (
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-[11px] font-medium',
                          loginStatus === 'active'
                            ? 'bg-primary/10 text-primary'
                            : loginStatus === 'pending'
                              ? 'bg-muted text-foreground'
                              : 'bg-muted text-muted-foreground',
                        )}
                      >
                        {loginStatus === 'active'
                          ? 'Active login'
                          : loginStatus === 'pending'
                            ? 'Invite pending'
                            : 'No login yet'}
                      </span>
                    )}
                  </div>
                  {meta && <div className="truncate text-xs text-muted-foreground">{meta}</div>}
                </div>
                {isAdmin && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setEditingTeammate(m)}
                  >
                    <Pencil className="size-3.5" /> Edit
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      </SettingsCard>

      {cloud && (
        <>
          <section className="card">
            <div className="card-head"><h2>User accounts</h2></div>
            <div className="card-body space-y-1">
              <p className="form-note mb-3 text-muted-foreground">Everyone who can sign in to {db.companyName}.</p>
              {!team && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
              {members.map((m) => (
                <div key={m.user_id} className="flex flex-wrap items-center gap-3 rounded-lg px-2 py-2 hover:bg-muted/50">
                  <div className="min-w-0 grow basis-56">
                    <div className="truncate text-sm font-medium">{m.email}{m.user_id === me && <span className="ml-2 text-xs font-normal text-muted-foreground">You</span>}</div>
                    <div className="text-xs text-muted-foreground">{ROLE_HELP[m.role]}</div>
                  </div>
                  {workspace && m.user_id && (
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        aria-label={`AI workspace for ${m.email}`}
                        checked={m.workspace_enabled}
                        disabled={busy || !canManage || (myRole !== 'owner' && (m.role === 'owner' || m.user_id === me))}
                        onChange={() => act(() => setWorkspaceAccess(m.user_id!, !m.workspace_enabled))}
                      />
                      AI workspace
                    </label>
                  )}
                  <select
                    className="b-input"
                    value={m.role}
                    disabled={!canManage || (m.role === 'owner' && myRole !== 'owner')}
                    aria-label={`Role for ${m.email}`}
                    onChange={(e) => act(() => setMemberRole(m.user_id!, e.target.value as Role))}
                  >
                    {(myRole === 'owner' ? ['owner', 'admin', 'member'] : m.role === 'owner' ? ['owner'] : ['admin', 'member']).map((r) => (
                      <option key={r} value={r}>{r[0].toUpperCase() + r.slice(1)}</option>
                    ))}
                  </select>
                  {(canManage || m.user_id === me) && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-label={m.user_id === me ? 'Leave the company' : `Remove ${m.email}`}
                      onClick={() => confirm(m.user_id === me ? `Leave ${db.companyName}? You'll lose access until someone invites you again.` : `Remove ${m.email} from ${db.companyName}?`) && act(() => setMemberRole(m.user_id!, null))}
                    >
                      <Trash2 size={14} /> {m.user_id === me ? 'Leave' : 'Remove'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>

          {canManage && (
            <section className="card">
              <div className="card-head"><h2>Invite people</h2></div>
              <div className="card-body">
                <p className="form-note mb-3 text-muted-foreground">
                  Add their email, then send them the invite. It’s for that one address, works once and expires after 7 days. When they sign in with it, they join {db.companyName}.
                </p>
                <form onSubmit={invite} className="flex flex-wrap gap-2">
                  <input className="b-input min-w-56 flex-1" type="email" required placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email to invite" />
                  <select className="b-input" value={role} onChange={(e) => setRole(e.target.value as 'member' | 'admin')} aria-label="Role">
                    <option value="member">Member</option>
                    <option value="admin">Admin</option>
                  </select>
                  {workspace && (
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={enableWorkspace} onChange={(e) => setEnableWorkspace(e.target.checked)} />
                      AI workspace
                    </label>
                  )}
                  <button type="submit" className="btn primary" disabled={busy || !email.includes('@')}><UserPlus size={14} /> Invite</button>
                </form>
                {invites.length > 0 && (
                  <div className="mt-4 space-y-1">
                    <div className="text-xs font-medium text-muted-foreground">Invited, not signed in yet</div>
                    {invites.map((i) => {
                      const t = inviteText(db.companyName, i);
                      const expired = expiry(i.expires_at) === 'Expired';
                      return (
                        <div key={i.email} className="flex flex-wrap items-center gap-2 rounded-lg px-2 py-2 hover:bg-muted/50">
                          <div className="min-w-0 grow basis-56">
                            <div className="truncate text-sm">{i.email}</div>
                            <div className={'text-xs ' + (expired ? 'text-destructive' : 'text-muted-foreground')}>Invited as {i.role} · {expiry(i.expires_at)}{workspace && i.workspace_enabled && ' · AI workspace'}</div>
                          </div>
                          {expired && (
                            <button type="button" className="btn btn-sm" onClick={() => act(() => inviteMember(i.email, i.role === 'admin' ? 'admin' : 'member', i.workspace_enabled))}><RotateCw size={14} /> Invite again</button>
                          )}
                          {!expired && <a className="btn btn-sm" href={`mailto:${i.email}?subject=${encodeURIComponent(t.subject)}&body=${encodeURIComponent(t.body)}`}><Mail size={14} /> Email invite</a>}
                          {!expired && <button type="button" className="btn btn-sm" onClick={() => copy(i)}><Copy size={14} /> {copied === i.email ? 'Copied' : 'Copy'}</button>}
                          <button type="button" className="btn btn-sm" aria-label={`Cancel invite for ${i.email}`} onClick={() => act(() => cancelInvite(i.email))}><Trash2 size={14} /></button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </>
      )}

      {addingTeammate && <TeamMemberSheet onClose={() => setAddingTeammate(false)} />}
      {editingTeammate && (
        <TeamMemberSheet member={editingTeammate} onClose={() => setEditingTeammate(null)} />
      )}
    </>
  );
}
