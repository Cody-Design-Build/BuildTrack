import { createContext, useContext, useLayoutEffect } from 'react';
import { useLocation } from 'react-router-dom';

export type Evidence = { jobName?: string; label: string; scope: string; rows: string[] };
export const PageChat = createContext<{
  open: boolean;
  toggle: () => void;
  publish: (value?: Evidence) => void;
} | null>(null);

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

export function tooLarge(page: Evidence) {
  return (
    page.scope.length > 6000 ||
    page.rows.length > 10000 ||
    page.rows.some((r) => r.length > 24000) ||
    JSON.stringify(page).length > 600000
  );
}
