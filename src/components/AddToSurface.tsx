import { useState } from 'react';
import { PanelsTopLeft } from 'lucide-react';
import type { AgentView } from '../agent-view';
import type { ComposedView } from '../composition';
import { useSurfaces } from '../useSurfaces';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';

export function AddToSurface({ view }: { view: AgentView | ComposedView }) {
  const { items, save } = useSurfaces();
  const [message, setMessage] = useState('');
  if (!items) return null;
  return (
    <Popover onOpenChange={() => setMessage('')}>
      <PopoverTrigger
        aria-label="Add to surface"
        title="Add to surface"
        className="shrink-0 rounded p-1 hover:bg-muted"
      >
        <PanelsTopLeft className="size-4" />
      </PopoverTrigger>
      <PopoverContent align="end" className="space-y-3">
        <form
          className="grid gap-3 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const title = String(form.get('title')).trim();
            if (!title) return setMessage('Enter a page name.');
            const id = String(form.get('surface'));
            const current = items.find((item) => item.id === id)?.versions[0];
            if (id && !current) return setMessage('Surface unavailable.');
            const source = 'composition' in view ? { composition: view.composition } : { view: { ...view, title } };
            const page = { id: crypto.randomUUID(), title, ...source, blocks: [] };
            const target = current ?? { name: title, pages: [] };
            try {
              save(id || crypto.randomUUID(), { ...target, pages: [...target.pages, page] });
              setMessage('Saved to ' + target.name + '.');
            } catch (error) {
              setMessage(error instanceof Error ? error.message : 'Could not save the view.');
            }
          }}
        >
          <label>
            Page name
            <input
              name="title"
              required
              maxLength={80}
              defaultValue={view.title}
              className="mt-1 w-full rounded border bg-background p-2"
            />
          </label>
          <label>
            Destination
            <select name="surface" className="mt-1 w-full rounded border bg-background p-2">
              <option value="">New application surface</option>
              {items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.versions[0].name}
                </option>
              ))}
            </select>
          </label>
          <button
            className="rounded bg-primary px-3 py-2 text-primary-foreground"
            disabled={message.startsWith('Saved to ')}
          >
            Save page
          </button>
        </form>
        {message && (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
