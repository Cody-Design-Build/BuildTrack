// Settings → Desktop: web visitors get 1-click Desktop installers + teammate share tools;
// BuildTrack Desktop users manage their local Gmail OAuth connection, ~/BuildTrack/ Markdown
// mirror folder, and local 127.0.0.1 MCP server for Hermes / Claude Code / Codex.
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FolderSync,
  Link2,
  Mail,
  RefreshCw,
  Server,
  Unlink,
} from 'lucide-react';
import {
  desktop,
  isDesktop,
  type DesktopGmailConfig,
  type DesktopMcpInfo,
  type MirrorSyncNowResult,
} from '../desktop';
import { useStore } from '../store';
import { Field } from '../components/Forms';
import { SettingsCard } from './SettingsCard';
import {
  buildInstallEmailText,
  DESKTOP_DOWNLOAD_URL,
  DESKTOP_RELEASES,
  detectDesktopPlatform,
} from './DesktopDownload';
import { cn } from '@/lib/utils';

type Notice = { kind: 'ok' | 'error'; text: string };

function useCopyState() {
  const [copiedKey, setCopiedKey] = useState('');
  const copyText = (key: string, value: string) => {
    void navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 1800);
  };
  return { copiedKey, copyText };
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return 'Not synced yet';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms).toLocaleString();
}

