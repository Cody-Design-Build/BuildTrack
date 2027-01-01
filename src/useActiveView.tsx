import { useVisibleSurfaces } from './PublishedSurfaces';
import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import { matchPath, useLocation, useNavigationType } from 'react-router-dom';
import type { Library } from './surface';
import { useSurfaces } from './useSurfaces';

type Selection = { app?: 'agent' | 'base'; entry?: Library[number]; page?: string };
const ActiveView = createContext<Selection>({});
export const useActiveView = () => useContext(ActiveView);

// The originating chat may unmount on navigation. Resolve only after the new layout commits.
const openings = new Map<string, () => void>();
export function confirmSurfaceOpen(id: string, navigate: () => void) {
  return new Promise<boolean>(resolve => {
    function finish(opened: boolean) {
      clearTimeout(timer);
      openings.delete(id);
      resolve(opened);
    }
    const timer = setTimeout(() => finish(false), 3000);
    openings.set(id, () => finish(true));
    try { navigate(); } catch { finish(false); }
  });
}

// Keep the originating view through native links without changing public job URLs.
// Back/forward restores the selection belonging to that history entry.
export function ActiveViewProvider({ children }: { children: ReactNode }) {
  const { key } = useSurfaces();
  const items = useVisibleSurfaces();
  const location = useLocation();
  const navigation = useNavigationType();
  const last = useRef<Selection>({});
  const route = matchPath('/surface/:id/:page/*', location.pathname);
  const historyKey = key + ':view:' + location.key;
  let app = last.current.app;
  let id = last.current.entry?.id;
  let page = last.current.page;
  if (navigation === 'POP') {
    try {
      const saved = sessionStorage.getItem(historyKey)?.split('/');
      app = saved?.[2] === 'agent' || saved?.[2] === 'base' ? saved[2] : undefined;
      id = saved?.[0];
      page = saved?.[1];
    } catch { app = undefined; id = undefined; }
  }
  // Settings shares the sidebar of the app that opened it.
  if (location.pathname !== '/settings') {
    app = location.pathname === '/agent' ? 'agent' : matchPath('/base/*', location.pathname) ? 'base' : undefined;
  }
  if (route) {
    id = route.params.id;
    page = route.params.page;
  } else if (location.pathname === '/surface/new' || matchPath('/base/*', location.pathname)) {
    id = undefined;
  } else if (location.state?.surfaceId !== undefined) {
    id = location.state.surfaceId;
  }
  const agent = location.pathname === '/agent';
  const surface = agent && new URLSearchParams(location.search).get('surface');
  if (surface) id = surface;
  const candidate = items?.find(item => item.id === id);
  const conversation = candidate?.versions[0].layout === 'conversation';
  // Conversation surfaces are entered explicitly. Never carry a session rail into a normal job link.
  const keepSidebar = location.pathname === '/settings' && app === 'agent';
  const entry = route || keepSidebar || (!!surface === conversation) ? candidate : undefined;
  const pages = entry?.versions[0].pages;
  const selected = pages?.find(p => p.to === location.pathname) ?? pages?.find(p => p.id === page) ?? pages?.[0];
  const value = { app, entry, page: app === 'agent' && conversation ? undefined : selected?.id };
  useLayoutEffect(() => {
    last.current = value;
    if (entry && (conversation ? agent : !selected?.to || selected.to === location.pathname))
      openings.get(entry.id)?.();
    try {
      if (app || entry) sessionStorage.setItem(historyKey, [entry?.id, value.page, app].join('/'));
      else sessionStorage.removeItem(historyKey);
    } catch { /* In-memory navigation still works without session storage. */ }
  });
  return <ActiveView.Provider value={value}>{children}</ActiveView.Provider>;
}
