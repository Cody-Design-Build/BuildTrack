import { useEffect, useState } from 'react';
import { cloud, currentCompany } from '../cloud';
import { workspaceOrigin } from '../companyLogin';

const origin = workspaceOrigin(import.meta.env.VITE_WORKSPACE_URL);

async function enabled() {
  if (!origin || !cloud || !currentCompany()) return false;
  const { data, error } = await cloud.rpc('workspace_access');
  if (error || !Array.isArray(data)) throw new Error();
  if (data.some(row => row.company_id === currentCompany())) return true;
  const scoped = await cloud.rpc('restricted_workspace_access');
  return !scoped.error && Array.isArray(scoped.data) &&
    scoped.data.some(row => row.company_id === currentCompany() && row.chat === true);
}

export function useWorkspaceAccess() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    void enabled().then(setAvailable).catch(() => setAvailable(false));
  }, []);
  return available;
}

export function WorkspaceLaunch() {
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function launch() {
      const company = currentCompany();
      if (!cloud || !origin || !company || !(await enabled())) {
        if (!signal.aborted) setError('Ask an admin to enable AI workspace access for your company account.');
        return;
      }
      const { data } = await cloud.auth.getSession();
      if (signal.aborted) return;
      if (!data.session) throw new Error();
      const response = await fetch(origin + '/auth/handoff', {
        method: 'POST',
        credentials: 'include',
        headers: { Authorization: 'Bearer ' + data.session.access_token, 'X-BuildTrack-Company': company },
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal,
      });
      if (response.status !== 204) throw new Error();
      if (!signal.aborted) window.location.replace(origin);
    }
    const timer = window.setTimeout(() => {
      controller.abort();
      setError('The workspace took too long to respond.');
    }, 30000);
    void launch().catch(() => {
      if (!signal.aborted) setError('Couldn’t open your AI workspace. Check your connection and try again.');
    }).finally(() => window.clearTimeout(timer));
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, []);

  if (!error) return <p role="status">Opening AI workspace…</p>;
  return (
    <div className="space-y-4 text-sm">
      <p role="alert">{error}</p>
      <button type="button" className="btn primary" onClick={() => window.location.reload()}>Try again</button>
      <a href="/" className="block underline">Back to BuildTrack</a>
    </div>
  );
}
