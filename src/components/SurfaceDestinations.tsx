import { useSurfaceAccess } from '../useSurfaceAccess';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { Landmark } from 'lucide-react';
import { useIsAdmin } from '../lib/useIsAdmin';
import type { PluginNavItem } from '../plugins/sdk';
import { useAvailableSidebarItems } from './useSidebarNav';

const BankingAccess = createContext(false);
const banking: PluginNavItem = { to: '/banking', label: 'Banking', icon: Landmark, group: 'financials', order: 100 };

export function SurfaceDestinations({ children }: { children: ReactNode }) {
  const { enabled } = useSurfaceAccess();
  const owner = useIsAdmin(true, enabled && import.meta.env.VITE_CONNECTIONS === '1');
  return <BankingAccess.Provider value={owner}>{children}</BankingAccess.Provider>;
}

// Nested destinations can be pinned without changing the standard company sidebar.
export function useSurfaceDestinations(visible?: PluginNavItem[]) {
  const available = useAvailableSidebarItems();
  const items = visible ?? available;
  const owner = useContext(BankingAccess);
  return useMemo(
    () => (owner && available.some((i) => i.to === '/money') ? [...items, banking] : items),
    [items, available, owner],
  );
}
