// Hybrid auth session storage for BuildTrack Desktop: persists Supabase sessions
// atomically via the Electron main process (userData/auth-session.json) while
// transparently migrating and mirroring Chromium localStorage so updates and
// restarts never lose a rotated refresh token.
import type { DesktopBridge } from './desktop';

export interface AuthStorageAdapter {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface BrowserStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

type DesktopAuthBridge = Pick<
  DesktopBridge,
  'authStorageGet' | 'authStorageSet' | 'authStorageRemove'
>;

export function createDesktopAuthStorage(
  bridge: DesktopAuthBridge | undefined,
  browserStorage: BrowserStorageLike | undefined,
): AuthStorageAdapter | undefined {
  const get = bridge?.authStorageGet;
  const set = bridge?.authStorageSet;
  const remove = bridge?.authStorageRemove;
  if (!get || !set || !remove) return undefined;

  const readLocal = (key: string): string | null => {
    try {
      return browserStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  };

  const writeLocal = (key: string, value: string): void => {
    try {
      browserStorage?.setItem(key, value);
    } catch {
      /* private / unavailable storage */
    }
  };

  const removeLocal = (key: string): void => {
    try {
      browserStorage?.removeItem(key);
    } catch {
      /* private / unavailable storage */
    }
  };

  return {
    async getItem(key: string): Promise<string | null> {
      try {
        const persisted = await get(key);
        if (persisted !== null) {
          writeLocal(key, persisted);
          return persisted;
        }
      } catch {
        /* fall back to browserStorage below */
      }

      const legacy = readLocal(key);
      if (legacy !== null) {
        // One-time upgrade migration from pre-v1.2.1 localStorage-only Desktop installs.
        try {
          await set(key, legacy);
        } catch {
          /* best effort */
        }
        return legacy;
      }
      return null;
    },

    async setItem(key: string, value: string): Promise<void> {
      writeLocal(key, value);
      try {
        await set(key, value);
      } catch {
        /* localStorage copy already updated */
      }
    },

    async removeItem(key: string): Promise<void> {
      removeLocal(key);
      try {
        await remove(key);
      } catch {
        /* localStorage copy already cleared */
      }
    },
  };
}
