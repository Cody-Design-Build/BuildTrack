// Settings → Local Companion: when the tray helper isn't connected, shows 1-click Local Companion
// installers, pairing helper, and teammate share tools; when connected, configures private local
// email (IMAP + SMTP default, or optional BYO Google Workspace OAuth), watched folders, company
// skills sync, optional ~/BuildTrack/ Markdown mirror, and local 127.0.0.1 MCP server config.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderSync,
  Link2,
  Loader2,
  Mail,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Unlink,
  X,
} from 'lucide-react';
import {
  type DesktopBridge,
  type DesktopGmailConfig,
  type DesktopImapConfig,
  type DesktopLocalSettings,
  type DesktopMcpInfo,
  type MailProviderPreset,
  type MirrorSyncNowResult,
  type SkillsSyncSummary,
} from '../desktop';
import { connectLocalCompanion } from '../companion';
import { triggerMailStateSync, useMailStateSyncStatus } from '../mail-state-cloud';
import { useDesktopBridge } from '../useDesktop';
import { useStore } from '../store';
import { Field } from '../components/Forms';
import { MailSyncProgressCard, useMailSyncProgress } from '../components/MailSyncStatus';
import { SettingsCard } from './SettingsCard';
import {
  buildInstallEmailText,
  DESKTOP_DOWNLOAD_URL,
  detectDesktopPlatform,
  useLatestDesktopReleases,
} from './DesktopDownload';
import { cn } from '@/lib/utils';

type Notice = { kind: 'ok' | 'error'; text: string };

interface ImapPresetSpec {
  id: MailProviderPreset;
  label: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
}

const IMAP_PRESETS: readonly ImapPresetSpec[] = [
  {
    id: 'gmail',
    label: 'Gmail / Google Workspace',
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.gmail.com',
    smtpPort: 465,
    smtpSecure: true,
  },
  {
    id: 'fastmail',
    label: 'Fastmail',
    imapHost: 'imap.fastmail.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.fastmail.com',
    smtpPort: 465,
    smtpSecure: true,
  },
  {
    id: 'icloud',
    label: 'iCloud',
    imapHost: 'imap.mail.me.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.mail.me.com',
    smtpPort: 587,
    smtpSecure: false,
  },
  {
    id: 'custom',
    label: 'Custom',
    imapHost: '',
    imapPort: 993,
    imapSecure: true,
    smtpHost: '',
    smtpPort: 465,
    smtpSecure: true,
  },
] as const;

const PRESET_BY_ID: Record<MailProviderPreset, ImapPresetSpec> = {
  gmail: IMAP_PRESETS[0],
  fastmail: IMAP_PRESETS[1],
  icloud: IMAP_PRESETS[2],
  custom: IMAP_PRESETS[3],
};

const GOOGLE_APP_PASSWORDS_URL = 'https://myaccount.google.com/apppasswords';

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

function normalizePathKey(path: string): string {
  return path.trim().replace(/[\\/]+$/, '');
}

function shortenHomePath(path: string): string {
  return path.replace(/^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)/, '~');
}

