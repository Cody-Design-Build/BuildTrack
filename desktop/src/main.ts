import { app, BrowserWindow, dialog, ipcMain, safeStorage, session, shell } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FilesRefused, type AgentContext } from '../../src/agent/sdk';
import { createSkillGate } from '../../src/agent/skill-gate';
import type { Db } from '../../src/data';
import type {
  DesktopGmailConfig,
  DesktopImapConfig,
  DesktopMcpInfo,
  DesktopUpdateState,
  LocalMailAccount,
  MailSyncNowResult,
  MailSyncProgress,
} from '../../src/desktop';
import { renderMirror } from '../../src/mirror/render';
import { activeOf, normalizeChoices } from '../../src/plugins/activation';
import { PLUGIN_BASES } from '../../src/plugins/bases';
import { allBases } from '../../src/plugins/installed';
import { readyDb, seed } from '../../src/seed';
import { startAuthHandoffServer, type AuthHandoffServerHandle } from './auth-handoff';
import { createAuthSessionStore } from './auth-storage';
import {
  checkForDesktopUpdate,
  createIdleDesktopUpdateState,
  downloadReleaseAsset,
} from './updater';
import { openLocalDb, type LocalDb } from './db';
import { createIpcHandlers, DESKTOP_CHANNELS, isAllowedExternalUrl, type CreateIpcOptions } from './ipc';
import { findCandidateThreadsForRecord } from './mail/candidates';
import { createGmailProvider } from './mail/gmail';
import { createImapProvider, testImapAndSmtpConnection } from './mail/imap';
import { createImapSecretStore, type ImapCredentials, type ImapSecretStore } from './mail/imap-secrets';
import {
  createLocalSecretStore,
  createRefreshingTokenGetter,
  runLoopbackOAuth,
  type LocalSecretStore,
  type SecretCryptoAdapter,
} from './mail/oauth';
import { emailSourceRef, type MailProvider } from './mail/provider';
import { evaluateMailRules } from './mail/rules';
import { syncMailAccount } from './mail/sync';
import { localMailTools } from './mail/tools';
import { ensureLocalToken, startLocalMcpServer, type LocalMcpServerHandle } from './mcp';
import { syncMirror } from './mirror';

const __dirname = dirname(fileURLToPath(import.meta.url));

const DEFAULT_APP_URL = 'https://app.buildtrack.run';
const ALLOWED_APP_ORIGINS = new Set<string>([
  'https://app.buildtrack.run',
  'https://demo.buildtrack.run',
]);
const BACKGROUND_MAIL_SYNC_MS = 2 * 60 * 1000;
const DESKTOP_UPDATE_CHECK_MS = 30 * 60 * 1000;
const GMAIL_CLIENT_ID_KEY = 'gmailClientId';
const LOCAL_MCP_PORT_KEY = 'localMcpPort';

let localDb: LocalDb | null = null;
let mcpServer: LocalMcpServerHandle | null = null;
let mailSyncTimer: ReturnType<typeof setInterval> | null = null;
let desktopUpdateInitTimer: ReturnType<typeof setTimeout> | null = null;
let desktopUpdateTimer: ReturnType<typeof setInterval> | null = null;
let mainWindow: BrowserWindow | null = null;
let activeAuthHandoff: AuthHandoffServerHandle | null = null;

