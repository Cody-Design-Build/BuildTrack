import { surfaceEnabled, useSurfaceAccess } from './useSurfaceAccess';
import { useMemo, useSyncExternalStore } from 'react';
import { currentCompany, signedInAccount } from './cloud';
import { meOf } from './model';
import { useStore } from './store';
import { readLibrary, revise, type Surface } from './surface';

function subscribe(refresh: () => void) {
  window.addEventListener('storage', refresh);
  window.addEventListener('surface-change', refresh);
  return () => {
    window.removeEventListener('storage', refresh);
    window.removeEventListener('surface-change', refresh);
  };
}

export function useSurfaces() {
  const { enabled, account } = useSurfaceAccess();
  const { db } = useStore();
  const key = 'buildtrack.surfaces.v1:' + JSON.stringify([currentCompany(), signedInAccount()?.email, meOf(db)?.id]);
  const raw = useSyncExternalStore(subscribe, () => {
    if (!enabled) return undefined;
    try { return localStorage.getItem(key); } catch { return undefined; }
  });
  const items = useMemo(() => {
    try { return raw === undefined ? null : readLibrary(raw); } catch { return null; }
  }, [raw]);
  function save(id: string, value: Surface) {
    if (!surfaceEnabled(account) || !items || localStorage.getItem(key) !== raw) throw new Error('Sidebar storage changed. Reopen the editor.');
    const next = revise(items, id, value);
    const serialized = JSON.stringify(next);
    localStorage.setItem(key, serialized);
    if (localStorage.getItem(key) !== serialized) throw Error('Could not verify the saved surface.');
    window.dispatchEvent(new Event('surface-change'));
    return next.find(item => item.id === id)?.revision;
  }
  return { items, save, key, enabled };
}
