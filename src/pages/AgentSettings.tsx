// Settings → Agents: connecting AI agents (Claude and other MCP clients) to BuildTrack, and
// managing approved agent and CLI connections. The server side is in src/agent/.
import { useEffect, useState } from 'react';
import { Bot, Copy, SquareTerminal } from 'lucide-react';
import { cloud, currentCompany } from '../cloud';
import { lastChanges } from '../core/history/query';
import { connectionOf } from '../core/history/source';
import { sameDayLabel } from '../model';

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
          AI agents such as Claude can read your company's BuildTrack data and answer questions about it: what a job will make, what's overdue, which bid is best. They can also do the work: write a proposal, bill a job, enter a bill, put work out to bid, or change settings. They use BuildTrack's tools, follow the same rules as the app, and see only what you can see. Anything that matters (sending, approving, paying, settings, the team) waits for your yes.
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
            <p className="form-note text-muted-foreground">The first time, the agent sends you here to sign in and approve it. New tools reach every connected agent automatically, with nothing to reinstall.</p>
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

export function AgentSettings() {
  return (
    <>
      <Connect />
      {cloud && <Connected />}
    </>
  );
}
