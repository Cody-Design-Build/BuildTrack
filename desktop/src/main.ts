import { app, BrowserWindow, ipcMain, safeStorage, shell } from 'electron';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FilesRefused, type AgentContext } from '../../src/agent/sdk';
import { createSkillGate } from '../../src/agent/skill-gate';
import type { Db } from '../../src/data';
import type { DesktopGmailConfig, DesktopMcpInfo, GmailSyncResult, LocalMailAccount } from '../../src/desktop';
import { renderMirror } from '../../src/mirror/render';
import { activeOf, normalizeChoices } from '../../src/plugins/activation';
import { PLUGIN_BASES } from '../../src/plugins/bases';
import { allBases } from '../../src/plugins/installed';
import { readyDb, seed } from '../../src/seed';
import { openLocalDb, type LocalDb } from './db';
import { createIpcHandlers, DESKTOP_CHANNELS, isAllowedExternalUrl, type CreateIpcOptions } from './ipc';
import { createGmailProvider } from './mail/gmail';
import {
  createLocalSecretStore,
  createRefreshingTokenGetter,
  runLoopbackOAuth,
  type LocalSecretStore,
  type SecretCryptoAdapter,
} from './mail/oauth';
import { emailSourceRef, type MailProvider } from './mail/provider';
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
const GMAIL_CLIENT_ID_KEY = 'gmailClientId';
const LOCAL_MCP_PORT_KEY = 'localMcpPort';

let localDb: LocalDb | null = null;
let mcpServer: LocalMcpServerHandle | null = null;
let mailSyncTimer: ReturnType<typeof setInterval> | null = null;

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
  ipcMain.handle(DESKTOP_CHANNELS.markThreadTriaged, (_event, threadId) =>
    handlers.markThreadTriaged(threadId),
  );
  ipcMain.handle(DESKTOP_CHANNELS.getMcpInfo, () => handlers.getMcpInfo());
  ipcMain.handle(DESKTOP_CHANNELS.getGmailConfig, () => handlers.getGmailConfig());
  ipcMain.handle(DESKTOP_CHANNELS.setGmailConfig, (_event, input) => handlers.setGmailConfig(input));
  ipcMain.handle(DESKTOP_CHANNELS.connectGmail, () => handlers.connectGmail());
  ipcMain.handle(DESKTOP_CHANNELS.disconnectGmail, () => handlers.disconnectGmail());
  ipcMain.handle(DESKTOP_CHANNELS.syncGmailNow, () => handlers.syncGmailNow());
  ipcMain.handle(DESKTOP_CHANNELS.syncMirrorNow, (_event, snapshot) => handlers.syncMirrorNow(snapshot));
  ipcMain.handle(DESKTOP_CHANNELS.pushDbSnapshot, (_event, snapshot) => handlers.pushDbSnapshot(snapshot));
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

  return win;
}

function activePluginsOf(db: Db) {
  return activeOf(allBases(PLUGIN_BASES, db), normalizeChoices(db.plugins));
}

function defaultWorkspacePath(): string {
  return join(homedir(), 'BuildTrack');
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

  const secretStore: LocalSecretStore = createLocalSecretStore(
    join(userData, 'gmail-tokens.json'),
    createSafeStorageAdapter(),
  );

  let latestDb: Db = seed();
  let cachedProvider: MailProvider | undefined;
  let cachedProviderKey = '';
  let syncingGmail = false;
  let inFlightMailSync: Promise<GmailSyncResult> | null = null;
  let mcpToken: string | null = null;

  const getGmailAccount = (): LocalMailAccount | null =>
    db.listAccounts().find((a) => a.provider === 'gmail') ?? null;

  const resetProviderCache = (): void => {
    cachedProvider = undefined;
    cachedProviderKey = '';
  };

  const getMailProvider = (): MailProvider | undefined => {
    const acct = getGmailAccount();
    const clientId = db.getSetting(GMAIL_CLIENT_ID_KEY)?.trim() ?? '';
    const secrets = secretStore.load();
    if (!acct || !clientId || !secrets?.accessToken) {
      resetProviderCache();
      return undefined;
    }
    const key = `${acct.id}:${acct.email}:${clientId}:${secrets.clientSecret ?? ''}`;
    if (cachedProvider && cachedProviderKey === key) return cachedProvider;

    const accessToken = createRefreshingTokenGetter({
      store: secretStore,
      clientId,
      clientSecret: secrets.clientSecret,
    });
    cachedProvider = createGmailProvider({ email: acct.email, accessToken });
    cachedProviderKey = key;
    return cachedProvider;
  };

  const runMirrorSync = (snapshotDb: Db) => {
    const workspacePath = db.getSetting('workspacePath') ?? defaultWorkspacePath();
    const rendered = renderMirror(snapshotDb, activePluginsOf(snapshotDb));
    const res = syncMirror(workspacePath, rendered);
    return { ...res, workspacePath };
  };

  const runGmailSync = async (): Promise<GmailSyncResult> => {
    if (inFlightMailSync) return inFlightMailSync;
    const acct = getGmailAccount();
    const provider = getMailProvider();
    if (!acct || !provider) {
      throw new Error('Gmail is not connected. Connect Gmail in Settings → Desktop first.');
    }
    syncingGmail = true;
    inFlightMailSync = syncMailAccount(db, provider, { id: acct.id, email: acct.email }).finally(() => {
      syncingGmail = false;
      inFlightMailSync = null;
    });
    return inFlightMailSync;
  };

  const loadContext = async (): Promise<AgentContext> => {
    const acct = getGmailAccount();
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
        extraTools: () => localMailTools({ localDb: db, provider: getMailProvider() }),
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
    onGetMcpInfo(): DesktopMcpInfo {
      return {
        running: mcpServer !== null,
        url: mcpServer?.url ?? null,
        token: mcpServer ? mcpToken : null,
        port: mcpServer?.port ?? null,
      };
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
        syncing: syncingGmail,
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

      try {
        await runGmailSync();
      } catch (err) {
        console.warn('[desktop] Initial Gmail sync after OAuth failed:', err);
      }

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
      return { ok: true };
    },

    async onSyncGmailNow() {
      return runGmailSync();
    },

    async onSendReply(input) {
      const acct = getGmailAccount();
      const provider = getMailProvider();
      if (!acct || !provider) {
        throw new Error('Gmail is not connected. Connect Gmail in Settings → Desktop to send replies.');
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
      db.upsertMessage({
        messageId: sent.messageId,
        sourceRef: emailSourceRef(`${sent.messageId}@gmail.local`),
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
  };

  registerIpc(db, dbPath, hooks);

  // Background Gmail sync every 2 minutes when a Gmail account is connected
  mailSyncTimer = setInterval(() => {
    if (!getGmailAccount() || syncingGmail) return;
    void runGmailSync().catch((err) => {
      console.warn('[desktop] Periodic Gmail sync failed:', err);
    });
  }, BACKGROUND_MAIL_SYNC_MS);
  mailSyncTimer.unref?.();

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
  if (mailSyncTimer) {
    clearInterval(mailSyncTimer);
    mailSyncTimer = null;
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
