// Browser-side client for BuildTrack Local Companion (127.0.0.1 HTTP + SSE).
// Reads ?companion=http://127.0.0.1:<port>&token=<secret> on launch, strips the token
// from the address bar, persists the pairing in localStorage, and exposes a full
// DesktopBridge so Chrome / Arc / Safari gets Email, Local Files, Company Skills Sync,
// and 1-click Companion updates with full real browser tabs.
import {
  desktop,
  hasElectronPreloadBridge,
  setCompanionBridge,
  type DesktopBridge,
  type DesktopUpdateState,
  type MailSyncProgress,
} from './desktop';

const STORAGE_KEY = 'bt-companion-pairing';
const PROBE_TIMEOUT_MS = 1200;
const FOCUS_REPROBE_MIN_MS = 3000;

export interface CompanionPairing {
  url: string;
  token: string;
}

export function parseLoopbackCompanionUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:') return null;
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return null;
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
    return `http://127.0.0.1:${port}`;
  } catch {
    return null;
  }
}

export function loadSavedCompanionPairing(): CompanionPairing | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CompanionPairing>;
    const url = parseLoopbackCompanionUrl(parsed?.url);
    const token = typeof parsed?.token === 'string' ? parsed.token.trim() : '';
    if (!url || !token) return null;
    return { url, token };
  } catch {
    return null;
  }
}

export function saveCompanionPairing(pairing: CompanionPairing): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(pairing));
  } catch {
    /* private window */
  }
}

export function clearCompanionPairing(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* private window */
  }
}

/** Captures ?companion=...&token=... from the URL, persists it, and scrubs the address bar. */
export function absorbCompanionPairingFromUrl(): CompanionPairing | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const rawUrl = params.get('companion');
  const rawToken = params.get('token');
  if (!rawUrl && !rawToken) return null;

  params.delete('companion');
  params.delete('token');
  const nextSearch = params.toString();
  const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
  window.history.replaceState(null, '', nextUrl);

  const url = parseLoopbackCompanionUrl(rawUrl);
  const token = rawToken?.trim() ?? '';
  if (!url || !token) return null;
  const pairing: CompanionPairing = { url, token };
  saveCompanionPairing(pairing);
  return pairing;
}

class CompanionDisconnectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompanionDisconnectedError';
  }
}

