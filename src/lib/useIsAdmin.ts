import { useEffect, useState } from 'react';
import { cloud, companyTeam, signedInAccount } from '../cloud';

/**
 * Whether the signed-in person is an owner or admin of the open company. Owner-only features require
 * a connected workspace. This controls visibility. The server enforces access.
 */
export function useIsAdmin(ownerOnly = false, enabled = true): boolean {
  const [admin, setAdmin] = useState(!cloud && !ownerOnly);
  useEffect(() => {
    if (!cloud || !enabled) return;
    const email = signedInAccount()?.email;
    companyTeam()
      .then((team) => setAdmin(team.some((t) => t.email.toLowerCase() === email && (t.role === 'owner' || (!ownerOnly && t.role === 'admin')))))
      .catch(() => setAdmin(false));
  }, [ownerOnly, enabled]);
  return enabled && admin;
}
