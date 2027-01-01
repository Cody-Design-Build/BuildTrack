import { useState } from 'react';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { CompositionEditor } from '../../components/CompositionEditor';
import { Modal } from '../../components/Page';
import { Button } from '../../components/ui/button';
import type { Block, SurfacePage } from '../../surface';

const field = 'min-w-0 rounded-md border bg-background px-2 py-1.5 text-sm';
const sources = { jobs: 'Active jobs', tasks: 'Open tasks', overdue: 'Overdue', lookahead: 'Next 14 days' } as const;

export function ViewEditor({
  page,
  close,
  save,
}: {
  page: SurfacePage;
  close: () => void;
  save: (next: SurfacePage) => void;
}) {
  const [draft, setDraft] = useState(page);
  const [error, setError] = useState('');
  const { blocks, view, composition } = draft;
  const update = (patch: Partial<SurfacePage>) => setDraft({ ...draft, ...patch });
  function replace(i: number, block: Block) {
    update({ blocks: blocks.map((b, j) => (i === j ? block : b)) });
  }
  function move(i: number, by: number) {
    const next = [...blocks];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    update({ blocks: next });
  }
  return (
    <Modal title="Edit view" wide onClose={close}>
      <div className="grid min-w-0 gap-4 text-sm" data-unsaved={draft !== page}>
        <label className="grid gap-1">
          View name
          <input
            className={field}
            value={draft.title}
            maxLength={80}
            onChange={(e) => update({ title: e.target.value })}
          />
        </label>
        {composition ? (
          <CompositionEditor value={composition} onChange={(composition) => update({ composition })} />
        ) : view?.source === 'custom' ? (
          <p>Everyone who can open this surface can see its title. Collection records require separate access. Search terms stay local.</p>
        ) : view ? (
          <>
            <label className="grid gap-1">
              Search filter
              <input
                className={field}
                maxLength={160}
                value={view.search ?? ''}
                onChange={(e) => update({ view: { ...view, search: e.target.value || undefined } })}
              />
            </label>
            <label className="grid gap-1">
              Status or type
              <input
                className={field}
                maxLength={160}
                value={view.status ?? ''}
                onChange={(e) => update({ view: { ...view, status: e.target.value || undefined } })}
              />
            </label>
            <label className="grid gap-1">
              Group by
              <select
                className={field}
                aria-label="Group by"
                value={view.groupBy ?? ''}
                onChange={(e) => {
                  if (e.target.value === 'job' && (view.source === 'tasks' || view.source === 'procurement'))
                    update({ view: { ...view, groupBy: 'job' } });
                  else update({ view: { ...view, groupBy: e.target.value === 'status' ? 'status' : undefined } });
                }}
              >
                <option value="">None</option>
                <option value="status">Status</option>
                {(view.source === 'tasks' || view.source === 'procurement') && <option value="job">Job</option>}
              </select>
            </label>
            {view.source === 'tasks' && (
              <>
                <label>
                  {' '}
                  <input
                    type="checkbox"
                    checked={!!view.assignedTo}
                    onChange={(e) => update({ view: { ...view, assignedTo: e.target.checked ? 'me' : undefined } })}
                  />{' '}
                  My tasks
                </label>
                <label className="grid gap-1">
                  Due date
                  <select
                    className={field}
                    aria-label="Due date"
                    value={view.due ?? ''}
                    onChange={(e) => {
                      const due = e.target.value;
                      update({
                        view: {
                          ...view,
                          due: due === 'today' || due === 'overdue' || due === 'lookahead' ? due : undefined,
                        },
                      });
                    }}
                  >
                    <option value="">Any date</option>
                    <option value="today">Today</option>
                    <option value="overdue">Overdue</option>
                    <option value="lookahead">Next 14 days</option>
                  </select>
                </label>
              </>
            )}
          </>
        ) : (
          <>
            <ol className="grid gap-2">
              {blocks.map((b, i) => (
                <li key={i} className="flex flex-wrap items-center gap-1 rounded-md border p-2">
                  {b.kind === 'text' ? (
                    <textarea
                      aria-label={`Block ${i + 1} text`}
                      className={field + ' flex-1'}
                      value={b.text}
                      maxLength={2000}
                      onChange={(e) => replace(i, { ...b, text: e.target.value })}
                    />
                  ) : (
                    <input
                      aria-label={`Block ${i + 1} title`}
                      className={field + ' flex-1 basis-40'}
                      value={b.title}
                      maxLength={80}
                      onChange={(e) => replace(i, { ...b, title: e.target.value })}
                    />
                  )}
                  {'source' in b && (
                    <>
                      <select
                        aria-label={`Block ${i + 1} display`}
                        className={field}
                        value={b.kind}
                        onChange={(e) => replace(i, { ...b, kind: e.target.value === 'table' ? 'table' : 'card' })}
                      >
                        <option value="card">Count</option>
                        <option value="table">Table</option>
                      </select>
                      <select
                        aria-label={`Block ${i + 1} data`}
                        className={field}
                        value={b.source}
                        onChange={(e) => replace(i, { ...b, source: e.target.value as keyof typeof sources })}
                      >
                        {Object.entries(sources).map(([id, name]) => (
                          <option key={id} value={id}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </>
                  )}
                  {b.kind === 'link' && (
                    <select
                      aria-label={`Block ${i + 1} destination`}
                      className={field}
                      value={b.to}
                      onChange={(e) => replace(i, { ...b, to: e.target.value as typeof b.to })}
                    >
                      <option value="/jobs">Jobs</option>
                      <option value="/tasks">Tasks</option>
                      <option value="/schedule">Schedule</option>
                    </select>
                  )}
                  <div className="flex">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Move block ${i + 1} up`}
                      disabled={!i}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Move block ${i + 1} down`}
                      disabled={i === blocks.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove block ${i + 1}`}
                      onClick={() => update({ blocks: blocks.filter((_, j) => i !== j) })}
                    >
                      <X />
                    </Button>
                  </div>
                </li>
              ))}
            </ol>
            {blocks.length < 20 && (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  onClick={() =>
                    update({ blocks: [...blocks, { kind: 'card', source: 'tasks', title: 'Open tasks' }] })
                  }
                >
                  Add count or table
                </Button>
                <Button variant="outline" onClick={() => update({ blocks: [...blocks, { kind: 'text', text: '' }] })}>
                  Add text
                </Button>
                <Button
                  variant="outline"
                  onClick={() => update({ blocks: [...blocks, { kind: 'link', to: '/jobs', title: 'Jobs' }] })}
                >
                  Add link
                </Button>
              </div>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={!draft.title.trim()}
            onClick={() => {
              try {
                save(view ? { ...draft, view: { ...view, title: draft.title } } : draft);
                close();
              } catch (e) {
                setError(e instanceof Error ? e.message : 'Unable to save view.');
              }
            }}
          >
            Save view
          </Button>
        </div>
      </div>
    </Modal>
  );
}
