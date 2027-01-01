import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import { matchPath, useLocation, useNavigationType } from 'react-router-dom';
import type { Library } from './surface';
import { useSurfaces } from './useSurfaces';

type Selection = { entry?: Library[number]; page?: string };
const ActiveView = createContext<Selection>({});
export const useActiveView = () => useContext(ActiveView);

// Keep the originating view through native links without changing public job URLs.
// Back/forward restores the selection belonging to that history entry.
export function ActiveViewProvider({ children }: { children: ReactNode }) {
  const { items, key } = useSurfaces();
  const location = useLocation();
  const navigation = useNavigationType();
  const last = useRef<Selection>({});
  const route = matchPath('/surface/:id/:page/*', location.pathname);
  const historyKey = key + ':view:' + location.key;
  let id = last.current.entry?.id;
  let page = last.current.page;
  if (navigation === 'POP') {
    try {
      const saved = sessionStorage.getItem(historyKey)?.split('/');
      id = saved?.[0];
      page = saved?.[1];
    } catch { id = undefined; }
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
  const entry = route || (surface ? conversation : !conversation) ? candidate : undefined;
  const pages = entry?.versions[0].pages;
  const selected = pages?.find(p => p.to === location.pathname) ?? pages?.find(p => p.id === page) ?? pages?.[0];
  const value = { entry, page: agent && conversation ? undefined : selected?.id };
  useLayoutEffect(() => {
    last.current = value;
    try {
      if (entry && selected) sessionStorage.setItem(historyKey, entry.id + '/' + selected.id);
      else sessionStorage.removeItem(historyKey);
    } catch { /* In-memory navigation still works without session storage. */ }
  });
  return <ActiveView.Provider value={value}>{children}</ActiveView.Provider>;
}
