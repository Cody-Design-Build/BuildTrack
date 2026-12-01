import { app, BrowserWindow, ipcMain, shell } from 'electron';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openLocalDb, type LocalDb } from './db';
import { createIpcHandlers, DESKTOP_CHANNELS, isAllowedExternalUrl } from './ipc';

const __dirname = dirname(fileURLToPath(import.meta.url));

let localDb: LocalDb | null = null;

function resolveDevUrl(): string | null {
  const fromEnv = process.env.BUILDTRACK_DEV_URL?.trim();
  if (fromEnv) {
    const parsed = new URL(fromEnv);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`BUILDTRACK_DEV_URL must use http: or https: (got ${parsed.protocol})`);
    }
    return parsed.toString();
  }
  if (process.argv.includes('--dev')) return 'http://localhost:5173';
  return null;
}

function resolveWebIndexPath(): string {
  const candidates = [
    join(__dirname, '../web/index.html'),
    join(__dirname, '../../dist/index.html'),
    join(__dirname, '../dist/index.html'),
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[1];
}

function isSameAppOrigin(targetUrl: string, devUrl: string | null): boolean {
  try {
    const parsed = new URL(targetUrl);
    if (devUrl) {
      return parsed.origin === new URL(devUrl).origin;
    }
    return parsed.protocol === 'file:';
  } catch {
    return false;
  }
}

function registerIpc(db: LocalDb, dbPath: string): void {
  const handlers = createIpcHandlers(db, { version: app.getVersion(), dbPath });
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
}

function createMainWindow(): BrowserWindow {
  const devUrl = resolveDevUrl();
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    title: 'BuildTrack',
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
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
    if (isSameAppOrigin(url, devUrl)) return;
    event.preventDefault();
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
  });

  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(resolveWebIndexPath());
  }

  return win;
}

app.whenReady().then(() => {
  const dbPath = join(app.getPath('userData'), 'local.db');
  localDb = openLocalDb(dbPath);
  registerIpc(localDb, dbPath);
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
  localDb?.close();
  localDb = null;
});
