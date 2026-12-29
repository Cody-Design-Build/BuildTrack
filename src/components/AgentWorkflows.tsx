import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import type { ToolRequest } from '../nativeWorkspace';
import type { Session } from './SessionRail';
import { SkillAdmin } from './SkillAdmin';

export type Recipe = {
  title: string;
  prompt: string;
  description?: string;
  inputs?: string[];
  skill?: string;
  review?: string;
  completion?: string;
  favorite?: boolean;
  source?: string;
  id?: string;
  revision?: number;
  companyRevision?: number;
  requires?: string[];
  context?: string[];
};
export type Library = {
  skills?: { id: string; title: string }[];
  workflows?: Recipe[];
  personal?: Recipe[];
  skillDiscovery?: boolean;
};
type Props = {
  library: Library;
  request: ToolRequest;
  sessions: Session[];
  current?: Session;
  busy: boolean;
  start: (item: Recipe, text: string) => void;
  select: (id: string) => void;
  propose: () => void;
  refresh: () => void;
};
type Decision = { id: string; title: string; feedback: string; status: string };
type Copy = { sender: string; workflow: Recipe };
export function AgentWorkflows({
  library,
  request,
  sessions,
  current,
  busy,
  start,
  select,
  propose,
  refresh,
}: Props) {
  const [open, setOpen] = useState(false);
  const [editing, edit] = useState<Recipe>();
  const [running, run] = useState<Recipe>();
  const [query, search] = useState('');
  const [admin, manage] = useState(false);
  const [settings, configure] = useState(false);
  const [pending, wait] = useState(false);
  const [notice, report] = useState('');
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [copies, setCopies] = useState<Copy[]>([]);
  const [proposal, setProposal] = useState<string>();
  const [code, setCode] = useState('');
  const { personal = [], workflows = [], skills = [] } = library;
  useEffect(() => {
    if (!open) return;
    let active = true;
    request<{ manageCatalog: boolean }>('auth/me')
      .then((me) => {
        if (active) manage(me.manageCatalog);
      })
      .catch(() => {
        if (active) manage(false);
      });
    request<Decision[]>('api/reviews')
      .then((rows) => {
        if (active) setDecisions(rows);
      })
      .catch(() => {
        if (active) report('Review history unavailable.');
      });
    request<Copy[]>('api/copies')
      .then((rows) => {
        if (active) setCopies(rows);
      })
      .catch(() => {
        if (active) report('Shared copies unavailable.');
      });
    return () => {
      active = false;
    };
  }, [open]);
  function back() {
    edit(undefined);
    run(undefined);
    configure(false);
    setProposal(undefined);
    report('');
    setCode('');
  }
  function close() {
    if (!pending) {
      if ((editing || settings) && !confirm('Close this editor? Unsaved changes will be lost.')) return;
      back();
      setOpen(false);
      search('');
      manage(false);
      setCopies([]);
      setDecisions([]);
    }
  }
  async function perform(fn: () => Promise<void>) {
    wait(true);
    report('');
    try {
      await fn();
    } catch (e) {
      report(e instanceof Error ? e.message : 'Unable to save changes.');
    } finally {
      wait(false);
    }
  }
  function launch(item: Recipe, values: string[]) {
    const text = [
      item.prompt,
      item.review && 'Review: ' + item.review,
      item.completion && 'Done when: ' + item.completion,
    ]
      .filter(Boolean)
      .join('\n');
    const lines = values.flatMap((v, i) => (v.trim() ? [item.inputs?.[i] + ': ' + v.trim()] : []));
    start(item, [text, lines.join('\n')].filter(Boolean).join('\n\n'));
    close();
  }
  async function save(mode: string) {
    if (!editing) return;
    if (mode === 'save') {
      await request('api/workflows', { ...editing, action: 'save', proposal });
      refresh();
      back();
      report('Saved privately.');
      return;
    }
    const { title, description, prompt, inputs, skill } = editing;
    const workflow = { title, description, prompt, inputs, skill };
    if (mode === 'share' && !code.trim()) throw Error('Enter your coworker’s invitation code.');
    const target =
      mode === 'share' ? 'the holder of invitation ' + code.trim() : 'company reviewers for possible publication';
    if (
      !confirm(
        'Send only these fields to ' +
          target +
          '? Remove private details first.\n' +
          JSON.stringify(workflow, null, 2),
      )
    )
      return;
    if (mode === 'share') await request('api/copies', { code: code.trim(), workflow });
    else await request('api/reviews', workflow);
    report(mode === 'share' ? 'Copy shared.' : 'Submitted for review.');
  }
  const blocked = busy || pending;
  const blank = { title: '', prompt: '' };
  return (
    <Dialog open={open} onOpenChange={(v) => (v ? setOpen(true) : close())}>
      <button type="button" className="h-8 rounded-md px-2 text-xs font-medium hover:bg-muted" disabled={busy} onClick={() => setOpen(true)}>
        Workflows{current?.proposal ? ' · Proposal' : ''}
      </button>
      <DialogContent
        onInteractOutside={(e) => {
          if (editing || settings || running) e.preventDefault();
        }}
        aria-describedby={undefined}
        className="max-h-[85dvh] overflow-auto sm:max-w-2xl"
      >
        <DialogTitle>
          {settings ? 'Skills and workflows' : editing ? 'Edit workflow' : running?.title || 'Workflows'}
        </DialogTitle>
        {notice && <p role="status">{notice}</p>}
        {settings ? (
          <SkillAdmin request={request} back={back} />
        ) : running ? (
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.stopPropagation();
              e.preventDefault();
              launch(running, Array.from(new FormData(e.currentTarget).values(), String));
            }}
          >
            {running.inputs?.map((label, i) => (
              <label key={i}>
                {label}
                <input className="block w-full rounded-md border p-2" name={String(i)} maxLength={500} />
              </label>
            ))}
            <button className="btn primary" disabled={blocked}>
              Insert into new session
            </button>
          </form>
        ) : editing ? (
          <fieldset disabled={blocked} className="grid gap-3">
            {(['title', 'description', 'prompt', 'review', 'completion'] as const).map((k) => (
              <label key={k} className="capitalize">
                {k}
                <textarea
                  rows={k === 'prompt' ? 6 : 1}
                  className="block w-full rounded-md border p-2 normal-case"
                  value={editing[k] || ''}
                  onChange={(e) => edit({ ...editing, [k]: e.target.value })}
                />
              </label>
            ))}
            <label>
              Inputs, one per line
              <textarea
                className="block w-full rounded-md border p-2"
                value={editing.inputs?.join('\n') || ''}
                onChange={(e) => edit({ ...editing, inputs: e.target.value ? e.target.value.split('\n') : [] })}
              />
            </label>
            <label>
              Skill{' '}
              <select value={editing.skill || ''} onChange={(e) => edit({ ...editing, skill: e.target.value })}>
                <option value="">Automatic</option>
                {skills.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                checked={!!editing.favorite}
                onChange={(e) => edit({ ...editing, favorite: e.target.checked })}
              />{' '}
              Favorite
            </label>
            <button className="btn primary" onClick={() => perform(() => save('save'))}>
              Save privately
            </button>
            <button className="btn" onClick={() => perform(() => save('review'))}>
              Submit for review
            </button>
            <input
              aria-label="Invitation code"
              placeholder="Coworker’s invitation code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
            <button className="btn" onClick={() => perform(() => save('share'))}>
              Share a copy
            </button>
            {editing.revision && !proposal && (
              <button
                className="btn"
                onClick={() => {
                  if (confirm('Delete this private workflow?'))
                    void perform(async () => {
                      await request('api/workflows', {
                        action: 'delete',
                        id: editing.id,
                        revision: editing.revision,
                      });
                      refresh();
                      back();
                    });
                }}
              >
                Delete
              </button>
            )}
          </fieldset>
        ) : (
          <fieldset disabled={blocked} className="grid min-w-0 gap-3">
            <div className="flex flex-wrap gap-2">
              <button className="btn" onClick={() => edit(blank)}>
                New workflow
              </button>
              {current && (
                <button
                  className="btn"
                  disabled={current.running}
                  onClick={() => {
                    propose();
                    close();
                  }}
                >
                  From conversation
                </button>
              )}
              {current?.proposal && (
                <button
                  className="btn"
                  onClick={() => {
                    setProposal(current.id);
                    edit(current.proposal);
                  }}
                >
                  Review proposal
                </button>
              )}
              {admin && (
                <button className="btn" onClick={() => configure(true)}>
                  Manage skills
                </button>
              )}
            </div>
            <input
              type="search"
              placeholder="Find a workflow"
              value={query}
              onChange={(e) => search(e.target.value)}
              className="rounded-md border p-2"
            />
            {[...personal.filter((w) => w.favorite), ...personal.filter((w) => !w.favorite), ...workflows]
              .filter((w) =>
                [w.title, w.prompt, w.description].join(' ').toLowerCase().includes(query.toLowerCase()),
              )
              .map((w) => {
                const source = [...personal, ...workflows].find((item) => item.id === w.source?.split('@')[0]);
                return (
                  <section key={w.id || w.title} className="space-y-2 border-b pb-3">
                    <h3 className="font-medium">
                      {w.title} · {w.favorite ? 'Favorite' : w.revision ? 'Private' : 'Company'}
                    </h3>
                    <p className="break-words text-muted-foreground">{w.description || w.prompt.slice(0, 140)}</p>
                    {source && w.source !== source.id + '@' + (source.revision ?? source.companyRevision) && (
                      <p>Source updated. Your copy is unchanged.</p>
                    )}
                    {w.context && <p>Link a job before sending.</p>}
                    {w.requires && <p>Requires live BuildTrack access.</p>}
                    <div className="flex gap-2">
                      <button
                        className="btn"
                        disabled={!!w.skill && !skills.some((s) => s.id === w.skill)}
                        onClick={() => (w.inputs?.length ? run(w) : launch(w, []))}
                      >
                        Start
                      </button>
                      {!!w.revision && (
                        <button className="btn" onClick={() => edit(w)}>
                          Edit
                        </button>
                      )}
                      {!w.requires && !w.context && (
                        <button
                          className="btn"
                          onClick={() =>
                            edit({
                              ...w,
                              id: undefined,
                              revision: undefined,
                              source: w.id + '@' + (w.revision ?? w.companyRevision),
                            })
                          }
                        >
                          Make a copy
                        </button>
                      )}
                    </div>
                  </section>
                );
              })}
            {copies.map((c) => (
              <button key={c.sender} className="btn" onClick={() => edit(c.workflow)}>
                Review copy from {c.sender}
              </button>
            ))}
            <button
              className="btn"
              onClick={() =>
                perform(async () => {
                  const invite = await request<{ code: string }>('api/invite', {});
                  report('Receive a copy using this code within 15 minutes: ' + invite.code);
                })
              }
            >
              Create invitation code
            </button>
            {decisions.map((d) => (
              <p key={d.id}>
                {d.title} · {d.status} {d.feedback}
              </p>
            ))}
            <h3>Run history</h3>
            {sessions.map(
              (s) =>
                s.workflowRun && (
                  <button
                    className="btn"
                    key={s.id}
                    onClick={() => {
                      select(s.id);
                      close();
                    }}
                  >
                    {s.workflowRun.title} · v{s.workflowRun.revision} · {s.workflowRun.outcome} ·{' '}
                    {new Date(s.workflowRun.started).toLocaleDateString()}
                  </button>
                ),
            )}
          </fieldset>
        )}
        {(running || editing) && (
          <button
            className="btn"
            disabled={pending}
            onClick={() => {
              if (!editing || confirm('Discard unsaved workflow changes?')) back();
            }}
          >
            Back
          </button>
        )}
      </DialogContent>
    </Dialog>
  );
}
