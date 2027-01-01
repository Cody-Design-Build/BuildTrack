import { surfaceEnabled, useSurfaceAccess } from './useSurfaceAccess';
import { useMemo, useSyncExternalStore } from 'react';
import { currentCompany, signedInAccount } from './cloud';
import { meOf } from './model';
import { useStore } from './store';
import { readLibrary, revise, type Library, type Surface } from './surface';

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
  function store(next: Library) {
    if (!surfaceEnabled(account) || !items || localStorage.getItem(key) !== raw) throw new Error('Sidebar storage changed. Reopen the editor.');
    const serialized = JSON.stringify(next);
    localStorage.setItem(key, serialized);
    if (localStorage.getItem(key) !== serialized) throw Error('Could not verify the saved surface.');
    window.dispatchEvent(new Event('surface-change'));
  }
  function save(id: string, value: Surface) {
    if (!items) throw Error('Storage unavailable.');
    const next = revise(items, id, value);
    store(next);
    return next.find(item => item.id === id)?.revision;
  }
  function manage(id: string, action: 'up' | 'down' | 'default' | 'delete') {
    if (!items) throw Error('Storage unavailable.');
    const index = items.findIndex(item => item.id === id);
    if (index < 0) throw Error('Surface unavailable.');
    if (action === 'delete') return store(items.filter(item => item.id !== id));
    if (action === 'default') return store(items.map(item => ({
      ...item, isDefault: item.id === id && !item.isDefault || undefined,
    })));
    const target = index + (action === 'up' ? -1 : 1);
    if (!items[target]) return;
    const next = [...items];
    [next[index], next[target]] = [next[target], next[index]];
    store(next);
  }
  return { items, save, manage, key, enabled };
}
