import { PublicationDialog } from './PublicationDialog';
import { usePublications } from '../PublishedSurfaces';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowDown, ArrowUp, Bot, Copy, History, LayoutPanelLeft, Pencil, Star, Trash2 } from 'lucide-react';
import { useSurfaces } from '../useSurfaces';
import type { Library } from '../surface';
import { Modal } from './Page';
import { Button } from './ui/button';

type Props = {
  entry: Library[number];
  active: boolean;
  page?: string;
  draft?: (target: { name: string; id: string }) => void;
  close: () => void;
};

export function SurfaceActions({ entry, active, page, draft, close }: Props) {
  const { items, save, manage } = useSurfaces();
  const navigate = useNavigate();
  const publications = usePublications();
  const [initial] = useState(entry);
  const [mode, setMode] = useState<'rename' | 'copy' | 'delete' | 'publish'>();
  const [current, previous] = entry.versions;
  const [name, setName] = useState(current.name);
  const [error, setError] = useState('');
  const index = items?.findIndex((item) => item.id === entry.id);
  const { id } = entry;
  const row =
    'flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm hover:bg-muted disabled:opacity-45 [&_svg]:size-4';
  function run(action: () => void) {
    try {
      if (entry.revision !== initial.revision) throw Error('Surface changed. Reopen the menu.');
      action();
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to change surface.');
    }
  }
  function leaveDraft() {
    if (document.querySelector('[data-unsaved="true"]')) throw Error('Save or cancel your draft first.');
  }
  if (mode === 'publish') return <PublicationDialog source={initial.versions[0]} close={close}/>;
  return (
    <Modal title={current.name} onClose={close}>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {mode === 'delete' ? (
        <>
          <p className="text-sm">
            Delete this surface and its saved versions from this browser? Jobs, tasks, contacts and conversations will
            stay intact.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() =>
                run(() => {
                  if (active) leaveDraft();
                  manage(id, 'delete');
                  if (active) navigate('/', { replace: true, state: { surfaceId: null } });
                })
              }
            >
              Delete surface
            </Button>
          </div>
        </>
      ) : mode ? (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            run(() => {
              if (active && mode === 'rename') leaveDraft();
              save(mode === 'copy' ? crypto.randomUUID() : id, { ...current, name: name.trim() });
            });
          }}
        >
          <label className="grid gap-1 text-sm">
            Surface name
            <input
              autoFocus
              required
              maxLength={80}
              className="rounded-md border bg-background px-3 py-2"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button disabled={!name.trim() || name.trim() === current.name}>
              {mode === 'copy' ? 'Create copy' : 'Save name'}
            </Button>
          </div>
        </form>
      ) : (
        <div className="space-y-1">
          <button className={row} disabled={!draft} onClick={() => run(() => draft?.({ id, name: current.name }))}>
            <Bot />
            Edit with Agent
          </button>
          {!draft && (
            <p className="px-3 text-xs text-muted-foreground">Requires an available Agent and an empty message.</p>
          )}
          <button
            className={row}
            onClick={() =>
              run(() => {
                leaveDraft();
                navigate(`/surface/${id}/${page ?? current.pages[0].id}/edit`);
              })
            }
          >
            <LayoutPanelLeft />
            Edit surface
          </button>
          {publications.change && <button data-agent-ui className={row} onClick={() => setMode('publish')}>Publish surface…</button>}
          {publications.error && <p className="px-3 text-xs text-muted-foreground">{publications.error}</p>}
          <button className={row} onClick={() => setMode('rename')}>
            <Pencil />
            Rename
          </button>
          <button
            className={row}
            onClick={() => {
              setName(current.name.slice(0, 75) + ' copy');
              setMode('copy');
            }}
          >
            <Copy />
            Duplicate
          </button>
          {previous && (
            <button
              className={row}
              onClick={() =>
                run(() => {
                  if (active) leaveDraft();
                  save(id, previous);
                })
              }
            >
              <History />
              Restore previous
            </button>
          )}
          <hr />
          <button className={row} disabled={!index} onClick={() => run(() => manage(id, 'up'))}>
            <ArrowUp />
            Move up
          </button>
          <button
            className={row}
            disabled={index === (items?.length ?? 0) - 1}
            onClick={() => run(() => manage(id, 'down'))}
          >
            <ArrowDown />
            Move down
          </button>
          <button className={row} onClick={() => run(() => manage(id, 'default'))}>
            <Star />
            {entry.isDefault ? 'Clear default' : 'Set as default'}
          </button>
          <hr />
          <button className={row + ' text-destructive'} onClick={() => setMode('delete')}>
            <Trash2 />
            Delete
          </button>
        </div>
      )}
    </Modal>
  );
}
