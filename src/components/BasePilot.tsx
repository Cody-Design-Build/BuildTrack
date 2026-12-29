import { createContext, useEffect, useState, type ReactNode } from 'react';
import { cloud, companyTeam, currentCompany, signedInAccount } from '../cloud';
import { DEMO } from '../demo';
import { usePlugins } from '../plugins/registry';

export const BasePilot = createContext(false);
export const CompanyOwner = createContext(false);

export function BasePilotProvider({ children }: { children: ReactNode }) {
  const installed = usePlugins().some(p => p.id === 'buildtrack.base');
  const company = currentCompany();
  const email = signedInAccount()?.email.toLowerCase();
  const [owner, setOwner] = useState<{ company: string; email: string }>();
  useEffect(() => {
    setOwner(undefined);
    if (!cloud || !company || !email) return;
    let cancelled = false;
    companyTeam().then(team => {
      if (!cancelled && team.some(t => !t.pending && t.role === 'owner' && t.email.toLowerCase() === email)) {
        setOwner({ company, email });
      }
    }).catch(() => { if (!cancelled) setOwner(undefined); });
    return () => { cancelled = true; };
  }, [company, email]);
  const permitted = cloud ? !!owner && owner.company === company && owner.email === email : !DEMO;
  return <CompanyOwner.Provider value={permitted}><BasePilot.Provider value={installed && permitted}>{children}</BasePilot.Provider></CompanyOwner.Provider>;
}
