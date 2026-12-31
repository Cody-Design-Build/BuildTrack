import { useState, useSyncExternalStore } from 'react';
import { cloud, surfaceAccount } from './cloud';

function subscribe(refresh: () => void) {
  window.addEventListener('storage', refresh);
  window.addEventListener('surface-access', refresh);
  return () => {
    window.removeEventListener('storage', refresh);
    window.removeEventListener('surface-access', refresh);
  };
}

export function currentSurfaceAccount() {
  // Only the offline test harness opts in without an authenticated account.
  return cloud ? surfaceAccount() :
    import.meta.env.DEV && import.meta.env.VITE_TEST_SURFACES === '1' ? 'test' : null;
}

export function surfaceEnabled(account: string | null) {
  try { return !!account && account === currentSurfaceAccount() && localStorage.getItem('buildtrack.surface.enabled:' + account) !== 'off'; }
  catch { return false; }
}

export function useSurfaceAccess() {
  const account = currentSurfaceAccount();
  const [error, setError] = useState(false);
  const enabled = useSyncExternalStore(subscribe, () => surfaceEnabled(account));
  function toggle(next: boolean) {
    if (!account) return;
    try {
      localStorage.setItem('buildtrack.surface.enabled:' + account, next ? 'on' : 'off');
      window.dispatchEvent(new Event('surface-access'));
      setError(false);
    } catch { setError(true); }
  }
  return { account, eligible: !!account, enabled, toggle, error };
}
