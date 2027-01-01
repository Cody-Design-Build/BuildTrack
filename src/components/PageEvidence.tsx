import { createContext, useContext, useLayoutEffect } from 'react';
import { useLocation } from 'react-router-dom';

export type Evidence = { jobName?: string; label: string; scope: string; rows: string[] };
export type ViewSearch = {
  value: string;
  apply: (value: string) => void;
  taskStatus?: (status: 'mine' | 'open' | 'done' | 'all') => void;
};
export const PageChat = createContext<{
  searches: Set<ViewSearch>;
  open: boolean;
  show: () => void;
  toggle: () => void;
  publish: (value?: Evidence) => void;
} | null>(null);

// Only mounted list searches opt in. Never guess between several targets.
export function useViewSearch(value: string, apply: ViewSearch['apply'], taskStatus?: ViewSearch['taskStatus']) {
  const searches = useContext(PageChat)?.searches;
  useLayoutEffect(() => {
    if (!searches) return;
    const target = { value, apply, taskStatus };
    searches.add(target);
    return () => { searches.delete(target); };
  }, [searches, value, apply, taskStatus]);
}

export function PageEvidence({
  label,
  scope,
  rows,
  jobName,
}: {
  jobName?: string;
  label: string;
  scope: object;
  rows: unknown[];
}) {
  const chat = useContext(PageChat);
  if (!chat?.open) return null;
  return <Publish jobName={jobName} label={label} scope={scope} rows={rows} publish={chat.publish} />;
}
function Publish({
  label,
  scope,
  rows,
  jobName,
  publish,
}: {
  jobName?: string;
  label: string;
  scope: object;
  rows: unknown[];
  publish: (v?: Evidence) => void;
}) {
  const key = useLocation().key;
  const data = JSON.stringify({
    jobName,
    label: label.slice(0, 300),
    scope: JSON.stringify(scope),
    rows: rows.map((r) => JSON.stringify(r)),
  });
  useLayoutEffect(() => {
    publish(JSON.parse(data));
    return () => publish();
  }, [key, data, publish]);
  return null;
}

/** Background context should never prevent a normal message from being sent. */
export function currentPage(pathname: string, evidence?: Evidence): Evidence {
  // Omit query strings and fragments, which can contain private sign-in state.
  const path = pathname.slice(0, 500);
  const label = evidence?.label || path.slice(0, 300);
  const scope = JSON.stringify({ path, job: evidence?.jobName, view: evidence && JSON.parse(evidence.scope) });
  const rows = evidence?.rows ?? [];
  const page = { label, scope, rows };
  if (scope.length <= 6000 && rows.length <= 10000 &&
      rows.every(row => row.length <= 24000) && JSON.stringify(page).length <= 600000) return page;
  return { label, scope: JSON.stringify({ path, coverage: 'Large view omitted. Use BuildTrack tools for records.' }), rows: [] };
}