export function createHttpCompanionBridge(
  pairing: CompanionPairing,
  opts?: {
    fetchImpl?: typeof fetch;
    onDisconnect?: () => void;
  },
): { bridge: DesktopBridge; dispose: () => void } {
  const fetchFn = opts?.fetchImpl ?? fetch;
  let disposed = false;

  const mailListeners = new Set<(progress: MailSyncProgress) => void>();
  const updateListeners = new Set<(state: DesktopUpdateState) => void>();
  let sseController: AbortController | null = null;
  let sseRunning = false;

  const stopSse = (): void => {
    sseRunning = false;
    sseController?.abort();
    sseController = null;
  };

  const ensureSse = (): void => {
    if (disposed || sseRunning) return;
    if (mailListeners.size === 0 && updateListeners.size === 0) return;
    sseRunning = true;

    const runLoop = async () => {
      while (!disposed && (mailListeners.size > 0 || updateListeners.size > 0)) {
        const controller = new AbortController();
        sseController = controller;
        try {
          const res = await fetchFn(`${pairing.url}/events`, {
            headers: { Authorization: `Bearer ${pairing.token}` },
            signal: controller.signal,
          });
          if (!res.ok || !res.body) {
            if (res.status === 401) {
              opts?.onDisconnect?.();
              break;
            }
            throw new Error(`SSE status ${res.status}`);
          }
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let currentEvent = 'message';
          while (!disposed) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              if (line === '') {
                currentEvent = 'message';
              } else if (line.startsWith('event:')) {
                currentEvent = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                const rawData = line.slice(5).trim();
                if (!rawData) continue;
                try {
                  const parsed = JSON.parse(rawData);
                  if (currentEvent === 'mailSyncProgress') {
                    for (const l of mailListeners) l(parsed as MailSyncProgress);
                  } else if (currentEvent === 'updateState') {
                    for (const l of updateListeners) l(parsed as DesktopUpdateState);
                  }
                } catch {
                  /* ignore malformed event payload */
                }
              }
            }
          }
        } catch {
          if (disposed || controller.signal.aborted) break;
          await new Promise((r) => setTimeout(r, 2500));
        }
      }
      sseRunning = false;
    };
    void runLoop();
  };

  const call = async <T>(method: string, ...args: unknown[]): Promise<T> => {
    let res: Response;
    try {
      res = await fetchFn(`${pairing.url}/rpc/${encodeURIComponent(method)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${pairing.token}`,
        },
        body: JSON.stringify({ args }),
      });
    } catch {
      opts?.onDisconnect?.();
      throw new CompanionDisconnectedError('BuildTrack Local Companion is not running.');
    }

    if (res.status === 401) {
      opts?.onDisconnect?.();
      throw new CompanionDisconnectedError('Companion pairing token expired. Re-open from BuildTrack Companion.');
    }

    const payload = (await res.json().catch(() => null)) as
      | { ok?: boolean; result?: T; error?: string }
      | null;
    if (!res.ok || !payload?.ok) {
      throw new Error(payload?.error || `Companion call "${method}" failed (HTTP ${res.status}).`);
    }
    return payload.result as T;
  };

  const bridge: DesktopBridge = {
    ping: () => call('ping'),
    getStatus: () => call('getStatus'),
    getWorkspacePath: () => call('getWorkspacePath'),
    setWorkspacePath: (path) => call('setWorkspacePath', path),
    listTriage: (options) => call('listTriage', options),
    resolveTriage: (id, resolution) => call('resolveTriage', id, resolution),
    listThreads: (options) => call('listThreads', options),
    getThreadMessages: (threadId) => call('getThreadMessages', threadId),
    sendReply: (input) => call('sendReply', input),
    linkThread: (threadId, link) => call('linkThread', threadId, link),
    listMailRules: () => call('listMailRules'),
    addMailRule: (input) => call('addMailRule', input),
    deleteMailRule: (id) => call('deleteMailRule', id),
    linkThreadRecord: (input) => call('linkThreadRecord', input),
    unlinkThreadRecord: (input) => call('unlinkThreadRecord', input),
    listThreadLinks: (threadId) => call('listThreadLinks', threadId),
    listLinkedThreadsForRecord: (input) => call('listLinkedThreadsForRecord', input),
    listCandidateThreadsForRecord: (input) => call('listCandidateThreadsForRecord', input),
    markThreadTriaged: (threadId) => call('markThreadTriaged', threadId),
    getMcpInfo: () => call('getMcpInfo'),
    getImapConfig: () => call('getImapConfig'),
    testAndConnectImap: (input) => call('testAndConnectImap', input),
    disconnectImap: () => call('disconnectImap'),
    syncMailNow: () => call('syncMailNow'),
    getMailSyncProgress: () => call('getMailSyncProgress'),
    onMailSyncProgress: (listener) => {
      mailListeners.add(listener);
      ensureSse();
      return () => {
        mailListeners.delete(listener);
        if (mailListeners.size === 0 && updateListeners.size === 0) stopSse();
      };
    },
    getGmailConfig: () => call('getGmailConfig'),
    setGmailConfig: (input) => call('setGmailConfig', input),
    connectGmail: () => call('connectGmail'),
    disconnectGmail: () => call('disconnectGmail'),
    syncGmailNow: () => call('syncGmailNow'),
    syncMirrorNow: (snapshot) => call('syncMirrorNow', snapshot),
    pushDbSnapshot: (snapshot) => call('pushDbSnapshot', snapshot),
    beginAuthHandoff: () => Promise.reject(new Error('Browser mode uses native Google Sign-In directly.')),
    finishAuthHandoff: () => Promise.reject(new Error('Browser mode uses native Google Sign-In directly.')),
    getDesktopUpdateState: () => call('getDesktopUpdateState'),
    checkDesktopUpdate: () => call('checkDesktopUpdate'),
    installDesktopUpdate: () => call('installDesktopUpdate'),
    onDesktopUpdateState: (listener) => {
      updateListeners.add(listener);
      ensureSse();
      return () => {
        updateListeners.delete(listener);
        if (mailListeners.size === 0 && updateListeners.size === 0) stopSse();
      };
    },
    getLocalSettings: () => call('getLocalSettings'),
    setLocalSettings: (patch) => call('setLocalSettings', patch),
    syncSkillsNow: (snapshot) => call('syncSkillsNow', snapshot),
    quitCompanion: async () => {
      const res = await call<{ ok: true }>('quitCompanion');
      opts?.onDisconnect?.();
      return res;
    },
    openInBrowser: (path) => call('openInBrowser', path),
    openDesktopWindow: (path) => call('openDesktopWindow', path),
    listLocalRoots: () => call('listLocalRoots'),
    pickAndAddLocalRoot: () => call('pickAndAddLocalRoot'),
    removeLocalRoot: (rootId) => call('removeLocalRoot', rootId),
    listLocalDir: (input) => call('listLocalDir', input),
    readLocalFilePreview: (filePath) => call('readLocalFilePreview', filePath),
    readLocalFileBytes: (filePath) => call('readLocalFileBytes', filePath),
    openLocalPath: (targetPath) => call('openLocalPath', targetPath),
    revealLocalPath: (targetPath) => call('revealLocalPath', targetPath),
  };

  return {
    bridge,
    dispose: () => {
      disposed = true;
      mailListeners.clear();
      updateListeners.clear();
      stopSse();
    },
  };
}

