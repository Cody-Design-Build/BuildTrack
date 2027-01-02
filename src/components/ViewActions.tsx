import { useSurfaceDestinations } from './SurfaceDestinations';
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Bot, Copy, Ellipsis, Pencil, RotateCcw } from 'lucide-react';
import { agentViewSchema } from '../agent-view';
import { nativeRoute, type SurfacePage } from '../surface';
import { useSurfaces } from '../useSurfaces';
import { useNewViewDraft } from './NativeAgent';
import { Modal } from './Page';
import { Button } from './ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';

export function BuiltInViewActions() {
  const { pathname } = useLocation();
  const nav = useSurfaceDestinations().find((item) => item.to === pathname);
  const { enabled } = useSurfaces();
  const route = nativeRoute.safeParse(pathname);
  if (!enabled || !route.success || (pathname === '/banking' && !nav)) return null;
  const title = nav?.label ?? (pathname === '/' ? 'Home' : pathname.slice(1));
  const list = agentViewSchema.safeParse({ source: pathname.slice(1), title });
  const page = { id: 'home', title, blocks: [], ...(list.success ? { view: list.data } : { to: route.data }) };
  return <ViewActions key={pathname} page={page} scope="Built-in" />;
}

type Props = {
  page: SurfacePage;
  scope: 'Built-in' | 'Official company' | 'Team' | 'Personal';
  surfaceId?: string;
  edit?: () => void;
};

export function ViewActions({ page, scope, surfaceId, edit }: Props) {
  const { items, save } = useSurfaces();
  const draft = useNewViewDraft();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'copy' | 'reset' | 'agent'>();
  const [error, setError] = useState('');
  const [title, setTitle] = useState(page.title);
  const [destination, setDestination] = useState('');
  const personal = scope === 'Personal' ? items?.find((entry) => entry.id === surfaceId) : undefined;
  const original = personal?.originals?.find((p) => p.id === page.id);
  function close() {
    setError('');
    setMode(undefined);
  }
  function prompt(id: string, view: SurfacePage) {
    draft?.({ id, name: view.title, page: view.id });
  }
  function apply() {
    try {
      if (mode === 'reset' && original && personal) {
        const current = personal.versions[0];
        save(personal.id, { ...current, pages: current.pages.map((p) => (p.id === page.id ? original : p)) });
      } else {
        if (document.querySelector('[data-unsaved="true"]')) throw Error('Finish your open draft first.');
        const name = title.trim();
        const copy = {
          ...page,
          id: crypto.randomUUID(),
          title: name,
          ...(page.view ? { view: { ...page.view, title: name } } : {}),
        };
        const existing = items?.find((i) => i.id === destination)?.versions[0];
        if (destination && !existing) throw Error('Choose an available surface.');
        const target = existing ?? { name, pages: [] };
        const id = destination || crypto.randomUUID();
        save(id, { ...target, pages: [...target.pages, copy] });
        navigate('/surface/' + id + '/' + copy.id);
        if (mode === 'agent') prompt(id, copy);
      }
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save view.');
    }
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon" variant="ghost" aria-label="View options" title="View options">
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60" data-agent-ui>
          <DropdownMenuLabel>
            {scope} · {page.title}
          </DropdownMenuLabel>
          <DropdownMenuItem
            disabled={!draft}
            onSelect={() => {
              if (personal) prompt(personal.id, page);
              else if (scope === 'Built-in')
                draft?.({ native: page.title, route: page.to ?? '/' + page.view?.source });
              else setMode('agent');
            }}
          >
            <Bot />
            Modify with Agent
          </DropdownMenuItem>
          {!draft && (
            <p className="px-2 py-1 text-xs text-muted-foreground">
              Requires an available Agent and an empty message.
            </p>
          )}
          <DropdownMenuItem onSelect={() => setMode('copy')}>
            <Copy />
            Duplicate to my surface
          </DropdownMenuItem>
          {personal && edit && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={edit}>
                <Pencil />
                Edit manually
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!original || JSON.stringify(original) === JSON.stringify(page)}
                onSelect={() => setMode('reset')}
              >
                <RotateCcw />
                Reset view
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {mode && (
        <Modal onClose={close} title={mode === 'reset' ? 'Reset view' : 'Make a personal copy'}>
          <div data-agent-ui className="grid gap-4 text-sm">
            {mode === 'reset' ? (
              <p>Restore the original version of {page.title}? Other pages will stay unchanged.</p>
            ) : (
              <>
                <p>
                  {mode === 'agent'
                    ? 'Agent will work on the private copy. The shared version stays unchanged.'
                    : page.to
                      ? 'This creates a shortcut to the built-in screen. Its controls stay unchanged.'
                      : 'Your copy has independent filters and layout.'}
                </p>
                <label className="grid gap-1">
                  View name
                  <input
                    className="rounded border bg-background p-2"
                    maxLength={80}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                <label className="grid gap-1">
                  Destination
                  <select
                    aria-label="Destination"
                    className="rounded border bg-background p-2"
                    value={destination}
                    onChange={(e) => setDestination(e.target.value)}
                  >
                    <option value="">New personal surface</option>
                    {items
                      ?.filter((i) => i.versions[0].pages.length < 20 && i.versions[0].layout !== 'conversation')
                      .map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.versions[0].name}
                        </option>
                      ))}
                  </select>
                </label>
              </>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button disabled={!title.trim() || (mode === 'agent' && !draft)} onClick={apply}>
                {mode === 'reset' ? 'Reset view' : mode === 'agent' ? 'Copy and open Agent' : 'Create copy'}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