function WebDesktopInstall() {
  const detectedId = useMemo(() => detectDesktopPlatform(), []);
  const { copiedKey, copyText } = useCopyState();

  return (
    <SettingsCard
      title="Install BuildTrack Desktop"
      note="Run BuildTrack on your computer to sync Gmail privately in local SQLite, keep an up-to-date Markdown mirror of every job and project in ~/BuildTrack/, and expose a local 127.0.0.1 MCP server for Hermes, Claude Code, and Codex."
    >
      <div className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-2">
          {DESKTOP_RELEASES.map((rel) => {
            const recommended = rel.id === detectedId;
            return (
              <a
                key={rel.id}
                href={rel.url}
                className={cn(
                  'flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 transition-colors hover:bg-muted/60',
                  recommended && 'border-primary/40 bg-primary/5',
                )}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <span className="truncate">{rel.label}</span>
                    {recommended && (
                      <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                        This OS
                      </span>
                    )}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">{rel.detail}</div>
                </div>
                <Download className="size-4 shrink-0 text-muted-foreground" />
              </a>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => copyText('email', buildInstallEmailText())}
          >
            {copiedKey === 'email' ? <Check className="size-3.5" /> : <Mail className="size-3.5" />}
            {copiedKey === 'email' ? 'Copied email' : 'Copy install email'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => copyText('link', DESKTOP_DOWNLOAD_URL)}
          >
            {copiedKey === 'link' ? <Check className="size-3.5" /> : <Link2 className="size-3.5" />}
            {copiedKey === 'link' ? 'Copied link' : 'Copy link'}
          </button>
          <a
            href="/desktop"
            className="ml-auto text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            Open public download page
          </a>
        </div>
      </div>
    </SettingsCard>
  );
}

function DesktopRuntimeSettings() {
  const bridge = desktop()!;
  const { db } = useStore();
  const { copiedKey, copyText } = useCopyState();

  // Gmail state
  const [gmail, setGmail] = useState<DesktopGmailConfig | null>(null);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [gmailBusy, setGmailBusy] = useState(false);
  const [gmailNotice, setGmailNotice] = useState<Notice | null>(null);

  // Mirror state
  const [workspacePath, setWorkspacePath] = useState('');
  const [mirrorBusy, setMirrorBusy] = useState(false);
  const [lastMirror, setLastMirror] = useState<MirrorSyncNowResult | null>(null);
  const [mirrorNotice, setMirrorNotice] = useState<Notice | null>(null);

  // Local MCP state
  const [mcp, setMcp] = useState<DesktopMcpInfo | null>(null);
  const [showToken, setShowToken] = useState(false);

  const loadAll = useCallback(async () => {
    const [mcpInfo, gmailInfo, wsPath] = await Promise.all([
      bridge.getMcpInfo().catch(() => ({ running: false, url: null, token: null, port: null })),
      bridge.getGmailConfig().catch(() => null),
      bridge.getWorkspacePath().catch(() => null),
    ]);
    setMcp(mcpInfo);
    if (gmailInfo) {
      setGmail(gmailInfo);
      setClientId(gmailInfo.clientId);
    }
    if (wsPath) setWorkspacePath(wsPath);
  }, [bridge]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveGmailConfig = async () => {
    setGmailBusy(true);
    setGmailNotice(null);
    try {
      const saved = await bridge.setGmailConfig({
        clientId: clientId.trim(),
        ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
      });
      setClientSecret('');
      setGmail((prev) =>
        prev
          ? { ...prev, clientId: saved.clientId, hasClientSecret: saved.hasClientSecret }
          : {
              clientId: saved.clientId,
              hasClientSecret: saved.hasClientSecret,
              connectedEmail: null,
              lastSyncedAt: null,
              syncing: false,
            },
      );
      setGmailNotice({ kind: 'ok', text: 'Saved Google OAuth credentials locally on this computer.' });
    } catch (err) {
      setGmailNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setGmailBusy(false);
    }
  };

  const handleConnectGmail = async () => {
    setGmailBusy(true);
    setGmailNotice(null);
    try {
      if (clientId.trim() && (clientId.trim() !== (gmail?.clientId ?? '') || clientSecret.trim())) {
        await bridge.setGmailConfig({
          clientId: clientId.trim(),
          ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
        });
        setClientSecret('');
      }
      const res = await bridge.connectGmail();
      const refreshed = await bridge.getGmailConfig();
      setGmail(refreshed);
      setGmailNotice({ kind: 'ok', text: `Connected ${res.email} and ran initial inbox sync.` });
    } catch (err) {
      setGmailNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setGmailBusy(false);
    }
  };

  const handleSyncGmail = async () => {
    setGmailBusy(true);
    setGmailNotice(null);
    try {
      const res = await bridge.syncGmailNow();
      const refreshed = await bridge.getGmailConfig();
      setGmail(refreshed);
      setGmailNotice({
        kind: 'ok',
        text: `Synced ${res.messagesSynced} message${res.messagesSynced === 1 ? '' : 's'} across ${res.threadsSynced} thread${res.threadsSynced === 1 ? '' : 's'}.`,
      });
    } catch (err) {
      setGmailNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setGmailBusy(false);
    }
  };

  const handleDisconnectGmail = async () => {
    if (!window.confirm('Disconnect Gmail from BuildTrack Desktop? Local tokens will be removed from this computer.')) {
      return;
    }
    setGmailBusy(true);
    setGmailNotice(null);
    try {
      await bridge.disconnectGmail();
      const refreshed = await bridge.getGmailConfig();
      setGmail(refreshed);
      setGmailNotice({ kind: 'ok', text: 'Disconnected Gmail and cleared local tokens.' });
    } catch (err) {
      setGmailNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setGmailBusy(false);
    }
  };

  const handleSaveWorkspace = async () => {
    setMirrorBusy(true);
    setMirrorNotice(null);
    try {
      const res = await bridge.setWorkspacePath(workspacePath.trim());
      setWorkspacePath(res.workspacePath);
      setMirrorNotice({ kind: 'ok', text: `Saved mirror folder: ${res.workspacePath}` });
    } catch (err) {
      setMirrorNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setMirrorBusy(false);
    }
  };

  const handleSyncMirror = async () => {
    setMirrorBusy(true);
    setMirrorNotice(null);
    try {
      const trimmed = workspacePath.trim();
      if (trimmed) {
        const saved = await bridge.setWorkspacePath(trimmed);
        setWorkspacePath(saved.workspacePath);
      }
      const res = await bridge.syncMirrorNow({ db });
      setLastMirror(res);
      setMirrorNotice({
        kind: 'ok',
        text: `Mirrored to ${res.workspacePath}: ${res.written} written, ${res.unchanged} unchanged${res.removed ? `, ${res.removed} removed` : ''}.`,
      });
    } catch (err) {
      setMirrorNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setMirrorBusy(false);
    }
  };

  const mcpJsonSnippet = useMemo(() => {
    if (!mcp?.url || !mcp.token) return '';
    return JSON.stringify(
      {
        mcpServers: {
          'buildtrack-local': {
            url: mcp.url,
            headers: {
              Authorization: `Bearer ${mcp.token}`,
            },
          },
        },
      },
      null,
      2,
    );
  }, [mcp]);

  const maskedToken = mcp?.token
    ? showToken
      ? mcp.token
      : `${'•'.repeat(24)}${mcp.token.slice(-6)}`
    : '';

  return (
    <>
      <SettingsCard
        title="Gmail Connection"
        note="Your Gmail OAuth tokens and synced emails stay strictly on this computer (never synced to Supabase). Create an Internal Desktop App OAuth client in Google Cloud Console with the Gmail API enabled."
      >
        <div className="space-y-4">
          {gmail?.connectedEmail && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/40 px-3.5 py-2.5">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <Mail className="size-4 shrink-0 text-primary" />
                  <span className="truncate">{gmail.connectedEmail}</span>
                  <span className="rounded-full bg-[var(--success-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--success-strong)]">
                    Connected
                  </span>
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  Last synced: {formatTimestamp(gmail.lastSyncedAt)}
                  {gmail.syncing ? ' · Syncing…' : ''}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={gmailBusy}
                  onClick={handleSyncGmail}
                >
                  <RefreshCw className={cn('size-3.5', gmailBusy && 'animate-spin')} />
                  Sync now
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={gmailBusy}
                  onClick={handleDisconnectGmail}
                >
                  <Unlink className="size-3.5" />
                  Disconnect
                </button>
              </div>
            </div>
          )}

          <div className="rounded-lg border bg-muted/20 p-3 text-xs leading-relaxed text-muted-foreground">
            <div className="mb-1 font-medium text-foreground">Quick Google Cloud setup (once per company):</div>
            <ol className="list-decimal space-y-0.5 pl-4">
              <li>Enable the <span className="text-foreground">Gmail API</span> in Google Cloud Console and set OAuth consent screen to <span className="text-foreground">Internal</span>.</li>
              <li>Go to <span className="text-foreground">APIs &amp; Services → Credentials → Create Credentials → OAuth client ID</span> and choose <span className="text-foreground">Desktop app</span>.</li>
              <li>Paste the Client ID (and optional Client Secret) below, then click <span className="text-foreground">Connect Gmail</span>.</li>
            </ol>
          </div>

          <Field label="Google Desktop OAuth Client ID">
            <input
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="1234567890-abcdef.apps.googleusercontent.com"
              spellCheck={false}
            />
          </Field>

          <Field label="Client Secret (optional)">
            <input
              type="password"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder={
                gmail?.hasClientSecret
                  ? 'Stored locally on this computer (leave blank to keep)'
                  : 'Optional for Google Desktop OAuth clients'
              }
              autoComplete="off"
            />
          </Field>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              className="btn"
              disabled={gmailBusy || !clientId.trim()}
              onClick={handleSaveGmailConfig}
            >
              Save credentials
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={gmailBusy || !clientId.trim()}
              onClick={handleConnectGmail}
            >
              <Mail className="size-4" />
              {gmail?.connectedEmail ? 'Reconnect Gmail' : 'Connect Gmail'}
            </button>
          </div>

          {gmailNotice && (
            <p
              role="status"
              className={cn(
                'text-sm',
                gmailNotice.kind === 'error' ? 'text-destructive' : 'text-[var(--success-strong)]',
              )}
            >
              {gmailNotice.text}
            </p>
          )}
        </div>
      </SettingsCard>

      <SettingsCard
        title="Local Mirror (~/BuildTrack/)"
        note="BuildTrack Desktop keeps an incremental read-only Markdown projection of jobs, projects, contacts, and active skills in this folder so local agents can search them directly."
      >
        <div className="space-y-3">
          <Field label="Workspace folder path">
            <input
              value={workspacePath}
              onChange={(e) => setWorkspacePath(e.target.value)}
              placeholder="/Users/you/BuildTrack"
              spellCheck={false}
              className="font-mono text-xs"
            />
          </Field>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-muted-foreground">
              {lastMirror
                ? `Last sync: ${lastMirror.written} written · ${lastMirror.unchanged} unchanged${lastMirror.removed ? ` · ${lastMirror.removed} removed` : ''}`
                : 'Changes sync automatically within ~1.5 seconds.'}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn"
                disabled={mirrorBusy || !workspacePath.trim()}
                onClick={handleSaveWorkspace}
              >
                Save
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={mirrorBusy || !workspacePath.trim()}
                onClick={handleSyncMirror}
              >
                <FolderSync className="size-4" />
                Sync mirror now
              </button>
            </div>
          </div>

          {mirrorNotice && (
            <p
              role="status"
              className={cn(
                'text-sm',
                mirrorNotice.kind === 'error' ? 'text-destructive' : 'text-[var(--success-strong)]',
              )}
            >
              {mirrorNotice.text}
            </p>
          )}
        </div>
      </SettingsCard>

      <SettingsCard
        title="Local MCP Server (Hermes, Claude Code, Codex)"
        note="Bound strictly to 127.0.0.1 with a local bearer token stored in mode 0600. Exposes BuildTrack tools plus private local mail triage tools gated on your skills."
      >
        {mcp?.running && mcp.url ? (
          <div className="space-y-3 text-sm">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Server className="size-3.5 text-[var(--success-strong)]" />
              <span className="font-medium text-[var(--success-strong)]">Running</span>
              <span>· 127.0.0.1:{mcp.port}</span>
            </div>

            <div className="space-y-1">
              <div className="text-xs font-medium text-muted-foreground">Endpoint URL</div>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2.5 py-1.5 font-mono text-xs text-foreground">
                  {mcp.url}
                </code>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => copyText('mcp-url', mcp.url!)}
                >
                  {copiedKey === 'mcp-url' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  {copiedKey === 'mcp-url' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>

            {mcp.token && (
              <div className="space-y-1">
                <div className="text-xs font-medium text-muted-foreground">Bearer token</div>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2.5 py-1.5 font-mono text-xs text-foreground">
                    {maskedToken}
                  </code>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setShowToken((v) => !v)}
                    aria-label={showToken ? 'Hide bearer token' : 'Show bearer token'}
                  >
                    {showToken ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                    {showToken ? 'Hide' : 'Show'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => copyText('mcp-token', mcp.token!)}
                  >
                    {copiedKey === 'mcp-token' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                    {copiedKey === 'mcp-token' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            )}

            {mcpJsonSnippet && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                <span className="text-xs text-muted-foreground">
                  Paste directly into Hermes, Claude Code, or Codex MCP settings.
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => copyText('mcp-json', mcpJsonSnippet)}
                >
                  {copiedKey === 'mcp-json' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  {copiedKey === 'mcp-json' ? 'Copied JSON' : 'Copy MCP JSON config'}
                </button>
              </div>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Local MCP server is not running. Restart BuildTrack Desktop to initialize it.
          </p>
        )}
      </SettingsCard>

      <SettingsCard
        title="Downloads & Share"
        note="Share this public link with teammates so they can install BuildTrack Desktop for Mac, Windows, or Linux in one click."
      >
        <div className="flex flex-wrap items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2.5 py-1.5 font-mono text-xs text-foreground">
            {DESKTOP_DOWNLOAD_URL}
          </code>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => copyText('share-link', DESKTOP_DOWNLOAD_URL)}
          >
            {copiedKey === 'share-link' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
            {copiedKey === 'share-link' ? 'Copied' : 'Copy install link'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => copyText('share-email', buildInstallEmailText())}
          >
            {copiedKey === 'share-email' ? <Check className="size-3.5" /> : <Mail className="size-3.5" />}
            {copiedKey === 'share-email' ? 'Copied email' : 'Copy install email'}
          </button>
        </div>
      </SettingsCard>
    </>
  );
}

export function DesktopSettings() {
  if (!isDesktop()) return <WebDesktopInstall />;
  return <DesktopRuntimeSettings />;
}