let activeDispose: (() => void) | null = null;
let probing = false;
let lastProbeAt = 0;

async function probeAndConnect(pairing: CompanionPairing): Promise<boolean> {
  if (probing || hasElectronPreloadBridge()) return false;
  probing = true;
  lastProbeAt = Date.now();
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      const res = await fetch(`${pairing.url}/rpc/ping`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${pairing.token}`,
        },
        body: '{"args":[]}',
        signal: controller.signal,
      });
      if (!res.ok) return false;
      const body = (await res.json().catch(() => null)) as { ok?: boolean } | null;
      if (!body?.ok) return false;
    } finally {
      window.clearTimeout(timer);
    }

    activeDispose?.();
    const created = createHttpCompanionBridge(pairing, {
      onDisconnect: () => {
        activeDispose?.();
        activeDispose = null;
        setCompanionBridge(undefined);
      },
    });
    activeDispose = created.dispose;
    setCompanionBridge(created.bridge);
    return true;
  } catch {
    return false;
  } finally {
    probing = false;
  }
}

/** Initializes BuildTrack Local Companion discovery in normal browsers (no-op inside Electron). */
export function initCompanionBridge(): void {
  if (typeof window === 'undefined' || hasElectronPreloadBridge()) return;

  const fromUrl = absorbCompanionPairingFromUrl();
  const pairing = fromUrl ?? loadSavedCompanionPairing();
  if (pairing) {
    void probeAndConnect(pairing);
  }

  const maybeReprobe = () => {
    if (activeDispose || probing) return;
    if (Date.now() - lastProbeAt < FOCUS_REPROBE_MIN_MS) return;
    const saved = loadSavedCompanionPairing();
    if (saved) void probeAndConnect(saved);
  };

  window.addEventListener('focus', maybeReprobe);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') maybeReprobe();
  });
}

/**
 * Smart "Open Desktop" flow from a normal web browser:
 * 1. If Local Companion is already connected (or answers on saved loopback port), focus Desktop directly.
 * 2. Otherwise try the `buildtrack://open?path=...` protocol handler and watch for OS focus handoff (1.5s).
 * 3. If Desktop isn't installed or didn't open, redirect to `/desktop?download=1&from=open` to download it.
 */
export async function openOrDownloadDesktop(relPath = '/'): Promise<'opened' | 'download'> {
  const safePath = relPath.startsWith('/') && !relPath.startsWith('//') ? relPath : '/';

  const existing = desktop();
  if (existing?.openDesktopWindow) {
    try {
      await existing.openDesktopWindow(safePath);
      return 'opened';
    } catch {
      /* fall through to reprobe / protocol launch */
    }
  }

  const saved = loadSavedCompanionPairing();
  if (saved) {
    const connected = await probeAndConnect(saved);
    if (connected) {
      const reconnected = desktop();
      if (reconnected?.openDesktopWindow) {
        try {
          await reconnected.openDesktopWindow(safePath);
          return 'opened';
        } catch {
          /* fall through */
        }
      }
    }
  }

  // Try OS custom protocol handler and detect if the OS/app took focus within 1.5s.
  const deepLink = `buildtrack://open?path=${encodeURIComponent(safePath)}`;
  const opened = await new Promise<boolean>((resolveOpened) => {
    let settled = false;
    const done = (didOpen: boolean) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVis);
      window.clearTimeout(timer);
      resolveOpened(didOpen);
    };
    const onBlur = () => done(true);
    const onVis = () => {
      if (document.visibilityState === 'hidden') done(true);
    };
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVis);
    const timer = window.setTimeout(() => done(false), 1500);
    window.location.href = deepLink;
  });

  if (opened) return 'opened';

  // Desktop didn't open (not installed, or an older version without buildtrack:// registered):
  // take the user to /desktop with auto-download triggered for their OS.
  window.location.assign('/desktop?download=1&from=open');
  return 'download';
}
