import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { companyTeam, type TeamEntry } from '../cloud';
import { usePublications, type Publication } from '../PublishedSurfaces';
import { useSurfaces } from '../useSurfaces';
import type { Surface } from '../surface';
import { Modal } from './Page';
import { Button } from './ui/button';

type Props = { close: () => void } & (
  { source: Surface; publication?: never } | { publication: Publication; source?: never }
);

export function PublicationDialog({ source, publication, close }: Props) {
  const { admin, change } = usePublications();
  const { items, save } = useSurfaces();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'publish' | 'replace' | 'editors' | 'remove' | 'request' | undefined>(
    source ? 'publish' : undefined,
  );
  const [scope, setScope] = useState<'team' | 'company'>('team');
  const [message, setMessage] = useState('');
  const [users, setUsers] = useState<TeamEntry[]>();
  const [editors, setEditors] = useState(publication?.editors ?? []);
  const [replacement, select] = useState<Surface>();
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const definition = source ?? replacement;
  useEffect(() => {
    if (mode !== 'editors') return;
    void companyTeam()
      .then(setUsers)
      .catch(() => fail('Unable to load members.'));
  }, [mode]);
  async function resolve(request: string) {
    if (!publication || busy || !change) return;
    setBusy(true);
    try {
      await change('resolve', { id: publication.id, revision: publication.revision, request });
      close();
    } catch {
      fail('Request changed or unavailable. Refresh and try again.');
      setBusy(false);
    }
  }
  async function confirm() {
    if (!mode || busy || !change) return;
    setBusy(true);
    try {
      if (mode === 'publish') await change(mode, { definition, scope });
      else if (publication) {
        const { id, revision } = publication;
        await change(mode, {
          id,
          revision,
          ...(mode === 'request'
            ? { message: message.trim() }
            : mode === 'editors'
              ? { editors }
              : mode === 'replace'
                ? { definition }
                : {}),
        });
        if (
          mode === 'remove' &&
          (location.pathname.startsWith('/surface/' + id + '/') ||
            new URLSearchParams(location.search).get('surface') === id)
        )
          navigate('/', { state: { surfaceId: null }, replace: true });
      }
      close();
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Unable to save.');
      setBusy(false);
    }
  }
  function duplicate() {
    if (!publication) return;
    try {
      const id = crypto.randomUUID();
      const value = publication.definition;
      save(id, { ...value, name: value.name.slice(0, 70) + ' copy' });
      navigate('/surface/' + id + '/' + value.pages[0].id);
      close();
    } catch {
      fail('Could not save a personal copy. Check your browser storage.');
    }
  }
  return (
    <Modal
      title={source ? 'Publish surface' : publication.definition.name}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div data-agent-ui className="grid min-w-0 gap-4 text-sm">
        {publication && (
          <p className="text-muted-foreground">
            {publication.scope === 'company' ? 'Official company surface' : 'Team surface'} ·{' '}
            {publication.editable ? 'You can publish changes' : 'View only'}
          </p>
        )}
        {!mode && publication && (
          <>
            <Button onClick={duplicate}>Make a personal copy</Button>
            {!publication.editable && (
              <Button variant="outline" onClick={() => setMode('request')}>
                Request a change
              </Button>
            )}
            {publication.requests.map((r) => (
              <div className="rounded border p-2" key={r.id}>
                <p className="break-words">Requested change · {r.message}</p>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => resolve(r.id)}>
                  Mark resolved
                </Button>
              </div>
            ))}
            {publication.editable && (
              <>
                <p>Edit a private copy first. When ready, replace this publication with your revised copy.</p>
                <Button variant="outline" onClick={() => setMode('replace')}>
                  Update from personal surface
                </Button>
              </>
            )}
            {publication.manager && publication.scope === 'team' && (
              <Button variant="outline" onClick={() => setMode('editors')}>
                Manage editors
              </Button>
            )}
            {publication.manager && (
              <Button variant="outline" onClick={() => setMode('remove')}>
                Unpublish
              </Button>
            )}
          </>
        )}
        {mode === 'request' && (
          <label className="grid gap-2">
            Change request
            <textarea
              maxLength={500}
              className="rounded border bg-background p-2"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
            <span>
              Visible to publication editors. This replaces your previous request. Leave out private details.
            </span>
          </label>
        )}
        {mode === 'publish' && (
          <label className="grid gap-1">
            Publish as
            <select
              className="rounded border bg-background p-2"
              value={scope}
              onChange={(e) => setScope(e.target.value === 'company' ? 'company' : 'team')}
            >
              <option value="team">Team surface</option>
              {admin && <option value="company">Official company surface</option>}
            </select>
          </label>
        )}
        {mode === 'replace' && (
          <label className="grid gap-1">
            Replacement
            <select
              className="rounded border bg-background p-2"
              defaultValue=""
              onChange={(e) => select(items?.find((i) => i.id === e.target.value)?.versions[0])}
            >
              <option value="">Choose a private surface</option>
              {items?.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.versions[0].name}
                </option>
              ))}
            </select>
          </label>
        )}
        {definition && (
          <>
            <p>
              All enrolled members of this company will see <strong>{definition.name}</strong>, including page titles,
              text and filters. Check for private information. Each person sees records through their own permissions.
            </p>
            <ol className="list-decimal pl-5">
              {definition.pages.map((p) => (
                <li key={p.id}>{p.title}</li>
              ))}
            </ol>
            <details>
              <summary>Review full definition</summary>
              <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-all text-xs">
                {JSON.stringify(definition, null, 2)}
              </pre>
            </details>
          </>
        )}
        {mode === 'editors' && (
          <>
            <p>
              Editors can replace this team surface for the company. The creator, owners and admins retain management
              access.
            </p>
            {users
              ?.filter((user) => !user.pending && user.user_id && user.user_id !== publication?.creator && user.role === 'member')
              .map((user) => {
                const id = user.user_id!;
                return (
                  <label key={id}>
                    <input
                      type="checkbox"
                      checked={editors.includes(id)}
                      onChange={(e) =>
                        setEditors(e.target.checked ? [...editors, id] : editors.filter((x) => x !== id))
                      }
                    />{' '}
                    {user.email}
                  </label>
                );
              })}
          </>
        )}
        {mode === 'remove' && (
          <p>This removes the publication for everyone. Personal copies and business records stay intact.</p>
        )}
        {error && <p role="alert">{error}</p>}
        {mode && (
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button
              disabled={
                busy ||
                (mode === 'request' && !message.trim()) ||
                (mode === 'replace' && !replacement) ||
                (mode === 'editors' && !users)
              }
              onClick={confirm}
            >
              {mode === 'request'
                ? 'Submit request'
                : mode === 'publish'
                  ? 'Publish to company'
                  : mode === 'replace'
                    ? 'Replace publication'
                    : mode === 'editors'
                      ? 'Save editors'
                      : 'Confirm unpublish'}
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}
