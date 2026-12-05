// Settings → Agents: connecting AI agents (Claude and other MCP clients) to BuildTrack, and the
// company's skills, the know-how agents read: listed by where they come from, read in a side
// panel, edited or uploaded by owners and admins, or proposed by agents (propose_skill) into a
// diff-approval queue. The server side is in src/agent/; skills in src/skills.ts.
import { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Check,
  ChevronRight,
  Copy,
  Download,
  GitCompare,
  Pencil,
  Plus,
  RotateCcw,
  Sparkles,
  SquareTerminal,
  Trash2,
  TriangleAlert,
  Upload,
  X,
} from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { cloud, currentCompany, signedInAccount } from '../cloud';
import { lastChanges } from '../core/history/query';
import { connectionOf } from '../core/history/source';
import { usePlugins } from '../plugins/registry';
import { Markdown } from '../components/Markdown';
import { Field, Modal } from '../components/Page';
import { useIsAdmin } from '../lib/useIsAdmin';
import type { SkillProposal } from '../data';
import {
  approveSkillProposal,
  companySkills,
  defaultSkills,
  dismissSkillProposal,
  lineDiff,
  parseSkillMarkdown,
  resetSkill,
  saveSkill,
  skillHash,
  skillMarkdown,
  skillProblem,
  type Skill,
} from '../skills';
import { useStore } from '../store';
import { meOf, sameDayLabel } from '../model';

const mcpUrl = () => `${window.location.origin}/mcp`;

function useCopy() {
  const [copied, setCopied] = useState('');
  const copy = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopied(key);
    window.setTimeout(() => setCopied((c) => (c === key ? '' : c)), 1500);
  };
  return { copied, copy };
}

function Connect() {
  const { copied, copy } = useCopy();
  const url = mcpUrl();
  const command = `claude mcp add --transport http buildtrack ${url}`;
  return (
    <section className="card">
      <div className="card-head"><h2>Connect an agent</h2></div>
      <div className="card-body space-y-3 text-sm">
        <p className="form-note text-muted-foreground">
          AI agents such as Claude can read your company's BuildTrack data and answer questions about it: what a job will make, what's overdue, which bid is best. They can also do the work: write a proposal, bill a job, enter a bill, put work out to bid, add a task, or change settings. They use BuildTrack's tools and the skills below, follow the same rules as the app, and see only what you can see. Anything that matters (sending, approving, paying, settings, the team) waits for your yes.
        </p>
        {cloud ? (
          <>
            <div className="space-y-1">
              <div className="font-medium">BuildTrack's agent address</div>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1.5 font-mono text-xs">{url}</code>
                <button type="button" className="btn btn-sm" onClick={() => copy('url', url)}><Copy size={14} /> {copied === 'url' ? 'Copied' : 'Copy'}</button>
              </div>
            </div>
            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
              <li><span className="text-foreground">Claude (app or web):</span> Settings → Connectors → Add custom connector, and paste the address.</li>
              <li>
                <span className="text-foreground">Claude Code:</span> run{' '}
                <button type="button" className="font-mono text-xs underline decoration-dotted" onClick={() => copy('cmd', command)} title="Copy">{command}</button>
                {copied === 'cmd' && <span className="ml-1 text-xs">Copied</span>}
              </li>
              <li><span className="text-foreground">Other agents:</span> any MCP client that supports remote servers with sign-in.</li>
            </ul>
            <p className="form-note text-muted-foreground">The first time, the agent sends you here to sign in and approve it. New tools and skills, and plugins you turn on or off, reach every connected agent automatically, with nothing to reinstall.</p>
          </>
        ) : (
          <p className="form-note text-muted-foreground">Agents work with shared data, so they connect to the live app, not to this browser-only copy.</p>
        )}
      </div>
    </section>
  );
}

type Grant = { client: { id: string; name: string | null; uri: string | null }; granted_at: string };
type LastChanges = Awaited<ReturnType<typeof lastChanges>>;