function WebDesktopInstall() {
  const detectedId = useMemo(() => detectDesktopPlatform(), []);
  const { releases, version, releaseUrl } = useLatestDesktopReleases();
  const { copiedKey, copyText } = useCopyState();
  const [connecting, setConnecting] = useState(false);

  return (
    <SettingsCard
      title={version ? `Install BuildTrack Local Companion (v${version})` : 'Install BuildTrack Local Companion'}
      note="BuildTrack Local Companion runs quietly in your menu bar or system tray and pairs with this browser tab for private local SQLite email sync, watched local folders, company skills sync, and a local 127.0.0.1 MCP server for Hermes, Claude Code, and Codex."
    >
      <div className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-2">
          {releases.map((rel) => {
            const recommended = rel.id === detectedId;
            return (
              <a
                key={rel.id}
                href={rel.url}
                download={rel.direct ? rel.filename : undefined}
                target={rel.direct ? undefined : '_blank'}
                rel={rel.direct ? 'noopener' : 'noopener noreferrer'}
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
                  <div className="truncate text-xs text-muted-foreground">
                    {rel.direct ? rel.filename : rel.detail}
                  </div>
                </div>
                <Download className="size-4 shrink-0 text-muted-foreground" />
              </a>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
          <button
            type="button"
            className="btn btn-sm primary"
            disabled={connecting}
            onClick={() => {
              setConnecting(true);
              void connectLocalCompanion('/settings?section=companion').finally(() => setConnecting(false));
            }}
          >
            {connecting ? <Loader2 className="size-3.5 animate-spin" /> : <Link2 className="size-3.5" />}
            {connecting ? 'Connecting…' : 'Connect Companion'}
          </button>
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
            href={releaseUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-auto text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            GitHub Releases
          </a>
          <a
            href="/desktop"
            className="text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            Open public download page
          </a>
        </div>
      </div>
    </SettingsCard>
  );
}

function DesktopRuntimeSettings({ bridge }: { bridge: DesktopBridge }) {
  const { db } = useStore();
  const { copiedKey, copyText } = useCopyState();
  const mailProgress = useMailSyncProgress();
  const mailStateSync = useMailStateSyncStatus();
  const [mailStateSyncNotice, setMailStateSyncNotice] = useState<Notice | null>(null);

  // Primary IMAP + SMTP state
  const [imap, setImap] = useState<DesktopImapConfig | null>(null);
  const [preset, setPreset] = useState<MailProviderPreset>('gmail');
  const [imapEmail, setImapEmail] = useState('');
  const [imapUsername, setImapUsername] = useState('');
  const [imapPassword, setImapPassword] = useState('');
  const [imapHost, setImapHost] = useState(PRESET_BY_ID.gmail.imapHost);
  const [imapPort, setImapPort] = useState(String(PRESET_BY_ID.gmail.imapPort));
  const [imapSecure, setImapSecure] = useState(PRESET_BY_ID.gmail.imapSecure);
  const [smtpHost, setSmtpHost] = useState(PRESET_BY_ID.gmail.smtpHost);
  const [smtpPort, setSmtpPort] = useState(String(PRESET_BY_ID.gmail.smtpPort));
  const [smtpSecure, setSmtpSecure] = useState(PRESET_BY_ID.gmail.smtpSecure);
  const [serverSettingsOpen, setServerSettingsOpen] = useState(false);
  const [imapAction, setImapAction] = useState<'connect' | 'sync' | 'disconnect' | null>(null);
  const [imapNotice, setImapNotice] = useState<Notice | null>(null);

  // Secondary Gmail OAuth state (collapsed by default unless already connected)
  const [oauthOpen, setOauthOpen] = useState(false);
  const [gmail, setGmail] = useState<DesktopGmailConfig | null>(null);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [gmailAction, setGmailAction] = useState<'save' | 'connect' | 'sync' | 'disconnect' | null>(null);
  const [gmailNotice, setGmailNotice] = useState<Notice | null>(null);

  const imapBusy = imapAction !== null;
  const gmailBusy = gmailAction !== null;
  const imapSyncing = imapAction === 'sync' || mailProgress.active;
  const gmailSyncing = gmailAction === 'sync' || mailProgress.active;

  // Company Skills Sync & Mirror state
  const [localSettings, setLocalSettings] = useState<DesktopLocalSettings | null>(null);
  const [customSkillDir, setCustomSkillDir] = useState('');
  const [skillsBusy, setSkillsBusy] = useState(false);
  const [lastSkills, setLastSkills] = useState<SkillsSyncSummary | null>(null);
  const [skillsNotice, setSkillsNotice] = useState<Notice | null>(null);

  const [workspacePath, setWorkspacePath] = useState('');
  const [mirrorBusy, setMirrorBusy] = useState(false);
  const [lastMirror, setLastMirror] = useState<MirrorSyncNowResult | null>(null);
  const [mirrorNotice, setMirrorNotice] = useState<Notice | null>(null);

  // Local MCP state
  const [mcp, setMcp] = useState<DesktopMcpInfo | null>(null);
  const [showToken, setShowToken] = useState(false);

  const loadAll = useCallback(async () => {
    const [mcpInfo, imapInfo, gmailInfo, wsPath, settingsInfo] = await Promise.all([
      bridge.getMcpInfo().catch(() => ({ running: false, url: null, token: null, port: null })),
      bridge.getImapConfig().catch(() => null),
      bridge.getGmailConfig().catch(() => null),
      bridge.getWorkspacePath().catch(() => null),
      bridge.getLocalSettings?.().catch(() => null) ?? Promise.resolve(null),
    ]);
    setMcp(mcpInfo);
    if (imapInfo) {
      setImap(imapInfo);
      setPreset(imapInfo.preset);
      setImapHost(imapInfo.imapHost);
      setImapPort(String(imapInfo.imapPort));
      setImapSecure(imapInfo.imapSecure);
      setSmtpHost(imapInfo.smtpHost);
      setSmtpPort(String(imapInfo.smtpPort));
      setSmtpSecure(imapInfo.smtpSecure);
      if (imapInfo.connectedEmail) setImapEmail(imapInfo.connectedEmail);
      if (imapInfo.username && imapInfo.username !== imapInfo.connectedEmail) {
        setImapUsername(imapInfo.username);
      }
      if (imapInfo.preset === 'custom') setServerSettingsOpen(true);
    }
    if (gmailInfo) {
      setGmail(gmailInfo);
      setClientId(gmailInfo.clientId);
      if (gmailInfo.connectedEmail) setOauthOpen(true);
    }
    if (wsPath) setWorkspacePath(wsPath);
    if (settingsInfo) {
      setLocalSettings(settingsInfo);
      if (settingsInfo.lastSkillsSync) setLastSkills(settingsInfo.lastSkillsSync);
    }
  }, [bridge]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const prevMailPhaseRef = useRef(mailProgress.phase);
  useEffect(() => {
    if (prevMailPhaseRef.current !== 'done' && mailProgress.phase === 'done') {
      void bridge.getImapConfig().then(setImap).catch(() => {});
      void bridge.getGmailConfig().then(setGmail).catch(() => {});
    }
    prevMailPhaseRef.current = mailProgress.phase;
  }, [bridge, mailProgress.phase]);

  const applyPreset = (nextPreset: MailProviderPreset) => {
    setPreset(nextPreset);
    if (nextPreset === 'custom') {
      setServerSettingsOpen(true);
      return;
    }
    const spec = PRESET_BY_ID[nextPreset];
    setImapHost(spec.imapHost);
    setImapPort(String(spec.imapPort));
    setImapSecure(spec.imapSecure);
    setSmtpHost(spec.smtpHost);
    setSmtpPort(String(spec.smtpPort));
    setSmtpSecure(spec.smtpSecure);
    setServerSettingsOpen(false);
  };

  const handleImapEmailChange = (value: string) => {
    setImapEmail(value);
    const lower = value.trim().toLowerCase();
    if (
      (lower.endsWith('@gmail.com') || lower.endsWith('@googlemail.com')) &&
      (preset === 'gmail' || (!imapHost.trim() && !smtpHost.trim()))
    ) {
      const spec = PRESET_BY_ID.gmail;
      setPreset('gmail');
      setImapHost(spec.imapHost);
      setImapPort(String(spec.imapPort));
      setImapSecure(spec.imapSecure);
      setSmtpHost(spec.smtpHost);
      setSmtpPort(String(spec.smtpPort));
      setSmtpSecure(spec.smtpSecure);
    }
  };

  const handleTestAndConnectImap = async () => {
    const parsedImapPort = Number(imapPort);
    const parsedSmtpPort = Number(smtpPort);
    if (!Number.isInteger(parsedImapPort) || parsedImapPort < 1 || parsedImapPort > 65535) {
      setImapNotice({ kind: 'error', text: 'IMAP port must be a valid number between 1 and 65535.' });
      return;
    }
    if (!Number.isInteger(parsedSmtpPort) || parsedSmtpPort < 1 || parsedSmtpPort > 65535) {
      setImapNotice({ kind: 'error', text: 'SMTP port must be a valid number between 1 and 65535.' });
      return;
    }

    setImapAction('connect');
    setImapNotice(null);
    try {
      const res = await bridge.testAndConnectImap({
        email: imapEmail.trim(),
        imapHost: imapHost.trim(),
        imapPort: parsedImapPort,
        imapSecure,
        smtpHost: smtpHost.trim(),
        smtpPort: parsedSmtpPort,
        smtpSecure,
        ...(imapUsername.trim() ? { username: imapUsername.trim() } : {}),
        password: imapPassword,
        preset,
      });
      setImapPassword('');
      const refreshed = await bridge.getImapConfig();
      setImap(refreshed);
      setImapNotice({
        kind: 'ok',
        text: `Connected ${res.email} via IMAP + SMTP${res.sentFolder ? ` (Sent folder: ${res.sentFolder})` : ''}. Initial mail sync started in the background.`,
      });
    } catch (err) {
      setImapNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setImapAction(null);
    }
  };

  const handleSyncImap = async () => {
    setImapAction('sync');
    setImapNotice(null);
    try {
      const res = await bridge.syncMailNow();
      const refreshed = await bridge.getImapConfig();
      setImap(refreshed);
      setImapNotice({
        kind: 'ok',
        text: `Synced ${res.messagesSynced} message${res.messagesSynced === 1 ? '' : 's'} across ${res.threadsSynced} thread${res.threadsSynced === 1 ? '' : 's'}.`,
      });
    } catch (err) {
      setImapNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setImapAction(null);
    }
  };

  const handleDisconnectImap = async () => {
    if (
      !window.confirm(
        'Disconnect this IMAP + SMTP email account from BuildTrack Local Companion? Encrypted credentials will be removed from this computer.',
      )
    ) {
      return;
    }
    setImapAction('disconnect');
    setImapNotice(null);
    try {
      await bridge.disconnectImap();
      const refreshed = await bridge.getImapConfig();
      setImap(refreshed);
      setImapPassword('');
      setImapNotice({ kind: 'ok', text: 'Disconnected email and cleared local credentials.' });
    } catch (err) {
      setImapNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setImapAction(null);
    }
  };

  const handleSaveGmailConfig = async () => {
    setGmailAction('save');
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
      setGmailAction(null);
    }
  };

  const handleConnectGmail = async () => {
    setGmailAction('connect');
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
      setGmailNotice({
        kind: 'ok',
        text: `Connected ${res.email}. Initial inbox sync started in the background.`,
      });
    } catch (err) {
      setGmailNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setGmailAction(null);
    }
  };

  const handleSyncGmail = async () => {
    setGmailAction('sync');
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
      setGmailAction(null);
    }
  };

  const handleDisconnectGmail = async () => {
    if (!window.confirm('Disconnect Gmail OAuth from BuildTrack Local Companion? Local tokens will be removed from this computer.')) {
      return;
    }
    setGmailAction('disconnect');
    setGmailNotice(null);
    try {
      await bridge.disconnectGmail();
      const refreshed = await bridge.getGmailConfig();
      setGmail(refreshed);
      setGmailNotice({ kind: 'ok', text: 'Disconnected Gmail OAuth and cleared local tokens.' });
    } catch (err) {
      setGmailNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setGmailAction(null);
    }
  };

  const skillsSyncEnabled = localSettings?.skillsSyncEnabled ?? false;
  const skillPresets = useMemo(() => localSettings?.skillPresets ?? [], [localSettings]);
  const configuredSkillsDirs = useMemo(
    () =>
      localSettings?.skillsDirs ??
      (localSettings?.skillsDir ? [localSettings.skillsDir] : []),
    [localSettings],
  );
  const configuredSkillsDirKeys = useMemo(
    () => new Set(configuredSkillsDirs.map(normalizePathKey)),
    [configuredSkillsDirs],
  );
  const presetPathKeys = useMemo(
    () => new Set(skillPresets.map((p) => normalizePathKey(p.path))),
    [skillPresets],
  );
  const customSkillsDirs = useMemo(
    () => configuredSkillsDirs.filter((dir) => !presetPathKeys.has(normalizePathKey(dir))),
    [configuredSkillsDirs, presetPathKeys],
  );

  const saveSkillsDirs = async (nextDirs: string[], successMessage?: string): Promise<boolean> => {
    if (!bridge.setLocalSettings) return false;
    setSkillsBusy(true);
    setSkillsNotice(null);
    try {
      const updated = await bridge.setLocalSettings({ skillsDirs: nextDirs });
      setLocalSettings(updated);
      if (updated.lastSkillsSync) setLastSkills(updated.lastSkillsSync);
      if (successMessage) {
        setSkillsNotice({ kind: 'ok', text: successMessage });
      }
      return true;
    } catch (err) {
      setSkillsNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
      return false;
    } finally {
      setSkillsBusy(false);
    }
  };

  const handleToggleSkillPreset = async (presetPath: string, enabled: boolean) => {
    const key = normalizePathKey(presetPath);
    const nextDirs = enabled
      ? configuredSkillsDirKeys.has(key)
        ? configuredSkillsDirs
        : [...configuredSkillsDirs, presetPath]
      : configuredSkillsDirs.filter((dir) => normalizePathKey(dir) !== key);
    await saveSkillsDirs(nextDirs);
  };

  const handleAddCustomSkillDir = async () => {
    const trimmed = customSkillDir.trim();
    if (!trimmed) return;
    const ok = await saveSkillsDirs(
      [...configuredSkillsDirs, trimmed],
      `Added custom skills folder: ${shortenHomePath(trimmed)}`,
    );
    if (ok) setCustomSkillDir('');
  };

  const handleRemoveCustomSkillDir = async (dir: string) => {
    const key = normalizePathKey(dir);
    const nextDirs = configuredSkillsDirs.filter((item) => normalizePathKey(item) !== key);
    await saveSkillsDirs(nextDirs, `Removed skills folder: ${shortenHomePath(dir)}`);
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

  const canConnectImap =
    !imapBusy &&
    imapEmail.trim().includes('@') &&
    imapPassword.trim().length > 0 &&
    imapHost.trim().length > 0 &&
    smtpHost.trim().length > 0;

  return (
    <>
      <SettingsCard
        title="Connect Email (IMAP + SMTP)"
        note="Connect Gmail, Google Workspace, Fastmail, iCloud, or any IMAP/SMTP mailbox in under 2 minutes — no Google Cloud Console needed. Credentials are encrypted with your OS keychain and synced emails stay strictly on this computer."
      >
        <div className="space-y-4">
          {imap?.connectedEmail && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/40 px-3.5 py-2.5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                  <Mail className="size-4 shrink-0 text-primary" />
                  <span className="truncate">{imap.connectedEmail}</span>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                    IMAP + SMTP
                  </span>
                  <span className="rounded-full bg-[var(--success-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--success-strong)]">
                    Connected
                  </span>
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  Last synced: {formatTimestamp(imap.lastSyncedAt)}
                  {imap.syncing || imapSyncing ? ' · Syncing…' : ''}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={imapBusy || mailProgress.active}
                  onClick={handleSyncImap}
                >
                  {imapSyncing ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="size-3.5" />
                  )}
                  {imapSyncing ? 'Syncing…' : 'Sync now'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={imapBusy}
                  onClick={handleDisconnectImap}
                >
                  <Unlink className="size-3.5" />
                  Disconnect
                </button>
              </div>
            </div>
          )}

          {(mailProgress.active || mailProgress.phase === 'done' || mailProgress.phase === 'error') && (
            <MailSyncProgressCard progress={mailProgress} showTriageLink />
          )}

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">Email provider</div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Email provider preset">
              {IMAP_PRESETS.map((item) => {
                const active = preset === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => applyPreset(item.id)}
                    className={cn(
                      'rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors',
                      active
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border bg-background text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                    )}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          {preset === 'gmail' && (
            <div className="rounded-lg border bg-muted/20 p-3 text-xs leading-relaxed text-muted-foreground">
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-foreground">Quick Gmail / Google Workspace App Password setup:</span>
                <a
                  href={GOOGLE_APP_PASSWORDS_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-primary underline underline-offset-4 hover:opacity-80"
                >
                  Open Google App Passwords
                  <ExternalLink className="size-3" />
                </a>
              </div>
              <ol className="list-decimal space-y-0.5 pl-4">
                <li>
                  Ensure <span className="text-foreground">2-Step Verification</span> is enabled on your Google account.
                </li>
                <li>
                  Open{' '}
                  <a
                    href={GOOGLE_APP_PASSWORDS_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="text-foreground underline underline-offset-2"
                  >
                    myaccount.google.com/apppasswords
                  </a>{' '}
                  and generate a 16-character App Password named <span className="text-foreground">BuildTrack</span>.
                </li>
                <li>
                  Paste your email and App Password below, then click <span className="text-foreground">Test &amp; Connect</span>.
                </li>
              </ol>
            </div>
          )}

          {preset === 'fastmail' && (
            <p className="rounded-lg border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
              In Fastmail, create an app password under <span className="text-foreground">Settings → Privacy &amp; Security → Integrations → App Passwords</span> with IMAP &amp; SMTP access.
            </p>
          )}

          {preset === 'icloud' && (
            <p className="rounded-lg border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
              In Apple Account, create an app-specific password under <span className="text-foreground">Sign-In and Security → App-Specific Passwords</span>.
            </p>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Email address">
              <input
                type="email"
                value={imapEmail}
                onChange={(e) => handleImapEmailChange(e.target.value)}
                placeholder="you@company.com"
                spellCheck={false}
                autoComplete="email"
              />
            </Field>

            <Field label={preset === 'gmail' ? 'App Password' : 'App Password / Password'}>
              <input
                type="password"
                value={imapPassword}
                onChange={(e) => setImapPassword(e.target.value)}
                placeholder={
                  imap?.hasPassword
                    ? 'Encrypted on this computer (enter to update or reconnect)'
                    : preset === 'gmail'
                      ? '16-character Google App Password'
                      : 'App-specific password'
                }
                autoComplete="off"
              />
            </Field>
          </div>

          <div className="rounded-lg border bg-muted/15">
            <button
              type="button"
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
              aria-expanded={serverSettingsOpen}
              onClick={() => setServerSettingsOpen((v) => !v)}
            >
              <span className="flex items-center gap-1.5">
                {serverSettingsOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                Server settings
              </span>
              <span className="truncate font-mono text-[11px] font-normal">
                {imapHost || 'IMAP host'}:{imapPort} · {smtpHost || 'SMTP host'}:{smtpPort}
              </span>
            </button>

            {serverSettingsOpen && (
              <div className="space-y-3 border-t px-3 py-3">
                <Field label="Username (optional, defaults to email)">
                  <input
                    value={imapUsername}
                    onChange={(e) => setImapUsername(e.target.value)}
                    placeholder={imapEmail || 'you@company.com'}
                    spellCheck={false}
                  />
                </Field>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <Field label="IMAP host">
                      <input
                        value={imapHost}
                        onChange={(e) => setImapHost(e.target.value)}
                        placeholder="imap.gmail.com"
                        spellCheck={false}
                        className="font-mono text-xs"
                      />
                    </Field>
                  </div>
                  <Field label="IMAP port">
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={imapPort}
                      onChange={(e) => setImapPort(e.target.value)}
                      className="font-mono text-xs"
                    />
                  </Field>
                </div>

                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={imapSecure}
                    onChange={(e) => setImapSecure(e.target.checked)}
                  />
                  Use implicit SSL/TLS for IMAP (port 993)
                </label>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <Field label="SMTP host">
                      <input
                        value={smtpHost}
                        onChange={(e) => setSmtpHost(e.target.value)}
                        placeholder="smtp.gmail.com"
                        spellCheck={false}
                        className="font-mono text-xs"
                      />
                    </Field>
                  </div>
                  <Field label="SMTP port">
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={smtpPort}
                      onChange={(e) => setSmtpPort(e.target.value)}
                      className="font-mono text-xs"
                    />
                  </Field>
                </div>

                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={smtpSecure}
                    onChange={(e) => setSmtpSecure(e.target.checked)}
                  />
                  Use implicit SSL/TLS for SMTP (port 465; uncheck for STARTTLS on 587)
                </label>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <ShieldCheck className="size-3.5 shrink-0" />
              Verifies both IMAP login and SMTP auth before saving.
            </span>
            <button
              type="button"
              className="btn primary"
              disabled={!canConnectImap}
              onClick={handleTestAndConnectImap}
            >
              {imapAction === 'connect' ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Mail className="size-4" />
              )}
              {imapAction === 'connect'
                ? 'Testing connection…'
                : imap?.connectedEmail
                  ? 'Test & Reconnect'
                  : 'Test & Connect'}
            </button>
          </div>

          {!imap?.connectedEmail && !gmail?.connectedEmail && (
            <p className="text-xs text-muted-foreground">
              First sync downloads recent mail in the background (~15–60 seconds) — you can leave
              this page while it runs.
            </p>
          )}

          {imapNotice && (
            <p
              role="status"
              className={cn(
                'text-sm',
                imapNotice.kind === 'error' ? 'text-destructive' : 'text-[var(--success-strong)]',
              )}
            >
              {imapNotice.text}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/25 px-3.5 py-2.5">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-foreground">
                <Cloud className="size-3.5 shrink-0 text-primary" />
                <span>Cross-computer rules &amp; triage sync</span>
                <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-normal text-muted-foreground">
                  {mailStateSync.phase === 'syncing'
                    ? 'Syncing…'
                    : mailStateSync.phase === 'synced'
                      ? `Synced · ${formatTimestamp(mailStateSync.lastSyncedAt)}`
                      : mailStateSync.phase === 'migration-pending'
                        ? 'Local only until migration is applied'
                        : mailStateSync.phase === 'error'
                          ? 'Sync error'
                          : mailStateSync.phase === 'local-only'
                            ? mailStateSync.error || 'Local only'
                            : 'Ready'}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                Syncs your mail rules, thread links, and triage watermarks privately across your own computers. Raw emails never leave this machine.
              </p>
              {mailStateSyncNotice && (
                <p
                  role="status"
                  className={cn(
                    'text-xs',
                    mailStateSyncNotice.kind === 'error'
                      ? 'text-destructive'
                      : 'text-[var(--success-strong)]',
                  )}
                >
                  {mailStateSyncNotice.text}
                </p>
              )}
              {!mailStateSyncNotice && mailStateSync.phase === 'error' && mailStateSync.error && (
                <p role="status" className="text-xs text-destructive">
                  {mailStateSync.error}
                </p>
              )}
            </div>
            <button
              type="button"
              className="btn btn-sm shrink-0"
              disabled={mailStateSync.phase === 'syncing'}
              onClick={async () => {
                setMailStateSyncNotice(null);
                const next = await triggerMailStateSync(true);
                if (next.phase === 'synced') {
                  const s = next.lastSummary;
                  setMailStateSyncNotice({
                    kind: 'ok',
                    text: s && (s.pushed > 0 || s.applied > 0)
                      ? `Synced across your computers (${s.pushed} pushed, ${s.applied} pulled).`
                      : 'Rules, links, and watermarks are up to date across your computers.',
                  });
                } else if (next.phase === 'migration-pending') {
                  setMailStateSyncNotice({
                    kind: 'error',
                    text: 'Local only until the user_mail_state database migration is applied.',
                  });
                } else if (next.phase === 'error') {
                  setMailStateSyncNotice({
                    kind: 'error',
                    text: next.error || 'Could not sync rules across computers.',
                  });
                } else if (next.phase === 'local-only') {
                  setMailStateSyncNotice({
                    kind: 'ok',
                    text: next.error || 'Sign in to BuildTrack cloud to sync rules across computers.',
                  });
                }
              }}
            >
              {mailStateSync.phase === 'syncing' ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              {mailStateSync.phase === 'syncing' ? 'Syncing…' : 'Sync rules across computers'}
            </button>
          </div>
        </div>
      </SettingsCard>

      <section className="card">
        <button
          type="button"
          className="card-head flex w-full items-center justify-between gap-2 text-left"
          aria-expanded={oauthOpen}
          onClick={() => setOauthOpen((v) => !v)}
        >
          <div className="flex items-center gap-2">
            {oauthOpen ? (
              <ChevronDown className="size-4 text-muted-foreground" />
            ) : (
              <ChevronRight className="size-4 text-muted-foreground" />
            )}
            <h2>Advanced: Google Workspace OAuth (BYO Desktop Client)</h2>
          </div>
          {gmail?.connectedEmail && (
            <span className="rounded-full bg-[var(--success-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--success-strong)]">
              Connected: {gmail.connectedEmail}
            </span>
          )}
        </button>

        {oauthOpen && (
          <div className="card-body">
            <p className="form-note mb-4 text-muted-foreground">
              Optional alternative for Google Workspace organizations with App Passwords disabled. Create an Internal Desktop App OAuth client in a{' '}
              <span className="font-medium text-foreground">separate Google Cloud project from Supabase sign-in</span>{' '}
              with the Gmail API enabled. Tokens stay strictly on this computer.
            </p>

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
                      {gmail.syncing || gmailSyncing ? ' · Syncing…' : ''}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={gmailBusy || mailProgress.active}
                      onClick={handleSyncGmail}
                    >
                      {gmailSyncing ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="size-3.5" />
                      )}
                      {gmailSyncing ? 'Syncing…' : 'Sync now'}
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
                <div className="mb-1 font-medium text-foreground">Google Cloud setup (once per company, separate project from Supabase login):</div>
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
                  {gmailAction === 'connect' ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Mail className="size-4" />
                  )}
                  {gmailAction === 'connect'
                    ? 'Waiting for Google sign-in…'
                    : gmail?.connectedEmail
                      ? 'Reconnect Gmail'
                      : 'Connect Gmail'}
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
          </div>
        )}
      </section>

      <SettingsCard
        title="Local Agent Skills (Optional)"
        note="Agents connected to BuildTrack MCP already read company skills live with no local files. Turn this on only if you use local CLI agents and want BuildTrack skills discovered automatically on disk. Only manages buildtrack-* folders — never touches your personal skills."
      >
        <div className="space-y-4">
          {bridge.setLocalSettings && (
            <label className="flex items-center gap-2 text-sm font-medium text-foreground">
              <input
                type="checkbox"
                checked={skillsSyncEnabled}
                disabled={skillsBusy}
                onChange={async (e) => {
                  const enabled = e.target.checked;
                  setSkillsBusy(true);
                  setSkillsNotice(null);
                  try {
                    const updated = await bridge.setLocalSettings!({ skillsSyncEnabled: enabled });
                    setLocalSettings(updated);
                    if (updated.lastSkillsSync) setLastSkills(updated.lastSkillsSync);
                    const folderCount = updated.skillsDirs.length;
                    setSkillsNotice({
                      kind: 'ok',
                      text: enabled
                        ? `Local agent skills sync turned on (${folderCount} folder${folderCount === 1 ? '' : 's'}).`
                        : 'Local disk sync turned off. Connected MCP agents still read company skills live.',
                    });
                  } catch (err) {
                    setSkillsNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
                  } finally {
                    setSkillsBusy(false);
                  }
                }}
              />
              Sync company skills to local agent folders on this computer
            </label>
          )}

          <div
            className={cn(
              'space-y-3 rounded-lg border bg-muted/15 p-3 transition-opacity',
              !skillsSyncEnabled && 'opacity-75',
            )}
          >
            <div className="space-y-2">
              <div className="text-xs font-medium text-muted-foreground">Agent folder presets</div>
              <div className="space-y-1.5">
                {skillPresets.map((item) => {
                  const checked = configuredSkillsDirKeys.has(normalizePathKey(item.path));
                  return (
                    <label
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background px-3 py-2 text-sm transition-colors hover:bg-muted/40"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={skillsBusy || !bridge.setLocalSettings}
                          onChange={(e) => void handleToggleSkillPreset(item.path, e.target.checked)}
                        />
                        <span className="min-w-0">
                          <span className="font-medium text-foreground">{item.label}</span>
                          <span className="ml-1.5 text-xs text-muted-foreground">({item.agents})</span>
                        </span>
                      </span>
                      <code
                        title={item.path}
                        className="truncate rounded bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground"
                      >
                        {shortenHomePath(item.path)}
                      </code>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2 border-t pt-3">
              <div className="text-xs font-medium text-muted-foreground">Custom folders</div>
              {customSkillsDirs.length > 0 && (
                <div className="space-y-1.5">
                  {customSkillsDirs.map((dir) => (
                    <div
                      key={dir}
                      className="flex items-center justify-between gap-2 rounded-md border bg-background px-3 py-1.5"
                    >
                      <code
                        title={dir}
                        className="min-w-0 flex-1 truncate font-mono text-xs text-foreground"
                      >
                        {shortenHomePath(dir)}
                      </code>
                      {bridge.setLocalSettings && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={skillsBusy}
                          onClick={() => void handleRemoveCustomSkillDir(dir)}
                        >
                          <X className="size-3.5" />
                          Remove
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {bridge.setLocalSettings && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={customSkillDir}
                    onChange={(e) => setCustomSkillDir(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && customSkillDir.trim() && !skillsBusy) {
                        e.preventDefault();
                        void handleAddCustomSkillDir();
                      }
                    }}
                    placeholder="~/.codex/skills or /path/to/skills"
                    spellCheck={false}
                    className="min-w-0 flex-1 font-mono text-xs"
                    disabled={skillsBusy}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={skillsBusy || !customSkillDir.trim()}
                    onClick={() => void handleAddCustomSkillDir()}
                  >
                    <Plus className="size-3.5" />
                    Add folder
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-muted-foreground">
              {skillsSyncEnabled
                ? lastSkills
                  ? (() => {
                      const folderCount = (lastSkills.skillsDirs ?? [lastSkills.skillsDir]).length;
                      return `Synced ${lastSkills.skills.length} skill${lastSkills.skills.length === 1 ? '' : 's'} to ${folderCount} folder${folderCount === 1 ? '' : 's'} (${lastSkills.written} updated · ${lastSkills.unchanged} unchanged${lastSkills.removed ? ` · ${lastSkills.removed} removed` : ''})`;
                    })()
                  : configuredSkillsDirs.length > 0
                    ? `Will sync company skills to ${configuredSkillsDirs.length} folder${configuredSkillsDirs.length === 1 ? '' : 's'} whenever Settings → Agents changes.`
                    : 'Select at least one folder above to sync company skills.'
                : 'Local disk sync is off. Connected MCP agents still read company skills live.'}
            </div>
            {bridge.syncSkillsNow && (
              <button
                type="button"
                className="btn primary"
                disabled={skillsBusy || configuredSkillsDirs.length === 0}
                onClick={async () => {
                  setSkillsBusy(true);
                  setSkillsNotice(null);
                  try {
                    const res = await bridge.syncSkillsNow!({ db });
                    setLastSkills(res);
                    const folderCount = (res.skillsDirs ?? [res.skillsDir]).length;
                    setSkillsNotice({
                      kind: 'ok',
                      text: `Synced ${res.skills.length} skill${res.skills.length === 1 ? '' : 's'} to ${folderCount} folder${folderCount === 1 ? '' : 's'}.`,
                    });
                  } catch (err) {
                    setSkillsNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
                  } finally {
                    setSkillsBusy(false);
                  }
                }}
              >
                <FolderSync className="size-4" />
                Sync now
              </button>
            )}
          </div>

          {skillsNotice && (
            <p
              role="status"
              className={cn(
                'text-sm',
                skillsNotice.kind === 'error' ? 'text-destructive' : 'text-[var(--success-strong)]',
              )}
            >
              {skillsNotice.text}
            </p>
          )}
        </div>
      </SettingsCard>

      <SettingsCard
        title="Optional: Offline Markdown Job Mirror (~/BuildTrack/)"
        note="Off by default so agents always read live job data from BuildTrack's hosted MCP server instead of stale local snapshots. Turn this on only if you want a local read-only Markdown copy of jobs and contacts."
      >
        <div className="space-y-3">
          {bridge.setLocalSettings && (
            <label className="flex items-center gap-2 text-sm text-foreground">
              <input
                type="checkbox"
                checked={localSettings?.mirrorEnabled ?? false}
                disabled={mirrorBusy}
                onChange={async (e) => {
                  const enabled = e.target.checked;
                  setMirrorBusy(true);
                  setMirrorNotice(null);
                  try {
                    const updated = await bridge.setLocalSettings!({ mirrorEnabled: enabled });
                    setLocalSettings(updated);
                    setMirrorNotice({
                      kind: 'ok',
                      text: enabled
                        ? 'Background Markdown job mirror enabled.'
                        : 'Background Markdown job mirror turned off (agents will use live server MCP).',
                    });
                  } catch (err) {
                    setMirrorNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
                  } finally {
                    setMirrorBusy(false);
                  }
                }}
              />
              Enable automatic background Markdown job mirror
            </label>
          )}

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
                : localSettings?.mirrorEnabled
                  ? 'Changes mirror automatically within ~1.5 seconds.'
                  : 'Automatic mirroring is off (manual one-off sync still works).'}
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
                className="btn"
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
        title="Local MCP Server — Private Mail & Triage (127.0.0.1)"
        note="Bound strictly to 127.0.0.1 with a local bearer token stored in mode 0600. Exposes private local email & triage tools only — live BuildTrack CRM reads and writes go through the hosted /mcp server so agents never act on stale snapshots."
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
            Local MCP server is not running. Restart BuildTrack Local Companion from your tray menu to initialize it.
          </p>
        )}
      </SettingsCard>

      <SettingsCard
        title="Downloads & Share"
        note="Share this public link with teammates so they can install BuildTrack Local Companion for Mac, Windows, or Linux in one click."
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
  const bridge = useDesktopBridge();
  if (!bridge) return <WebDesktopInstall />;
  return <DesktopRuntimeSettings bridge={bridge} />;
}
