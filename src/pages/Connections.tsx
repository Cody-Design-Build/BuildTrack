import { useEffect, useState } from 'react';
import { cloud, currentCompany } from '../cloud';
import { SettingsCard } from './SettingsCard';

type Connection = { id: string; name: string; connected: boolean };
type Action = 'list' | 'start' | 'finish' | 'disconnect';
const pending = 'buildtrack.connection.state';

async function request(action: Action, fields: Record<string, string> = {}) {
  const session = (await cloud?.auth.getSession())?.data.session;
  if (!session) throw new Error();
  const response = await fetch('/api/connections', {
    method: 'POST', redirect: 'error', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, company: currentCompany(), ...fields }),
  });
  if (!response.ok) throw new Error();
  return response.json();
}

function connections(data: unknown): Connection[] {
  if (!Array.isArray(data) || !data.every(item => typeof item?.id === 'string' &&
    typeof item.name === 'string' && typeof item.connected === 'boolean')) throw new Error();
  return data;
}

async function load() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (!params.has('connection_state')) return connections(await request('list'));
  history.replaceState(history.state, '', location.pathname + location.search);
  const state = params.get('connection_state');
  const code = params.get('connection_code');
  const expected = sessionStorage.getItem(pending);
  sessionStorage.removeItem(pending);
  if (!state || state !== expected || !code) throw new Error();
  return connections(await request('finish', { state, code }));
}

export function Connections({ inline = false }: { inline?: boolean } = {}) {
  const [items, setItems] = useState<Connection[]>([]);
  const [busy, setBusy] = useState(Boolean(cloud));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!cloud) return;
    const timer = window.setTimeout(() => {
      void (inline ? request("list").then(connections) : load()).then(setItems).catch(() => setFailed(true)).finally(() => setBusy(false));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [inline]);

  async function change(item: Connection) {
    setBusy(true);
    setFailed(false);
    try {
      if (item.connected) {
        setItems(connections(await request('disconnect', { id: item.id })));
        return;
      }
      const data = await request('start', { id: item.id });
      const url = new URL(data.url);
      const state = url.searchParams.get('state');
      if (url.protocol !== 'https:' || !state) throw new Error();
      sessionStorage.setItem(pending, state);
      location.assign(url.href);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }

  return <SettingsCard title="Connections" note="Connect your own accounts to use approved tools. Each connection belongs to you.">
    {!cloud ? <p className="text-sm">Sign in to your company workspace to connect accounts.</p> :
      <div className="divide-y" aria-busy={busy}>
        {failed && <p role="alert" className="py-3 text-sm">Couldn’t update connections. <button className="underline" onClick={() => location.reload()}>Reload</button></p>}
        {!failed && !items.length && <p className="py-2 text-sm">{busy ? 'Checking connections…' : 'No apps have been enabled for your account.'}</p>}
        {items.map(item => <div className="flex items-center justify-between gap-4 py-3" key={item.id}>
          <div><div className="font-medium">{item.name}</div>
            <div className="text-sm text-muted-foreground">{item.connected ? 'Connected' : 'Not connected'}</div></div>
          <button className="btn btn-sm" disabled={busy} onClick={() => void change(item)}>
            {item.connected ? 'Disconnect' : 'Connect'}<span className="sr-only"> {item.name}</span>
          </button>
        </div>)}
      </div>}
  </SettingsCard>;
}