const dayLabel = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** Agents and CLI logins this person has approved (Supabase OAuth grants), each with its last change and a way to disconnect it. */
function Connected() {
  const [grants, setGrants] = useState<Grant[] | null>(null);
  // undefined while loading, or when history can't be read: then no last change is shown
  const [last, setLast] = useState<LastChanges>();
  const [error, setError] = useState('');
  const load = () =>
    cloud!.auth.oauth.listGrants().then(({ data, error: e }) => {
      // before the OAuth server is switched on this fails; show nothing rather than an error
      if (e) return setGrants([]);
      const list = data as Grant[];
      setGrants(list);
      const company = currentCompany();
      if (company) lastChanges(cloud!, company, list.map((g) => g.client.id)).then(setLast, () => setLast(undefined));
    });
  useEffect(() => void load(), []);
  if (!grants?.length) return null;
  const disconnect = async (g: Grant) => {
    const { error: e } = await cloud!.auth.oauth.revokeGrant({ clientId: g.client.id });
    if (e) return setError(e.message);
    void load();
  };
  return (
    <section className="card">
      <div className="card-head"><h2>Your connected agents</h2></div>
      <div className="card-body">
        {grants.map((g) => {
          const c = connectionOf(g.client.id, g.client);
          const change = last?.get(g.client.id);
          return (
            <div key={g.client.id} className="list-row">
              {c.kind === 'cli' ? <SquareTerminal size={16} /> : <Bot size={16} />}
              <span className="grow min-w-0">
                <span className="block">{c.name} <span className="muted text-xs">· {c.kind === 'cli' ? 'Command line' : 'Agent'}</span></span>
                <span className="muted block text-xs">
                  Approved {dayLabel(g.granted_at)}
                  {last && (change ? ` · Last change ${sameDayLabel(change.at)}: ${change.description ?? 'a change'}` : ' · No changes yet')}
                </span>
              </span>
              <button type="button" className="btn btn-sm" onClick={() => disconnect(g)}>Disconnect</button>
            </div>
          );
        })}
        {error && <p className="text-sm text-destructive">{error}</p>}
        <p className="form-note mt-2 text-muted-foreground">A disconnected connection can keep working for up to an hour, until its current sign-in expires.</p>
      </div>
    </section>
  );
}

type Notice = { kind: 'ok' | 'error'; text: string };

/** Who changed a skill and when, e.g. "by Dana Cole · 2026-11-27". */
const changedLine = (s: Skill) => (s.updatedBy ? `by ${s.updatedBy}${s.updated ? ` · ${s.updated.slice(0, 10)}` : ''}` : '');

function StatusBadge({ s }: { s: Skill }) {
  const label = s.status === 'off' ? 'Off' : s.status === 'changed' ? 'Changed' : !s.source ? 'Your own' : '';
  if (!label) return null;
  return <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', s.status === 'changed' ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')}>{label}</span>;
}

