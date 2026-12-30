import { useEffect, useState } from 'react';
import { cloud, currentCompany } from './cloud';
import { signedInAccount } from './session';

type Mode = 'pilot' | 'team' | 'off';
export function useFilesAccess(): Mode | undefined {
  const company = currentCompany();
  const account = signedInAccount();
  const [result, set] = useState<{ company: string; account: typeof account; mode: Mode }>();
  useEffect(() => {
    if (!cloud || !company) return;
    let active = true;
    const finish = (mode: Mode) => { if (active) set({ company, account, mode }); };
    void cloud.rpc('files_access', { company }).then(
      ({data, error}) => finish(!error && (data === 'pilot' || data === 'team') ? data : 'off'),
      () => finish('off'),
    );
    return () => { active = false; };
  }, [company, account]);
  if (!cloud) return 'team';
  return result && result.company === company && result.account === account ? result.mode : undefined;
}
