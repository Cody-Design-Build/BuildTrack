import { useSettingsDetail } from '../components/SettingsContext';
import { useWorkspaceStartup } from '../components/NativeAgent';
import { useEffect, useState } from 'react';
import { hostedAgent, openAgentSettings, type ToolRequest } from '../nativeWorkspace';
import { SkillAdmin } from '../components/SkillAdmin';
import { SettingsCard } from './SettingsCard';

type Personal = { id: string; markdown: string; proposal?: string; workflow?: boolean; enabled: boolean; revision: number };
type Company = {
  id: string;
  title: string;
  description: string;
  markdown: string;
  workflow?: boolean;
  active: boolean;
  audience: string;
  mine: boolean;
  revision: number;
};
type Library = { admin: boolean; company: Company[]; personal: Personal[] };
const audiences = {
  off: 'Off',
  tester: 'Only me · test',
  admins: 'Admins only',
  everyone: 'Everyone',
  optional: 'Optional for everyone',
};

function displayAudience(skill: Company) {
  if (skill.audience === 'tester' && !skill.mine) return 'other';
  if (skill.workflow && skill.audience === 'optional') return 'everyone';
  return skill.audience;
}

export function SkillSettings() {
  const startup = useWorkspaceStartup();
  const [library, setLibrary] = useState<Library>();
  const [client, setClient] = useState<ToolRequest>();
  const [draft, setDraft] = useState<Personal>();
  const [editing, edit] = useState(false);
  useSettingsDetail(draft && { label: draft.id || 'New personal skill',
    target: { id: draft.id, revision: draft.revision, mode: 'edit' } });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!hostedAgent || startup !== 'ready') return;
    setError('');
    let live = true;
    void openAgentSettings<Library>('api/skills', () => live).then(({ data, request }) => {
      if (live) {
        setClient(() => request);
        setLibrary(data);
      }
    }).catch(() => {
      if (live) setError('Skills unavailable. Check workspace access and reload.');
    });
    return () => {
      live = false;
    };
  }, [startup]);
  async function save(body?: object) {
    if (!client) return;
    setBusy(true);
    setError('');
    try {
      setLibrary(await client<Library>('api/skills', body));
      setDraft(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save. Reload and try again.');
    } finally {
      setBusy(false);
    }
  }
  if (hostedAgent && startup !== 'ready')
    return (
      <SettingsCard title="Skills">
        {startup === 'failed' ? <p role="alert">Skills unavailable. Check workspace access and reload.</p> : <p>Loading skills…</p>}
      </SettingsCard>
    );
  if (!hostedAgent)
    return (
      <SettingsCard title="Skills">
        <p>Skills require a hosted Agent workspace.</p>
      </SettingsCard>
    );
  return (
    <div data-agent-ui className="space-y-4">
      {error && (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
      {!library && !error && <p>Loading skills…</p>}
      {library &&
        client &&
        (editing ? (
          <SettingsCard title="Company drafts and releases">
            <SkillAdmin
              request={client}
              back={() => {
                edit(false);
                void save();
              }}
            />
          </SettingsCard>
        ) : (
          <>
            <SettingsCard
              title="Company skills"
              note="Required knowledge applies automatically. Start a workflow from the Workflows button in Agent chat."
            >
              {library.admin && (
                <button className="btn btn-sm mb-3" disabled={busy || !!draft} onClick={() => edit(true)}>
                  Edit skills and review Agent drafts
                </button>
              )}
              {!library.company.length && <p className="text-sm">No company skills available.</p>}
              {library.company.map((s) => (
                <div className="flex flex-wrap items-start gap-3 border-t py-3" key={s.id}>
                  <details className="min-w-0 flex-1 basis-56">
                    <summary className="cursor-pointer font-medium">
                      {s.title}
                      <span className="ml-2 text-xs text-muted-foreground">{s.workflow ? 'Workflow' : 'Knowledge'}</span>
                    </summary>
                    <p className="my-2 text-sm text-muted-foreground">{s.description}</p>
                    <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-3 text-xs">
                      {s.markdown}
                    </pre>
                  </details>
                  {library.admin ? (
                    <select
                      aria-label={s.title + ' access'}
                      className="rounded border bg-background p-2 text-sm"
                      disabled={busy || !!draft}
                      value={displayAudience(s)}
                      onChange={(e) => {
                        const audience = e.target.value;
                        if (
                          confirm(
                            'Change ' + s.title + ' to ' + audiences[audience as keyof typeof audiences] + '?',
                          )
                        )
                          void save({ kind: 'company', id: s.id, revision: s.revision, audience });
                      }}
                    >
                      {s.audience === 'tester' && !s.mine && (
                        <option value="other" disabled>
                          Another admin testing
                        </option>
                      )}
                      {Object.entries(audiences)
                        .filter(([key]) => key !== 'optional' || displayAudience(s) === 'optional')
                        .map(([key, value]) => (
                          <option key={key} value={key}>
                            {value}
                          </option>
                        ))}
                    </select>
                  ) : (
                    <span className="text-sm">{s.workflow ? 'On demand' : s.audience === 'optional' ? 'Optional' : 'Required'}</span>
                  )}
                  {library.admin && !s.active && s.audience !== 'off' && (
                    <span className="basis-full text-xs">
                      Unavailable to you. Check the audience and dependencies.
                    </span>
                  )}
                </div>
              ))}
            </SettingsCard>
            <SettingsCard
              title="Personal skills"
              note="Only you can use these instructions. Enable a skill to make it available in chat. Company rules still apply."
            >
              {draft ? (
                <form
                  className="grid gap-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void save({ ...draft, kind: 'personal' });
                  }}
                >
                  <label>
                    Skill ID
                    <input
                      required
                      className="block w-full rounded border bg-background p-2"
                      disabled={!!draft.revision}
                      pattern="[a-z0-9]+(-[a-z0-9]+)*"
                      maxLength={48}
                      placeholder="weekly-summary"
                      value={draft.id}
                      onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                    />
                  </label>
                  {draft.proposal && (
                    <details open>
                      <summary>Agent proposal</summary>
                      <pre className="whitespace-pre-wrap break-words text-sm">{draft.proposal}</pre>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setDraft({ ...draft, markdown: draft.proposal!, proposal: undefined })}
                      >
                        Use proposal
                      </button>
                    </details>
                  )}
                  <label>
                    Instructions
                    <textarea
                      className="block w-full rounded border bg-background p-2"
                      rows={10}
                      required
                      value={draft.markdown}
                      onChange={(e) => setDraft({ ...draft, markdown: e.target.value })}
                    />
                  </label>
                  <label>
                    Skill type
                    <select
                      className="block w-full rounded border bg-background p-2"
                      value={draft.workflow ? 'workflow' : 'knowledge'}
                      onChange={(e) => setDraft({ ...draft, workflow: e.target.value === 'workflow' })}
                    >
                      <option value="knowledge">Knowledge</option>
                      <option value="workflow">Workflow</option>
                    </select>
                  </label>
                  {draft.workflow && (
                    <p className="text-sm text-muted-foreground">
                      Enable this skill to start it from Workflows in Agent chat. Only you can see it.
                    </p>
                  )}
                  <label>
                    <input
                      type="checkbox"
                      checked={draft.enabled}
                      onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                    />{' '}
                    Enabled
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button className="btn" disabled={busy}>
                      {draft.proposal ? 'Save and dismiss proposal' : 'Save skill'}
                    </button>
                    <button type="button" className="btn" disabled={busy} onClick={() => setDraft(undefined)}>
                      Cancel
                    </button>
                    {!!draft.revision && (
                      <button
                        type="button"
                        disabled={busy}
                        className="btn"
                        onClick={() => {
                          if (confirm('Delete this personal skill?'))
                            void save({ ...draft, kind: 'personal', remove: true });
                        }}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </form>
              ) : (
                <>
                  <button
                    className="btn btn-sm mb-3"
                    disabled={busy}
                    onClick={() => setDraft({ id: '', markdown: '', revision: 0, enabled: true })}
                  >
                    New personal skill
                  </button>
                  {library.personal.map((s) => (
                    <div key={s.id} className="flex items-center justify-between gap-2 border-t py-3">
                      <button
                        className="break-all text-left underline"
                        disabled={busy}
                        onClick={() => setDraft(s)}
                      >
                        {s.id}
                        <span className="ml-2 text-xs text-muted-foreground">{s.workflow ? 'Workflow' : 'Knowledge'}</span>
                        {s.proposal ? ' · Review proposal' : ''}
                      </button>
                      <button
                        className="btn btn-sm"
                        disabled={busy || !s.markdown}
                        onClick={() =>
                          void save({ ...s, kind: 'personal', keepProposal: true, enabled: !s.enabled })
                        }
                      >
                        {s.enabled ? 'Turn off' : 'Turn on'}
                      </button>
                    </div>
                  ))}
                </>
              )}
            </SettingsCard>
          </>
        ))}
    </div>
  );
}