function download(s: Skill) {
  const url = URL.createObjectURL(new Blob([skillMarkdown(s)], { type: 'text/markdown' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `${s.name}.SKILL.md` });
  a.click();
  URL.revokeObjectURL(url);
}

/** Turns a skill on or off for agents. Turning a default back on drops the record if nothing else changed. */
function useSetOn() {
  const { update } = useStore();
  const plugins = usePlugins();
  return (s: Skill, on: boolean) =>
    update((x) => {
      const who = signedInAccount()?.name ?? meOf(x)?.name ?? 'Someone';
      if (on && s.source && !s.changed) return resetSkill(x, s.name);
      return saveSkill(x, plugins, { name: s.name, description: s.description, body: s.body, off: !on }, who);
    });
}

function SkillDiff({
  beforeDesc,
  afterDesc,
  beforeBody,
  afterBody,
  maxHeight = false,
}: {
  beforeDesc: string;
  afterDesc: string;
  beforeBody: string;
  afterBody: string;
  maxHeight?: boolean;
}) {
  const bodyChanged = beforeBody !== afterBody;
  const lines = bodyChanged ? lineDiff(beforeBody, afterBody) : [];
  return (
    <div className="space-y-2">
      {beforeDesc !== afterDesc && (
        <div className="rounded-md border p-3 text-sm">
          <div className="mb-1 text-xs font-medium text-muted-foreground">Description</div>
          {beforeDesc && <div className="text-destructive line-through">{beforeDesc}</div>}
          {afterDesc && <div className="text-[var(--success-strong)]">{afterDesc}</div>}
        </div>
      )}
      {bodyChanged && (
        <pre className={cn('overflow-x-auto rounded-md border font-mono text-xs leading-relaxed', maxHeight && 'max-h-64 overflow-y-auto')}>
          {lines.map((l, i) => (
            <div key={i} className={cn('px-3 whitespace-pre-wrap', l.kind === 'added' && 'bg-[var(--success-soft)] text-[var(--success-strong)]', l.kind === 'removed' && 'bg-destructive/10 text-destructive line-through')}>
              {l.kind === 'added' ? '+ ' : l.kind === 'removed' ? '− ' : '  '}{l.text || ' '}
            </div>
          ))}
        </pre>
      )}
    </div>
  );
}

function ProposalInbox({
  proposals,
  skills,
  canManage,
  onApprove,
  onDismiss,
}: {
  proposals: SkillProposal[];
  skills: Skill[];
  canManage: boolean;
  onApprove: (p: SkillProposal) => void;
  onDismiss: (p: SkillProposal) => void;
}) {
  const plugins = usePlugins();
  if (!proposals.length) return null;
  const defaults = defaultSkills(plugins);

  return (
    <div className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">
          Pending proposals <span className="text-muted-foreground">({proposals.length})</span>
        </div>
        {!canManage && (
          <span className="text-xs text-muted-foreground">Only owners and admins can approve or dismiss proposals.</span>
        )}
      </div>
      <div className="space-y-3">
        {proposals.map((p) => {
          const current = skills.find((s) => s.name === p.name);
          const def = defaults.find((d) => d.name === p.name);
          const badge = p.action === 'reset' ? (def ? 'Reset' : 'Delete') : current ? 'Update' : 'New';
          const badgeTone =
            badge === 'Delete'
              ? 'bg-destructive/10 text-destructive'
              : badge === 'Reset'
                ? 'bg-muted text-muted-foreground'
                : 'bg-primary/10 text-primary';
          const currentHash = current ? skillHash(current) : '';
          const stale = p.baseHash !== undefined && p.baseHash !== currentHash;
          const toggleLabel =
            p.action === 'save' && current
              ? p.off && current.status !== 'off'
                ? 'Turns skill off'
                : !p.off && current.status === 'off'
                  ? 'Turns skill back on'
                  : ''
              : p.action === 'save' && p.off
                ? 'Starts off'
                : '';

          let beforeDesc = current?.description ?? '';
          let afterDesc = p.description;
          let beforeBody = current?.body ?? '';
          let afterBody = p.body;
          if (p.action === 'reset') {
            if (def) {
              beforeDesc = current?.description ?? '';
              afterDesc = def.description;
              beforeBody = current?.body ?? '';
              afterBody = def.body;
            } else {
              beforeDesc = current?.description ?? p.description;
              afterDesc = '';
              beforeBody = current?.body ?? p.body;
              afterBody = '';
            }
          }

          return (
            <div key={p.id} className="space-y-2.5 rounded-lg border bg-background p-3.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium">{p.name}</span>
                    <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', badgeTone)}>{badge}</span>
                    {toggleLabel && (
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{toggleLabel}</span>
                    )}
                  </div>
                  <p className="text-sm">{p.reason}</p>
                  <div className="text-xs text-muted-foreground">
                    Proposed by {p.proposedBy} · {dayLabel(p.proposedAt)}
                  </div>
                </div>
                {canManage && (
                  <div className="flex shrink-0 items-center gap-2">
                    <button type="button" className="btn btn-sm" onClick={() => onDismiss(p)}>
                      <X size={14} /> Dismiss
                    </button>
                    <button type="button" className="btn primary btn-sm" onClick={() => onApprove(p)}>
                      <Check size={14} /> Approve
                    </button>
                  </div>
                )}
              </div>

              {stale && (
                <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                  <TriangleAlert size={14} className="mt-0.5 shrink-0" />
                  <span>The live skill changed after this proposal was filed. Check the diff below before approving.</span>
                </div>
              )}

              <SkillDiff
                beforeDesc={beforeDesc}
                afterDesc={afterDesc}
                beforeBody={beforeBody}
                afterBody={afterBody}
                maxHeight
              />

              {!canManage && (
                <p className="text-xs text-muted-foreground">Waiting for an owner or admin to review and approve.</p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function NewSkillModal({
  existingNames,
  onClose,
  onCreated,
}: {
  existingNames: Set<string>;
  onClose: () => void;
  onCreated: (name: string) => void;
}) {
  const { update } = useStore();
  const plugins = usePlugins();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState('');

  const save = () => {
    const cleanName = name.trim();
    const problem = skillProblem({ name: cleanName, description, body });
    if (problem) return setError(problem);
    if (existingNames.has(cleanName)) {
      return setError(`A skill called "${cleanName}" already exists. Open it from the list to edit it.`);
    }
    try {
      update((x) => {
        const who = signedInAccount()?.name ?? meOf(x)?.name ?? 'Someone';
        return saveSkill(x, plugins, { name: cleanName, description, body }, who);
      });
      onCreated(cleanName);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Modal title="New skill" onClose={onClose} wide>
      <Field label="Name (lowercase letters, numbers, hyphens)">
        <input
          type="text"
          className="w-full rounded-md border bg-background px-3 py-2 font-mono text-sm"
          placeholder="warranty-calls"
          value={name}
          onChange={(e) => { setName(e.target.value); setError(''); }}
          autoFocus
        />
      </Field>
      <Field label="Description (when agents should read this skill)">
        <textarea
          rows={2}
          className="w-full rounded-md border bg-background px-3 py-2 text-sm"
          placeholder="How we handle warranty calls: callback window, triage, and logging."
          value={description}
          onChange={(e) => { setDescription(e.target.value); setError(''); }}
        />
      </Field>
      <Field label="Body (Markdown)">
        <textarea
          rows={14}
          className="w-full rounded-md border bg-background px-3 py-2 font-mono text-xs leading-relaxed"
          placeholder={'# Warranty calls\n\n- Call the customer back within one business day.\n- Log a task on the job.'}
          value={body}
          onChange={(e) => { setBody(e.target.value); setError(''); }}
        />
      </Field>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="row-end">
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" onClick={save}>Create skill</button>
      </div>
    </Modal>
  );
}

/** One skill, read (and edited by owners/admins) in a side panel: rendered, with what the company changed and what you can do. */
function SkillPanel({ s, canManage, onClose }: { s: Skill | null; canManage: boolean; onClose: () => void }) {
  const { update } = useStore();
  const plugins = usePlugins();
  const setOn = useSetOn();
  const [showChanges, setShowChanges] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftDesc, setDraftDesc] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [draftOff, setDraftOff] = useState(false);
  const [editError, setEditError] = useState('');

  useEffect(() => {
    setShowChanges(false);
    setEditing(false);
    setEditError('');
  }, [s?.name]);

  const def = s ? defaultSkills(plugins).find((d) => d.name === s.name) : undefined;
  const changed = !!def && !!s?.changed;

  const startEdit = () => {
    if (!s || !canManage) return;
    setDraftDesc(s.description);
    setDraftBody(s.body);
    setDraftOff(s.status === 'off');
    setEditError('');
    setShowChanges(false);
    setEditing(true);
  };

  const saveEdit = () => {
    if (!s || !canManage) return;
    const problem = skillProblem({ name: s.name, description: draftDesc, body: draftBody });
    if (problem) return setEditError(problem);
    try {
      update((x) => {
        const who = signedInAccount()?.name ?? meOf(x)?.name ?? 'Someone';
        return saveSkill(x, plugins, { name: s.name, description: draftDesc, body: draftBody, off: draftOff }, who);
      });
      setEditing(false);
      setEditError('');
    } catch (e) {
      setEditError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Sheet open={!!s} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full gap-0 sm:max-w-2xl">
        {s && (
          <>
            <div className="space-y-2 border-b p-5 pr-12">
              <div className="flex flex-wrap items-center gap-2">
                <SheetTitle className="font-mono text-base">{s.name}</SheetTitle>
                <StatusBadge s={s} />
              </div>
              <SheetDescription>{s.description}</SheetDescription>
              <div className="text-xs text-muted-foreground">
                {s.sourceName ? `From ${s.sourceName}` : 'Your company'}
                {changedLine(s) && ` · changed ${changedLine(s)}`}
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <label className="mr-2 flex items-center gap-2 text-sm">
                  <Switch
                    checked={editing ? !draftOff : s.status !== 'off'}
                    disabled={!canManage}
                    onCheckedChange={(on) => (editing ? setDraftOff(!on) : setOn(s, on))}
                    aria-label="Agents use this skill"
                  />
                  Agents use it
                </label>
                {!editing && (
                  <button type="button" className="btn btn-sm" onClick={() => download(s)}><Download size={14} /> Download</button>
                )}
                {!editing && changed && (
                  <button type="button" className={cn('btn btn-sm', showChanges && 'bg-muted')} onClick={() => setShowChanges((v) => !v)} aria-pressed={showChanges}>
                    <GitCompare size={14} /> What changed
                  </button>
                )}
                {canManage && !editing && (
                  <button type="button" className="btn btn-sm" onClick={startEdit}><Pencil size={14} /> Edit</button>
                )}
                {canManage && !editing && def && s.status !== 'default' && (
                  <button type="button" className="btn btn-sm" onClick={() => window.confirm(`Go back to ${s.sourceName}'s version of "${s.name}"? Your company's changes are dropped.`) && (update((x) => resetSkill(x, s.name)), onClose())}>
                    <RotateCcw size={14} /> Reset
                  </button>
                )}
                {canManage && !editing && !s.source && (
                  <button type="button" className="btn btn-sm" onClick={() => window.confirm(`Delete the skill "${s.name}"? Agents stop using it.`) && (update((x) => resetSkill(x, s.name)), onClose())}>
                    <Trash2 size={14} /> Delete
                  </button>
                )}
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              {editing && canManage ? (
                <div className="space-y-4">
                  <Field label="Description">
                    <textarea
                      rows={3}
                      className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                      value={draftDesc}
                      onChange={(e) => { setDraftDesc(e.target.value); setEditError(''); }}
                    />
                  </Field>
                  <Field label="Body (Markdown)">
                    <textarea
                      rows={18}
                      className="w-full rounded-md border bg-background px-3 py-2 font-mono text-xs leading-relaxed"
                      value={draftBody}
                      onChange={(e) => { setDraftBody(e.target.value); setEditError(''); }}
                    />
                  </Field>
                  {editError && <p role="alert" className="text-sm text-destructive">{editError}</p>}
                  <div className="row-end">
                    <button type="button" className="btn" onClick={() => { setEditing(false); setEditError(''); }}>Cancel</button>
                    <button type="button" className="btn primary" onClick={saveEdit}>Save changes</button>
                  </div>
                </div>
              ) : showChanges && def ? (
                <div className="space-y-3">
                  <p className="text-xs text-muted-foreground">Compared with {s.sourceName}'s version: <span className="text-[var(--success-strong)]">added</span> and <span className="text-destructive line-through">removed</span> lines.</p>
                  <SkillDiff beforeDesc={def.description} afterDesc={s.description} beforeBody={def.body} afterBody={s.body} />
                </div>
              ) : (
                <Markdown text={s.body} />
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

const ASKS = [
  'Propose a skill for how we handle warranty calls: call back within a day and log a task.',
  'Propose a change to the job-costing skill so you flag any cost code more than 10% over budget.',
  "Propose turning off the bid-leveling skill. We don't put work out to bid.",
];

function Skills() {
  const { db, update } = useStore();
  const plugins = usePlugins();
  const canManage = useIsAdmin();
  const setOn = useSetOn();
  const { copied, copy } = useCopy();
  const skills = companySkills(db, plugins);
  const proposals = db.skillProposals ?? [];
  const [openName, setOpenName] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dragging, setDragging] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const open = skills.find((s) => s.name === openName) ?? null;

  // grouped by where they come from: BuildTrack, each plugin, then the company's own
  const groups: { label: string; items: Skill[] }[] = [];
  for (const s of skills) {
    const label = !s.source ? 'Your company' : s.sourceName ?? 'BuildTrack';
    let g = groups.find((x) => x.label === label);
    if (!g) groups.push((g = { label, items: [] }));
    g.items.push(s);
  }

  const upload = async (files: FileList | File[] | null) => {
    if (!canManage) return;
    const list = [...(files ?? [])];
    if (!list.length) return;
    const done: string[] = [];
    for (const f of list) {
      try {
        if (f.size > 200_000) throw new Error('That file is too big for a skill.');
        const parsed = parseSkillMarkdown(await f.text());
        const problem = skillProblem(parsed);
        if (problem) throw new Error(problem);
        const existing = companySkills(db, plugins).find((s) => s.name === parsed.name);
        if (existing && !window.confirm(!existing.source ? `Replace your skill "${parsed.name}" with this file?` : `"${parsed.name}" is one of ${existing.sourceName}'s skills. Use this file as your company's version? (Reset goes back to theirs.)`)) continue;
        update((x) => {
          const who = signedInAccount()?.name ?? meOf(x)?.name ?? 'Someone';
          return saveSkill(x, plugins, parsed, who);
        });
        done.push(parsed.name);
      } catch (e) {
        setNotice({ kind: 'error', text: `${f.name}: ${(e as Error).message}` });
        return;
      }
    }
    if (done.length) setNotice({ kind: 'ok', text: `Saved ${done.join(', ')}. Every agent in the company gets ${done.length > 1 ? 'them' : 'it'} on its next request.` });
  };

  const approve = (p: SkillProposal) => {
    if (!canManage) return;
    try {
      update((x) => {
        const who = signedInAccount()?.name ?? meOf(x)?.name ?? 'Someone';
        return approveSkillProposal(x, plugins, p.id, who);
      });
      setNotice({
        kind: 'ok',
        text: p.action === 'reset'
          ? `Approved reset for "${p.name}". Every agent gets the update on its next request.`
          : `Approved "${p.name}". Every agent in the company gets it on its next request.`,
      });
    } catch (e) {
      setNotice({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    }
  };

  const dismiss = (p: SkillProposal) => {
    if (!canManage) return;
    update((x) => dismissSkillProposal(x, p.id));
    setNotice({ kind: 'ok', text: `Dismissed proposal for "${p.name}".` });
  };

  return (
    <section
      className={cn('card', dragging && 'ring-2 ring-primary')}
      onDragOver={(e) => { if (canManage && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
      onDrop={(e) => { if (!canManage) return; e.preventDefault(); setDragging(false); void upload(e.dataTransfer.files); }}
    >
      <div className="card-head flex flex-wrap items-center justify-between gap-2">
        <h2>Skills</h2>
        {canManage && (
          <div className="flex items-center gap-2">
            <button type="button" className="btn btn-sm" onClick={() => setCreating(true)}><Plus size={14} /> New skill</button>
            <button type="button" className="btn btn-sm" onClick={() => file.current?.click()}><Upload size={14} /> Upload SKILL.md</button>
            <input ref={file} type="file" accept=".md,text/markdown,text/plain" multiple hidden onChange={(e) => { void upload(e.target.files); e.target.value = ''; }} />
          </div>
        )}
      </div>
      <div className="card-body space-y-4">
        <p className="form-note text-muted-foreground">
          Skills are how your company does things, written down for agents: how you bill, how you level bids, what to flag. Agents read the ones that match a task and can propose changes for an owner or admin to review here. Approved changes reach every agent in the company on its next request.
        </p>
        {!canManage && (
          <p className="form-note">Only owners and admins can edit live skills or approve proposals. You or your agent can still propose changes for review.</p>
        )}

        <ProposalInbox proposals={proposals} skills={skills} canManage={canManage} onApprove={approve} onDismiss={dismiss} />

        <div className="rounded-lg border bg-muted/30 p-3">
          <div className="mb-2 flex items-center gap-2 text-sm font-medium"><Sparkles size={15} /> Ask your agent to propose a skill</div>
          <ul className="space-y-1.5">
            {ASKS.map((a, i) => (
              <li key={i} className="flex items-start gap-2 text-sm">
                <span className="grow text-muted-foreground">“{a}”</span>
                <button type="button" className="btn btn-sm shrink-0" onClick={() => copy(`ask${i}`, a)} aria-label="Copy">{copied === `ask${i}` ? 'Copied' : <Copy size={13} />}</button>
              </li>
            ))}
          </ul>
        </div>

        {notice && <p className={cn('text-sm', notice.kind === 'error' ? 'text-destructive' : 'text-[var(--success-strong)]')} role="status">{notice.text}</p>}

        {groups.map((g) => (
          <div key={g.label}>
            <div className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">{g.label}</div>
            <div className="divide-y overflow-hidden rounded-lg border">
              {g.items.map((s) => (
                <div key={s.name} className={cn('flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-muted/50', s.status === 'off' && 'opacity-60')}>
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpenName(s.name)}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-medium">{s.name}</span>
                      <StatusBadge s={s} />
                      {changedLine(s) && <span className="text-[11px] text-muted-foreground">{changedLine(s)}</span>}
                    </div>
                    <div className="mt-0.5 line-clamp-1 text-sm text-muted-foreground">{s.description}</div>
                  </button>
                  <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden />
                  <Switch checked={s.status !== 'off'} disabled={!canManage} onCheckedChange={(on) => setOn(s, on)} aria-label={`Agents use ${s.name}`} />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <SkillPanel s={open} canManage={canManage} onClose={() => setOpenName(null)} />
      {creating && canManage && (
        <NewSkillModal
          existingNames={new Set(skills.map((s) => s.name))}
          onClose={() => setCreating(false)}
          onCreated={(name) => {
            setNotice({ kind: 'ok', text: `Created "${name}". Every agent in the company gets it on its next request.` });
            setOpenName(name);
          }}
        />
      )}
    </section>
  );
}

export function AgentSettings() {
  return (
    <>
      <Connect />
      {cloud && <Connected />}
      <Skills />
    </>
  );
}
