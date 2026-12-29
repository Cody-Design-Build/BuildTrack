import { useEffect, useState } from 'react';
import type { ToolRequest } from '../nativeWorkspace';
import type { Recipe } from './AgentWorkflows';

type Draft = { id: string; revision: number; markdown: string };
type Inventory = {
  release: { head: string; enabled: boolean; history: { revision: string; summary: string; time: number }[] };
  skills: { id: string; title: string; source: string; dependencies: string[]; instructions: string }[];
  drafts: Pick<Draft, 'id' | 'revision'>[];
  reviews: { id: string; workflow: Recipe }[];
  excluded: unknown;
  workflows: Recipe[];
  revision: string;
};
type Probe = { guidance: string; overlap: string[]; head: string; revision: number };

async function importFile(files: File[], request: ToolRequest) {
  if (files.length === 1 && /\.zip$/i.test(files[0].name)) {
    if (files[0].size > 262144) throw Error('ZIP must be at most 256 KiB.');
    const bytes = new Uint8Array(await files[0].arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return (await request<{ markdown: string }>('api/admin/drafts/stage', { archive: btoa(binary) })).markdown;
  }
  const entries = files.filter((f) => f.name === 'SKILL.md');
  const folder = !!files[0]?.webkitRelativePath;
  if (
    !files.length ||
    files.length > 64 ||
    files.reduce((n, f) => n + f.size, 0) > 524288 ||
    files.some((f) => f.size > 65536 || !/\.md$/i.test(f.name)) ||
    (folder && entries.length !== 1)
  )
    throw Error('Choose Markdown up to 64 KiB or a Markdown folder with one SKILL.md.');
  return new TextDecoder('utf-8', { fatal: true }).decode(await (folder ? entries[0] : files[0]).arrayBuffer());
}

export function SkillAdmin({ request, back }: { request: ToolRequest; back: () => void }) {
  const [data, setData] = useState<Inventory>();
  const [draft, setDraft] = useState<Draft>();
  const [probe, tested] = useState<Probe>();
  const [saved, setSaved] = useState('');
  const [status, report] = useState('');
  const [pending, wait] = useState(false);
  const [query, search] = useState('');
  async function load() {
    setData(await request<Inventory>('api/admin/catalog'));
  }
  useEffect(() => {
    void load().catch(() => report('Catalog unavailable. Check access.'));
  }, []);
  function edit(next?: Draft) {
    setDraft(next);
    tested(undefined);
  }
  async function act(task: () => Promise<void>) {
    wait(true);
    report('');
    try {
      await task();
    } catch (e) {
      report(e instanceof Error ? e.message : 'Check access and reopen the catalog.');
    } finally {
      wait(false);
    }
  }
  const head = data?.release.head;
  function change(action: 'disable' | 'restore' | 'publish', id: string) {
    if (!confirm(action + ' ' + id + ' for the whole company?')) return;
    void act(async () => {
      await request(`api/admin/drafts/${action}`, { id, head, revision: draft?.revision });
      edit();
      await load();
      report('Company release updated.');
    });
  }
  function read(id: string, version: number, latest = version) {
    return act(async () => {
      const row = await request<Draft>(`api/admin/drafts/${id}/${version}`);
      edit({ ...row, revision: latest });
      setSaved(version === latest ? row.markdown : '');
    });
  }
  function discard() {
    return !draft || draft.markdown === saved || confirm('Discard unsaved changes?');
  }
  function stage(files: File[]) {
    if (draft && files.length && discard())
      void act(async () => edit({ ...draft, markdown: await importFile(files, request) }));
  }
  return (
    <fieldset disabled={pending} className="grid min-w-0 gap-3 text-sm">
      {status && <p role="alert">{status}</p>}
      {data &&
        (draft ? (
          <>
            <label>
              Skill ID
              <input
                className="block w-full rounded border p-2"
                disabled={!!draft.revision}
                value={draft.id}
                onChange={(e) => edit({ ...draft, id: e.target.value })}
              />
            </label>
            <label>
              Private Markdown · revision {draft.revision}
              <textarea
                className="block w-full rounded border p-2 font-mono"
                rows={12}
                value={draft.markdown}
                onChange={(e) => edit({ ...draft, markdown: e.target.value })}
              />
            </label>
            <details>
              <summary>Preview as plain text</summary>
              <pre className="whitespace-pre-wrap break-all">{draft.markdown}</pre>
            </details>
            <label>
              Import Markdown or ZIP
              <input
                className="block"
                type="file"
                accept=".md,.zip"
                onChange={(e) => stage(Array.from(e.target.files || []))}
              />
            </label>
            <label>
              Import folder
              <input
                className="block"
                type="file"
                ref={(el) => {
                  el?.setAttribute('webkitdirectory', '');
                }}
                onChange={(e) => stage(Array.from(e.target.files || []))}
              />
            </label>
            {data.release.enabled && (
              <button
                className="btn"
                onClick={() => {
                  const revision = prompt('Full commit SHA from the approved company repository');
                  if (revision && discard())
                    void act(async () => {
                      const result = await request<{ diff: string; markdown: string }>('api/admin/drafts/stage', {
                        id: draft.id,
                        revision,
                      });
                      if (confirm((result.diff || 'No changes') + '\nReplace the editor contents?'))
                        edit({ ...draft, markdown: result.markdown });
                    });
                }}
              >
                Compare upstream revision
              </button>
            )}
            {draft.revision > 1 && (
              <button
                className="btn"
                onClick={() => {
                  const v = Number(prompt('Revision to load (1–' + draft.revision + ')'));
                  if (Number.isInteger(v) && v >= 1 && v <= draft.revision && discard())
                    void read(draft.id, v, draft.revision);
                }}
              >
                Load earlier revision
              </button>
            )}
            <button
              className="btn"
              onClick={() =>
                act(async () => {
                  const result = await request<Pick<Draft, 'id' | 'revision'>>('api/admin/drafts', draft);
                  edit({ ...draft, ...result });
                  setSaved(draft.markdown);
                  report('Private draft saved.');
                  await load();
                })
              }
            >
              Save private draft
            </button>
            {data.release.enabled && !!draft.revision && draft.markdown === saved && (
              <button
                className="btn"
                onClick={() =>
                  act(async () => {
                    tested(
                      await request<Probe>('api/admin/drafts/test', { id: draft.id, revision: draft.revision }),
                    );
                  })
                }
              >
                Test saved draft
              </button>
            )}
            {probe && (
              <>
                <p>Overlap: {probe.overlap.join(', ') || 'None'}</p>
                <pre className="whitespace-pre-wrap break-all">{probe.guidance}</pre>
                <button
                  disabled={probe.head !== head || probe.revision !== draft.revision}
                  className="btn"
                  onClick={() => change('publish', draft.id)}
                >
                  Publish tested revision
                </button>
              </>
            )}
          </>
        ) : (
          <>
            <p>Company catalog · {data.revision}</p>
            <button
              className="btn"
              onClick={() => {
                edit({ id: '', markdown: '', revision: 0 });
                setSaved('');
              }}
            >
              New private draft
            </button>
            {data.drafts.map((d) => (
              <button key={d.id} className="btn" onClick={() => read(d.id, d.revision)}>
                {d.id} · v{d.revision}
              </button>
            ))}
            {data.reviews.map((r) => (
              <section key={r.id}>
                <pre className="whitespace-pre-wrap break-all">{JSON.stringify(r.workflow, null, 2)}</pre>
                {(['approve', 'decline'] as const).map((action) => (
                  <button
                    key={action}
                    disabled={action === 'approve' && !data.release.enabled}
                    className="btn"
                    onClick={() => {
                      const feedback = prompt(
                        action === 'approve'
                          ? 'Approve for the whole company? Optional feedback'
                          : 'Decline? Optional feedback',
                      );
                      if (feedback !== null)
                        void act(async () => {
                          await request('api/admin/reviews', { action, id: r.id, head, feedback });
                          await load();
                        });
                    }}
                  >
                    {action}
                  </button>
                ))}
              </section>
            ))}
            <input
              type="search"
              placeholder="Find skills"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {data.skills
              .filter((s) => [s.id, s.title, s.instructions].join(' ').toLowerCase().includes(query.toLowerCase()))
              .map((s) => (
                <details key={s.id}>
                  <summary>
                    {s.title} · {s.id}
                  </summary>
                  <p>Dependencies: {s.dependencies.join(', ') || 'None'}</p>
                  <pre className="whitespace-pre-wrap break-all">{s.instructions}</pre>
                  <button
                    className="btn"
                    onClick={() => {
                      const d = data.drafts.find((d) => d.id === s.id);
                      if (d) void read(d.id, d.revision);
                      else {
                        edit({ id: s.id, markdown: s.source, revision: 0 });
                        setSaved('');
                      }
                    }}
                  >
                    Edit private draft
                  </button>
                  {data.release.enabled && (
                    <button className="btn" onClick={() => change('disable', s.id)}>
                      Disable company skill
                    </button>
                  )}
                </details>
              ))}
            <details>
              <summary>Workflows and exclusions</summary>
              <pre className="whitespace-pre-wrap break-all">
                {JSON.stringify({ workflows: data.workflows, excluded: data.excluded }, null, 2)}
              </pre>
            </details>
            <details>
              <summary>Release history</summary>
              {data.release.history.map((h) => (
                <div key={h.revision}>
                  {h.summary} · {h.revision.slice(0, 10)}{' '}
                  <button
                    className="btn"
                    disabled={h.revision === head}
                    onClick={() => change('restore', h.revision)}
                  >
                    Restore
                  </button>
                </div>
              ))}
            </details>
          </>
        ))}
      <button
        className="btn"
        onClick={() => {
          if (!discard()) return;
          if (draft) {
            edit();
            report('');
          } else back();
        }}
      >
        Back
      </button>
    </fieldset>
  );
}