function parseHttpUrl(raw: string, envName: string): string {
  const parsed = new URL(raw);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${envName} must use http: or https: (got ${parsed.protocol})`);
  }
  return parsed.toString();
}

function resolveAppUrl(): string | null {
  if (process.env.BUILDTRACK_LOCAL_WEB === '1') return null;

  const devEnv = process.env.BUILDTRACK_DEV_URL?.trim();
  if (devEnv) return parseHttpUrl(devEnv, 'BUILDTRACK_DEV_URL');
  if (process.argv.includes('--dev')) return 'http://localhost:5173';

  const appEnv = process.env.BUILDTRACK_APP_URL?.trim();
  if (appEnv) return parseHttpUrl(appEnv, 'BUILDTRACK_APP_URL');

  return DEFAULT_APP_URL;
}

function resolveWebIndexPath(): string {
  const candidates = [
    join(__dirname, '../web/index.html'),
    join(__dirname, '../../dist/index.html'),
    join(__dirname, '../dist/index.html'),
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[1];
}

function isSameAppOrigin(targetUrl: string, appUrl: string | null): boolean {
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol === 'file:') return true;
    if (ALLOWED_APP_ORIGINS.has(parsed.origin)) return true;
    if (appUrl && parsed.origin === new URL(appUrl).origin) return true;
    return false;
  } catch {
    return false;
  }
}

function createSafeStorageAdapter(): SecretCryptoAdapter | undefined {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return {
        encrypt: (plaintext: string) => safeStorage.encryptString(plaintext),
        decrypt: (ciphertext: Buffer | string) =>
          safeStorage.decryptString(
            Buffer.isBuffer(ciphertext) ? ciphertext : Buffer.from(ciphertext, 'base64'),
          ),
      };
    }
  } catch (err) {
    console.warn('[desktop] safeStorage unavailable, falling back to 0600 file:', err);
  }
  return undefined;
}

function parseSavedPort(raw: string | null): number {
  if (!raw) return 0;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : 0;
}

function registerIpc(db: LocalDb, dbPath: string, hooks: CreateIpcOptions): void {
  const handlers = createIpcHandlers(db, { version: app.getVersion(), dbPath }, hooks);
  ipcMain.handle(DESKTOP_CHANNELS.ping, () => handlers.ping());
  ipcMain.handle(DESKTOP_CHANNELS.getStatus, () => handlers.getStatus());
  ipcMain.handle(DESKTOP_CHANNELS.getWorkspacePath, () => handlers.getWorkspacePath());
  ipcMain.handle(DESKTOP_CHANNELS.setWorkspacePath, (_event, path) => handlers.setWorkspacePath(path));
  ipcMain.handle(DESKTOP_CHANNELS.listTriage, (_event, options) => handlers.listTriage(options));
  ipcMain.handle(DESKTOP_CHANNELS.resolveTriage, (_event, id, resolution) =>
    handlers.resolveTriage(id, resolution),
  );
  ipcMain.handle(DESKTOP_CHANNELS.listThreads, (_event, options) => handlers.listThreads(options));
  ipcMain.handle(DESKTOP_CHANNELS.getThreadMessages, (_event, threadId) =>
    handlers.getThreadMessages(threadId),
  );
  ipcMain.handle(DESKTOP_CHANNELS.sendReply, (_event, input) => handlers.sendReply(input));
  ipcMain.handle(DESKTOP_CHANNELS.linkThread, (_event, threadId, link) =>
    handlers.linkThread(threadId, link),
  );
  ipcMain.handle(DESKTOP_CHANNELS.listMailRules, () => handlers.listMailRules());
  ipcMain.handle(DESKTOP_CHANNELS.addMailRule, (_event, input) => handlers.addMailRule(input));
  ipcMain.handle(DESKTOP_CHANNELS.deleteMailRule, (_event, id) => handlers.deleteMailRule(id));
  ipcMain.handle(DESKTOP_CHANNELS.linkThreadRecord, (_event, input) => handlers.linkThreadRecord(input));
  ipcMain.handle(DESKTOP_CHANNELS.unlinkThreadRecord, (_event, input) =>
    handlers.unlinkThreadRecord(input),
  );
  ipcMain.handle(DESKTOP_CHANNELS.listThreadLinks, (_event, threadId) =>
    handlers.listThreadLinks(threadId),
  );
  ipcMain.handle(DESKTOP_CHANNELS.listLinkedThreadsForRecord, (_event, input) =>
    handlers.listLinkedThreadsForRecord(input),
  );
  ipcMain.handle(DESKTOP_CHANNELS.listCandidateThreadsForRecord, (_event, input) =>
    handlers.listCandidateThreadsForRecord(input),
  );
  ipcMain.handle(DESKTOP_CHANNELS.markThreadTriaged, (_event, threadId) =>
    handlers.markThreadTriaged(threadId),
  );
  ipcMain.handle(DESKTOP_CHANNELS.getMcpInfo, () => handlers.getMcpInfo());
  ipcMain.handle(DESKTOP_CHANNELS.getImapConfig, () => handlers.getImapConfig());
  ipcMain.handle(DESKTOP_CHANNELS.testAndConnectImap, (_event, input) =>
    handlers.testAndConnectImap(input),
  );
  ipcMain.handle(DESKTOP_CHANNELS.disconnectImap, () => handlers.disconnectImap());
  ipcMain.handle(DESKTOP_CHANNELS.syncMailNow, () => handlers.syncMailNow());
  ipcMain.handle(DESKTOP_CHANNELS.getMailSyncProgress, () => handlers.getMailSyncProgress());
  ipcMain.handle(DESKTOP_CHANNELS.getGmailConfig, () => handlers.getGmailConfig());
  ipcMain.handle(DESKTOP_CHANNELS.setGmailConfig, (_event, input) => handlers.setGmailConfig(input));
  ipcMain.handle(DESKTOP_CHANNELS.connectGmail, () => handlers.connectGmail());
  ipcMain.handle(DESKTOP_CHANNELS.disconnectGmail, () => handlers.disconnectGmail());
  ipcMain.handle(DESKTOP_CHANNELS.syncGmailNow, () => handlers.syncGmailNow());
  ipcMain.handle(DESKTOP_CHANNELS.syncMirrorNow, (_event, snapshot) => handlers.syncMirrorNow(snapshot));
  ipcMain.handle(DESKTOP_CHANNELS.pushDbSnapshot, (_event, snapshot) => handlers.pushDbSnapshot(snapshot));
  ipcMain.handle(DESKTOP_CHANNELS.beginAuthHandoff, () => handlers.beginAuthHandoff());
  ipcMain.handle(DESKTOP_CHANNELS.finishAuthHandoff, (_event, input) =>
    handlers.finishAuthHandoff(input),
  );
  ipcMain.handle(DESKTOP_CHANNELS.cancelAuthHandoff, () => handlers.cancelAuthHandoff());
  ipcMain.handle(DESKTOP_CHANNELS.authStorageGet, (_event, key) => handlers.authStorageGet(key));
  ipcMain.handle(DESKTOP_CHANNELS.authStorageSet, (_event, key, value) =>
    handlers.authStorageSet(key, value),
  );
  ipcMain.handle(DESKTOP_CHANNELS.authStorageRemove, (_event, key) =>
    handlers.authStorageRemove(key),
  );
  ipcMain.handle(DESKTOP_CHANNELS.getDesktopUpdateState, () => handlers.getDesktopUpdateState());
  ipcMain.handle(DESKTOP_CHANNELS.checkDesktopUpdate, () => handlers.checkDesktopUpdate());
  ipcMain.handle(DESKTOP_CHANNELS.installDesktopUpdate, () => handlers.installDesktopUpdate());
  ipcMain.handle(DESKTOP_CHANNELS.listLocalRoots, () => handlers.listLocalRoots());
  ipcMain.handle(DESKTOP_CHANNELS.pickAndAddLocalRoot, () => handlers.pickAndAddLocalRoot());
  ipcMain.handle(DESKTOP_CHANNELS.removeLocalRoot, (_event, rootId) =>
    handlers.removeLocalRoot(rootId),
  );
  ipcMain.handle(DESKTOP_CHANNELS.listLocalDir, (_event, input) => handlers.listLocalDir(input));
  ipcMain.handle(DESKTOP_CHANNELS.readLocalFilePreview, (_event, filePath) =>
    handlers.readLocalFilePreview(filePath),
  );
  ipcMain.handle(DESKTOP_CHANNELS.readLocalFileBytes, (_event, filePath) =>
    handlers.readLocalFileBytes(filePath),
  );
  ipcMain.handle(DESKTOP_CHANNELS.openLocalPath, (_event, targetPath) =>
    handlers.openLocalPath(targetPath),
  );
  ipcMain.handle(DESKTOP_CHANNELS.revealLocalPath, (_event, targetPath) =>
    handlers.revealLocalPath(targetPath),
  );
}

function createMainWindow(): BrowserWindow {
  const appUrl = resolveAppUrl();
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    title: 'BuildTrack',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (isSameAppOrigin(url, appUrl)) return;
    event.preventDefault();
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
  });

  const loadLocalWeb = (): void => {
    const indexPath = resolveWebIndexPath();
    if (existsSync(indexPath)) {
      void win.loadFile(indexPath);
    }
  };

  if (appUrl) {
    void win.loadURL(appUrl).catch((err) => {
      console.warn(`[desktop] Failed to load ${appUrl}, falling back to local web bundle:`, err);
      loadLocalWeb();
    });
  } else {
    loadLocalWeb();
  }

  mainWindow = win;
  win.on('close', () => {
    try {
      session.defaultSession.flushStorageData();
    } catch {
      /* ignore */
    }
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  return win;
}

function activePluginsOf(db: Db) {
  return activeOf(allBases(PLUGIN_BASES, db), normalizeChoices(db.plugins));
}

function defaultWorkspacePath(): string {
  return join(homedir(), 'BuildTrack');
}

function createIdleMailSyncProgress(): MailSyncProgress {
  return {
    active: false,
    provider: null,
    phase: 'idle',
    folder: null,
    processed: 0,
    total: 0,
    messagesSynced: 0,
    threadsSynced: 0,
    ignoredSkipped: 0,
    startedAt: null,
    finishedAt: null,
    error: null,
  };
}

app.whenReady().then(async () => {
  try {
    app.setAsDefaultProtocolClient('buildtrack');
  } catch (err) {
    console.warn('[desktop] Could not register buildtrack:// protocol:', err);
  }

  const userData = app.getPath('userData');
  const dbPath = join(userData, 'local.db');
  const db = openLocalDb(dbPath);
  localDb = db;

  if (!db.getSetting('workspacePath')) {
    db.setSetting('workspacePath', defaultWorkspacePath());
  }

  const cryptoAdapter = createSafeStorageAdapter();
  const secretStore: LocalSecretStore = createLocalSecretStore(
    join(userData, 'gmail-tokens.json'),
    cryptoAdapter,
  );
  const imapSecretStore: ImapSecretStore = createImapSecretStore(
    join(userData, 'imap-credentials.json'),
    cryptoAdapter,
  );
  const authSessionStore = createAuthSessionStore(join(userData, 'auth-session.json'));
  const flushBrowserStorage = (): void => {
    try {
      session.defaultSession.flushStorageData();
    } catch {
      /* ignore */
    }
  };

  let latestDb: Db = seed();
  let cachedProvider: MailProvider | undefined;
  let cachedProviderKey = '';
  let providerGeneration = 0;
  let syncingProvider: 'imap' | 'gmail' | null = null;
  let inFlightMailSync: Promise<MailSyncNowResult> | null = null;
  let mailSyncProgress: MailSyncProgress = createIdleMailSyncProgress();
  let lastProgressBroadcastAt = 0;
  let desktopUpdateState: DesktopUpdateState = createIdleDesktopUpdateState(app.getVersion());
  let pendingUpdateDownloadUrl: string | null = null;
  let inFlightUpdateInstall: Promise<DesktopUpdateState> | null = null;
  let lastUpdateBroadcastAt = 0;
  let mcpToken: string | null = null;

  const updateDesktopUpdateState = (
    patch: Partial<DesktopUpdateState>,
    opts?: { force?: boolean },
  ): DesktopUpdateState => {
    const prevPhase = desktopUpdateState.phase;
    desktopUpdateState = { ...desktopUpdateState, ...patch };
    const phaseChanged = patch.phase !== undefined && patch.phase !== prevPhase;
    const nowMs = Date.now();
    if (opts?.force || phaseChanged || nowMs - lastUpdateBroadcastAt >= 100) {
      lastUpdateBroadcastAt = nowMs;
      const snapshot: DesktopUpdateState = { ...desktopUpdateState };
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send('desktop:updateState', snapshot);
        }
      }
    }
    return { ...desktopUpdateState };
  };

  const runCheckDesktopUpdate = async (silent = false): Promise<DesktopUpdateState> => {
    if (desktopUpdateState.phase === 'downloading' || desktopUpdateState.phase === 'installing') {
      return { ...desktopUpdateState };
    }
    if (!silent) {
      updateDesktopUpdateState({ phase: 'checking', error: null }, { force: true });
    }
    try {
      const checked = await checkForDesktopUpdate({
        currentVersion: app.getVersion(),
        env: {
          platform: process.platform,
          arch: process.arch,
          appImagePath: process.env.APPIMAGE,
        },
      });
      pendingUpdateDownloadUrl = checked.downloadUrl;
      return updateDesktopUpdateState(checked.state, { force: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (silent) {
        console.warn('[desktop] Background update check failed:', message);
        return { ...desktopUpdateState };
      }
      return updateDesktopUpdateState(
        { phase: 'error', checkedAt: new Date().toISOString(), error: message },
        { force: true },
      );
    }
  };

  const runInstallDesktopUpdate = async (): Promise<DesktopUpdateState> => {
    if (inFlightUpdateInstall) return inFlightUpdateInstall;
    inFlightUpdateInstall = (async () => {
      if (!pendingUpdateDownloadUrl || !desktopUpdateState.assetName || !desktopUpdateState.installMode) {
        const checked = await runCheckDesktopUpdate(false);
        if (checked.phase !== 'available' || !pendingUpdateDownloadUrl || !checked.assetName || !checked.installMode) {
          return checked;
        }
      }

      const url = pendingUpdateDownloadUrl!;
      const assetName = desktopUpdateState.assetName!;
      const installMode = desktopUpdateState.installMode!;
      const appImagePath = process.env.APPIMAGE?.trim() || null;

      let destPath: string;
      if (installMode === 'self-replace') {
        if (!appImagePath) {
          throw new Error('APPIMAGE path is not available for in-place update.');
        }
        destPath = appImagePath;
      } else if (installMode === 'download-and-run') {
        destPath = join(app.getPath('temp'), assetName);
      } else {
        destPath = join(app.getPath('downloads'), assetName);
      }

      updateDesktopUpdateState(
        {
          phase: 'downloading',
          downloadedBytes: 0,
          percent: 0,
          downloadedPath: null,
          error: null,
        },
        { force: true },
      );

      try {
        const downloaded = await downloadReleaseAsset({
          url,
          destPath,
          expectedBytes: desktopUpdateState.totalBytes,
          executable: installMode === 'self-replace',
          onProgress: (downloadedBytes, totalBytes, percent) => {
            updateDesktopUpdateState({
              phase: 'downloading',
              downloadedBytes,
              totalBytes,
              percent,
              error: null,
            });
          },
        });

        updateDesktopUpdateState(
          {
            phase: 'installing',
            downloadedBytes: downloaded.bytes,
            totalBytes: downloaded.bytes,
            percent: 100,
            downloadedPath: downloaded.destPath,
            error: null,
          },
          { force: true },
        );

        flushBrowserStorage();

        if (installMode === 'self-replace') {
          app.relaunch({ execPath: downloaded.destPath, args: process.argv.slice(1) });
          setTimeout(() => app.quit(), 250);
          return { ...desktopUpdateState };
        }

        if (installMode === 'download-and-run') {
          const child = spawn(downloaded.destPath, [], {
            detached: true,
            stdio: 'ignore',
          });
          child.unref();
          setTimeout(() => app.quit(), 250);
          return { ...desktopUpdateState };
        }

        const openErr = await shell.openPath(downloaded.destPath);
        if (openErr) {
          throw new Error(`Downloaded to ${downloaded.destPath}, but could not open it: ${openErr}`);
        }
        return updateDesktopUpdateState(
          {
            phase: 'downloaded',
            downloadedPath: downloaded.destPath,
            error: null,
          },
          { force: true },
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return updateDesktopUpdateState({ phase: 'error', error: message }, { force: true });
      }
    })().finally(() => {
      inFlightUpdateInstall = null;
    });
    return inFlightUpdateInstall;
  };

  const updateMailSyncProgress = (
    patch: Partial<MailSyncProgress>,
    opts?: { force?: boolean },
  ): void => {
    const prevPhase = mailSyncProgress.phase;
    const prevActive = mailSyncProgress.active;
    const prevFolder = mailSyncProgress.folder;
    mailSyncProgress = { ...mailSyncProgress, ...patch };

    const phaseChanged = patch.phase !== undefined && patch.phase !== prevPhase;
    const activeChanged = patch.active !== undefined && patch.active !== prevActive;
    const folderChanged = patch.folder !== undefined && patch.folder !== prevFolder;
    const isEdgeItem =
      mailSyncProgress.phase === 'downloading' &&
      (mailSyncProgress.processed === 0 ||
        mailSyncProgress.processed === 1 ||
        (mailSyncProgress.total > 0 && mailSyncProgress.processed >= mailSyncProgress.total));

    const nowMs = Date.now();
    if (
      opts?.force ||
      phaseChanged ||
      activeChanged ||
      folderChanged ||
      isEdgeItem ||
      nowMs - lastProgressBroadcastAt >= 100
    ) {
      lastProgressBroadcastAt = nowMs;
      const snapshot: MailSyncProgress = { ...mailSyncProgress };
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send('desktop:mailSyncProgress', snapshot);
        }
      }
    }
  };

  const getImapAccount = (): LocalMailAccount | null =>
    db.listAccounts().find((a) => a.provider === 'imap') ?? null;

  const getGmailAccount = (): LocalMailAccount | null =>
    db.listAccounts().find((a) => a.provider === 'gmail') ?? null;

  const getActiveMailAccount = (preferred?: 'imap' | 'gmail'): LocalMailAccount | null => {
    if (preferred === 'imap') return getImapAccount();
    if (preferred === 'gmail') return getGmailAccount();
    const candidates = db
      .listAccounts()
      .filter((a) => a.provider === 'imap' || a.provider === 'gmail')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return candidates[0] ?? null;
  };

  const resetProviderCache = (): void => {
    cachedProvider = undefined;
    cachedProviderKey = '';
    providerGeneration++;
  };

  const getMailProvider = (preferred?: 'imap' | 'gmail'): MailProvider | undefined => {
    const acct = getActiveMailAccount(preferred);
    if (!acct) {
      resetProviderCache();
      return undefined;
    }

    if (acct.provider === 'imap') {
      let creds: ImapCredentials | null = null;
      try {
        creds = imapSecretStore.load();
      } catch (err) {
        console.warn('[desktop] Could not load IMAP credentials:', err);
        return undefined;
      }
      if (!creds?.password) {
        return undefined;
      }
      const key = `imap:${acct.id}:${acct.email}:${providerGeneration}`;
      if (cachedProvider && cachedProviderKey === key) return cachedProvider;

      cachedProvider = createImapProvider({
        credentials: creds,
        shouldIgnoreHeader: (candidate) =>
          evaluateMailRules(db.listMailRules(), candidate)?.action === 'ignore',
      });
      cachedProviderKey = key;
      return cachedProvider;
    }

    if (acct.provider === 'gmail') {
      const clientId = db.getSetting(GMAIL_CLIENT_ID_KEY)?.trim() ?? '';
      let secrets: ReturnType<LocalSecretStore['load']> = null;
      try {
        secrets = secretStore.load();
      } catch (err) {
        console.warn('[desktop] Could not load Gmail secrets:', err);
        return undefined;
      }
      if (!clientId || !secrets?.accessToken) {
        return undefined;
      }
      const key = `gmail:${acct.id}:${acct.email}:${clientId}:${providerGeneration}`;
      if (cachedProvider && cachedProviderKey === key) return cachedProvider;

      const accessToken = createRefreshingTokenGetter({
        store: secretStore,
        clientId,
        clientSecret: secrets.clientSecret,
      });
      cachedProvider = createGmailProvider({ email: acct.email, accessToken });
      cachedProviderKey = key;
      return cachedProvider;
    }

    return undefined;
  };

  const runMirrorSync = (snapshotDb: Db) => {
    const workspacePath = db.getSetting('workspacePath') ?? defaultWorkspacePath();
    const rendered = renderMirror(snapshotDb, activePluginsOf(snapshotDb));
    const res = syncMirror(workspacePath, rendered);
    return { ...res, workspacePath };
  };

  const runMailSync = async (preferred?: 'imap' | 'gmail'): Promise<MailSyncNowResult> => {
    if (inFlightMailSync) return inFlightMailSync;
    const acct = getActiveMailAccount(preferred);
    const provider = getMailProvider(preferred);
    if (!acct || !provider) {
      throw new Error(
        preferred === 'gmail'
          ? 'Gmail is not connected. Connect Gmail in Settings → Desktop first.'
          : 'No email account is connected. Connect Email in Settings → Desktop first.',
      );
    }
    syncingProvider = provider.kind;
    updateMailSyncProgress(
      {
        active: true,
        provider: provider.kind,
        phase: 'connecting',
        folder: null,
        processed: 0,
        total: 0,
        messagesSynced: 0,
        threadsSynced: 0,
        ignoredSkipped: 0,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        error: null,
      },
      { force: true },
    );

    inFlightMailSync = syncMailAccount(db, provider, { id: acct.id, email: acct.email }, (event) => {
      updateMailSyncProgress({
        active: true,
        provider: provider.kind,
        phase: event.phase,
        ...(event.folder !== undefined ? { folder: event.folder } : {}),
        ...(event.processed !== undefined ? { processed: event.processed } : {}),
        ...(event.total !== undefined ? { total: event.total } : {}),
        ...(event.ignoredSkipped !== undefined ? { ignoredSkipped: event.ignoredSkipped } : {}),
        error: null,
      });
    })
      .then((res) => {
        updateMailSyncProgress(
          {
            active: false,
            provider: provider.kind,
            phase: 'done',
            messagesSynced: res.messagesSynced,
            threadsSynced: res.threadsSynced,
            finishedAt: new Date().toISOString(),
            error: null,
          },
          { force: true },
        );
        return res;
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        updateMailSyncProgress(
          {
            active: false,
            provider: provider.kind,
            phase: 'error',
            finishedAt: new Date().toISOString(),
            error: message,
          },
          { force: true },
        );
        throw err;
      })
      .finally(() => {
        syncingProvider = null;
        inFlightMailSync = null;
      });
    return inFlightMailSync;
  };

  const loadContext = async (): Promise<AgentContext> => {
    const acct = getActiveMailAccount();
    const firstTeam = latestDb.team[0];
    const user = {
      email: acct?.email ?? firstTeam?.email ?? 'desktop@local',
      name: firstTeam?.name ?? 'Desktop User',
    };
    return {
      db: latestDb,
      plugins: activePluginsOf(latestDb),
      company: { id: 'local', name: latestDb.companyName || 'BuildTrack' },
      user,
      save: async (next) => {
        latestDb = next;
        try {
          runMirrorSync(next);
        } catch (err) {
          console.warn('[desktop] Mirror sync after MCP save failed:', err);
        }
      },
      rpc: async () => null as never,
      history: async () => [],
      hasPdf: false,
      pdf: async () => {
        throw new Error('PDF generation is not available on the local desktop MCP server.');
      },
      templates: async () => {
        throw new Error('Document templates are not available on the local desktop MCP server.');
      },
      files: async () => {
        throw new FilesRefused('not_configured', 'Cloud Files service is not configured on the local MCP server.');
      },
    };
  };

  // Start local 127.0.0.1 MCP server with SkillGate and localMailTools
  try {
    mcpToken = ensureLocalToken(join(userData, 'mcp-token'));
    const savedPort = parseSavedPort(db.getSetting(LOCAL_MCP_PORT_KEY));
    const startWithPort = (port: number) =>
      startLocalMcpServer({
        host: '127.0.0.1',
        port,
        token: mcpToken!,
        gate: createSkillGate(),
        loadContext,
        extraTools: () =>
          localMailTools({
            localDb: db,
            provider: getMailProvider(),
            ownEmail: getActiveMailAccount()?.email,
          }),
      });

    try {
      mcpServer = await startWithPort(savedPort);
    } catch (err) {
      if (savedPort !== 0) {
        console.warn(`[desktop] Saved MCP port ${savedPort} unavailable, falling back to ephemeral port:`, err);
        mcpServer = await startWithPort(0);
      } else {
        throw err;
      }
    }
    db.setSetting(LOCAL_MCP_PORT_KEY, String(mcpServer.port));
  } catch (err) {
    console.error('[desktop] Failed to start local MCP server:', err);
    mcpServer = null;
  }

  const hooks: CreateIpcOptions = {
    onListCandidateThreadsForRecord(input) {
      return findCandidateThreadsForRecord(db, latestDb, input.collection, input.recordId, {
        ownEmail: getActiveMailAccount()?.email,
        limit: input.limit,
      });
    },

    onGetMcpInfo(): DesktopMcpInfo {
      return {
        running: mcpServer !== null,
        url: mcpServer?.url ?? null,
        token: mcpServer ? mcpToken : null,
        port: mcpServer?.port ?? null,
      };
    },

    onGetImapConfig(): DesktopImapConfig {
      const acct = getImapAccount();
      let saved: ImapCredentials | null = null;
      try {
        saved = imapSecretStore.load();
      } catch {
        saved = null;
      }
      return {
        connectedEmail: acct?.email ?? null,
        imapHost: saved?.imapHost ?? 'imap.gmail.com',
        imapPort: saved?.imapPort ?? 993,
        imapSecure: saved?.imapSecure ?? true,
        smtpHost: saved?.smtpHost ?? 'smtp.gmail.com',
        smtpPort: saved?.smtpPort ?? 465,
        smtpSecure: saved?.smtpSecure ?? true,
        username: saved?.username ?? saved?.email ?? acct?.email ?? '',
        preset: saved?.preset ?? 'gmail',
        hasPassword: Boolean(saved?.password),
        lastSyncedAt: acct?.updatedAt ?? null,
        syncing: syncingProvider === 'imap',
      };
    },

    async onTestAndConnectImap(input) {
      const creds: ImapCredentials = {
        email: input.email.trim(),
        imapHost: input.imapHost.trim(),
        imapPort: input.imapPort,
        imapSecure: input.imapSecure,
        smtpHost: input.smtpHost.trim(),
        smtpPort: input.smtpPort,
        smtpSecure: input.smtpSecure,
        username: (input.username?.trim() || input.email.trim()),
        password: input.password,
        preset: input.preset ?? 'custom',
      };

      updateMailSyncProgress(
        {
          active: true,
          provider: 'imap',
          phase: 'testing',
          folder: null,
          processed: 0,
          total: 0,
          messagesSynced: 0,
          threadsSynced: 0,
          ignoredSkipped: 0,
          startedAt: new Date().toISOString(),
          finishedAt: null,
          error: null,
        },
        { force: true },
      );

      let sentFolder: string | null = null;
      try {
        const tested = await testImapAndSmtpConnection(creds);
        sentFolder = tested.sentFolder;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        updateMailSyncProgress(
          {
            active: false,
            provider: 'imap',
            phase: 'error',
            finishedAt: new Date().toISOString(),
            error: message,
          },
          { force: true },
        );
        throw err;
      }

      imapSecretStore.save(creds);

      const accountId = `imap:${creds.email.toLowerCase()}`;
      const existingAcct = db.listAccounts().find((a) => a.id === accountId);
      for (const acct of db.listAccounts()) {
        if (acct.provider === 'imap' && acct.id !== accountId) {
          db.deleteAccount(acct.id);
        }
      }
      db.upsertAccount({
        id: accountId,
        provider: 'imap',
        email: creds.email,
        syncCursor: existingAcct?.syncCursor ?? null,
        updatedAt: new Date().toISOString(),
      });
      resetProviderCache();

      // Run initial sync in the background so the UI switches to Connected + live progress right away.
      void runMailSync('imap').catch((err) => {
        console.warn('[desktop] Initial IMAP sync after connect failed:', err);
      });

      return { email: creds.email, sentFolder };
    },

    async onDisconnectImap() {
      for (const acct of db.listAccounts()) {
        if (acct.provider === 'imap') db.deleteAccount(acct.id);
      }
      imapSecretStore.delete();
      resetProviderCache();
      if (!mailSyncProgress.active && mailSyncProgress.provider === 'imap') {
        updateMailSyncProgress(createIdleMailSyncProgress(), { force: true });
      }
      return { ok: true };
    },

    async onSyncMailNow() {
      return runMailSync();
    },

    onGetMailSyncProgress(): MailSyncProgress {
      return { ...mailSyncProgress };
    },

    onGetGmailConfig(): DesktopGmailConfig {
      const acct = getGmailAccount();
      let hasClientSecret = false;
      try {
        hasClientSecret = Boolean(secretStore.load()?.clientSecret);
      } catch {
        hasClientSecret = false;
      }
      return {
        clientId: db.getSetting(GMAIL_CLIENT_ID_KEY) ?? '',
        hasClientSecret,
        connectedEmail: acct?.email ?? null,
        lastSyncedAt: acct?.updatedAt ?? null,
        syncing: syncingProvider === 'gmail',
      };
    },

    onSetGmailConfig(input) {
      const existing = secretStore.load() ?? {};
      const nextSecret = input.clientSecret !== undefined ? input.clientSecret : existing.clientSecret;
      if (input.clientSecret !== undefined) {
        secretStore.save({ ...existing, clientSecret: input.clientSecret });
      }
      resetProviderCache();
      return {
        clientId: input.clientId,
        hasClientSecret: Boolean(nextSecret),
      };
    },

    async onConnectGmail() {
      const clientId = db.getSetting(GMAIL_CLIENT_ID_KEY)?.trim() ?? '';
      if (!clientId) {
        throw new Error('Enter your Google Desktop OAuth Client ID before connecting Gmail.');
      }
      const existingSecrets = secretStore.load() ?? {};
      const oauthResult = await runLoopbackOAuth({
        clientId,
        clientSecret: existingSecrets.clientSecret,
        openUrl: (url) => shell.openExternal(url),
      });

      secretStore.save({
        ...existingSecrets,
        accessToken: oauthResult.accessToken,
        refreshToken: oauthResult.refreshToken || existingSecrets.refreshToken,
        expiresAt: oauthResult.expiresAt,
        email: oauthResult.email,
      });

      const accountId = `gmail:${oauthResult.email.toLowerCase()}`;
      const existingAcct = db.listAccounts().find((a) => a.id === accountId);
      db.upsertAccount({
        id: accountId,
        provider: 'gmail',
        email: oauthResult.email,
        syncCursor: existingAcct?.syncCursor ?? null,
        updatedAt: new Date().toISOString(),
      });
      resetProviderCache();

      // Run initial sync in the background so the UI switches to Connected + live progress right away.
      void runMailSync('gmail').catch((err) => {
        console.warn('[desktop] Initial Gmail sync after OAuth failed:', err);
      });

      return { email: oauthResult.email };
    },

    async onDisconnectGmail() {
      for (const acct of db.listAccounts()) {
        if (acct.provider === 'gmail') db.deleteAccount(acct.id);
      }
      const existing = secretStore.load();
      if (existing?.clientSecret) {
        secretStore.save({ clientSecret: existing.clientSecret });
      } else {
        secretStore.delete();
      }
      resetProviderCache();
      if (!mailSyncProgress.active && mailSyncProgress.provider === 'gmail') {
        updateMailSyncProgress(createIdleMailSyncProgress(), { force: true });
      }
      return { ok: true };
    },

    async onSyncGmailNow() {
      return runMailSync('gmail');
    },

    async onSendReply(input) {
      const acct = getActiveMailAccount();
      const provider = getMailProvider();
      if (!acct || !provider) {
        throw new Error('No email account is connected. Connect Email in Settings → Desktop to send replies.');
      }
      const thread = db.getThread(input.threadId);
      const messages = db.listThreadMessages(input.threadId);
      const anchor =
        (input.inReplyTo
          ? messages.find((m) => m.messageId === input.inReplyTo || m.rfcMessageId === input.inReplyTo)
          : undefined) ??
        [...messages].reverse().find((m) => m.direction === 'inbound') ??
        messages[messages.length - 1];

      const ownEmail = acct.email.toLowerCase();
      const to = anchor
        ? anchor.direction === 'inbound'
          ? [anchor.fromAddr]
          : anchor.toAddrs.filter((addr) => !addr.toLowerCase().includes(ownEmail))
        : [];
      const recipients = to.length > 0 ? to : anchor?.toAddrs ?? [];
      if (recipients.length === 0) {
        throw new Error(`Cannot determine reply recipient for thread "${input.threadId}".`);
      }

      const baseSubject = thread?.subject?.trim() ?? '';
      const subject = /^re:/i.test(baseSubject) ? baseSubject : baseSubject ? `Re: ${baseSubject}` : 'Re:';

      const sent = await provider.sendReply({
        threadId: input.threadId,
        to: recipients,
        subject,
        inReplyTo: anchor?.rfcMessageId ?? input.inReplyTo,
        bodyText: input.bodyText,
      });

      const now = new Date().toISOString();
      const rfcId = sent.messageId.includes('@') ? sent.messageId : null;
      db.upsertMessage({
        messageId: sent.messageId,
        sourceRef: emailSourceRef(rfcId ?? `${sent.messageId}@local`),
        threadId: sent.threadId,
        accountId: acct.id,
        fromAddr: acct.email,
        toAddrs: recipients,
        ccAddrs: [],
        date: now,
        direction: 'outbound',
        snippet: input.bodyText.replace(/\s+/g, ' ').trim().slice(0, 160),
        bodyText: input.bodyText,
        attachments: [],
        rfcMessageId: rfcId,
        listUnsubscribe: null,
      });
      if (thread) {
        db.upsertThread({ ...thread, lastDate: now });
      }

      return sent;
    },

    async onSyncMirrorNow(snapshot) {
      latestDb = readyDb(snapshot.db);
      return runMirrorSync(latestDb);
    },

    async onPushDbSnapshot(snapshot) {
      latestDb = readyDb(snapshot.db);
      try {
        runMirrorSync(latestDb);
      } catch (err) {
        console.warn('[desktop] Background mirror sync skipped:', err);
      }
      return { ok: true };
    },

    async onBeginAuthHandoff() {
      if (activeAuthHandoff) {
        const previous = activeAuthHandoff;
        activeAuthHandoff = null;
        await previous.close().catch(() => {});
      }
      const appUrl = resolveAppUrl();
      const allowedOrigins = [
        ...ALLOWED_APP_ORIGINS,
        ...(appUrl ? [new URL(appUrl).origin] : []),
      ];
      const handle = await startAuthHandoffServer({ allowedOrigins });
      activeAuthHandoff = handle;
      return { port: handle.port, nonce: handle.nonce };
    },

    async onFinishAuthHandoff({ authUrl, nonce }) {
      const handle = activeAuthHandoff;
      if (!handle || handle.nonce !== nonce) {
        throw new Error('Sign-in session expired or was superseded. Please try again.');
      }
      try {
        await shell.openExternal(authUrl);
        const tokens = await handle.waitForTokens();
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
        return tokens;
      } catch (err) {
        await handle.close().catch(() => {});
        throw err;
      } finally {
        if (activeAuthHandoff === handle) {
          activeAuthHandoff = null;
        }
      }
    },

    async onCancelAuthHandoff() {
      if (activeAuthHandoff) {
        const handoffToClose = activeAuthHandoff;
        activeAuthHandoff = null;
        await handoffToClose.close().catch(() => {});
      }
    },

    onAuthStorageGet(key) {
      return authSessionStore.getItem(key);
    },

    onAuthStorageSet(key, value) {
      authSessionStore.setItem(key, value);
      flushBrowserStorage();
    },

    onAuthStorageRemove(key) {
      authSessionStore.removeItem(key);
      flushBrowserStorage();
    },

    onGetDesktopUpdateState() {
      return { ...desktopUpdateState };
    },

    async onCheckDesktopUpdate() {
      return runCheckDesktopUpdate(false);
    },

    async onInstallDesktopUpdate() {
      return runInstallDesktopUpdate();
    },

    async onPickLocalFolder() {
      const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      const res = parent
        ? await dialog.showOpenDialog(parent, {
            title: 'Choose a folder to watch in BuildTrack Local Files',
            properties: ['openDirectory', 'createDirectory'],
          })
        : await dialog.showOpenDialog({
            title: 'Choose a folder to watch in BuildTrack Local Files',
            properties: ['openDirectory', 'createDirectory'],
          });
      if (res.canceled || res.filePaths.length === 0) return null;
      return res.filePaths[0];
    },

    async onOpenLocalPath(resolvedPath) {
      const err = await shell.openPath(resolvedPath);
      if (err) throw new Error(err);
    },

    async onRevealLocalPath(resolvedPath) {
      shell.showItemInFolder(resolvedPath);
    },
  };

  registerIpc(db, dbPath, hooks);

  // Background mail sync every 2 minutes when an IMAP or Gmail account is connected
  mailSyncTimer = setInterval(() => {
    if (!getActiveMailAccount() || syncingProvider !== null) return;
    void runMailSync().catch((err) => {
      console.warn('[desktop] Periodic mail sync failed:', err);
    });
  }, BACKGROUND_MAIL_SYNC_MS);
  mailSyncTimer.unref?.();

  // Background Desktop release check: shortly after startup, then every 30 minutes
  desktopUpdateInitTimer = setTimeout(() => {
    void runCheckDesktopUpdate(true);
  }, 5_000);
  desktopUpdateInitTimer.unref?.();
  desktopUpdateTimer = setInterval(() => {
    void runCheckDesktopUpdate(true);
  }, DESKTOP_UPDATE_CHECK_MS);
  desktopUpdateTimer.unref?.();

  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  try {
    session.defaultSession.flushStorageData();
  } catch {
    /* ignore */
  }
  if (mailSyncTimer) {
    clearInterval(mailSyncTimer);
    mailSyncTimer = null;
  }
  if (desktopUpdateInitTimer) {
    clearTimeout(desktopUpdateInitTimer);
    desktopUpdateInitTimer = null;
  }
  if (desktopUpdateTimer) {
    clearInterval(desktopUpdateTimer);
    desktopUpdateTimer = null;
  }
  if (activeAuthHandoff) {
    const handoffToClose = activeAuthHandoff;
    activeAuthHandoff = null;
    void handoffToClose.close().catch((err) => {
      console.warn('[desktop] Error closing auth handoff server:', err);
    });
  }
  if (mcpServer) {
    const serverToClose = mcpServer;
    mcpServer = null;
    void serverToClose.close().catch((err) => {
      console.warn('[desktop] Error closing local MCP server:', err);
    });
  }
  localDb?.close();
  localDb = null;
});
