import { useEffect, useMemo, useState } from 'react';
import { agentViewRows, type AgentView } from '../agent-view';
import { meOf, todayYmd } from '../model';
import { taskRefs, usePlugins } from '../plugins/registry';
import { useStore } from '../store';
import { Button } from './ui/button';
import { CustomCollectionView } from './CustomCollectionView';

type ViewProps = { action?: React.ReactNode; controls?: React.ReactNode };

export function AgentDataView({ view, ...props }: ViewProps & { view: AgentView }) {
  return view.source === 'custom'
    ? <CustomCollectionView key={view.collection} view={view} action={props.action} />
    : <RecordView view={view} {...props} />;
}

function RecordView({
  view,
  action,
  controls,
}: ViewProps & { view: Exclude<AgentView, { source: 'custom' }> }) {
  const { db } = useStore();
  const plugins = usePlugins();
  const [today, setToday] = useState(todayYmd);
  const [limit, setLimit] = useState(50);
  useEffect(() => {
    const timer = window.setInterval(() => setToday(todayYmd()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const rows = useMemo(
    () =>
      agentViewRows({
        view,
        db,
        today,
        viewer: meOf(db)?.id,
        selections:
          view.source === 'procurement'
            ? plugins.find((p) => p.id === 'buildtrack.procurement')?.explorerRows?.(db).selections
            : undefined,
        tasks: view.source === 'tasks' ? taskRefs(db) : [],
        routes: new Set(plugins.flatMap((p) => p.routes?.map((r) => r.path) ?? [])),
      }),
    [view, db, plugins, today],
  );
  if (!rows) return <p className="p-4 text-sm text-muted-foreground">Module unavailable</p>;
  const filters = [
    view.source,
    view.source === 'tasks' && view.assignedTo && 'Assigned to me',
    view.status,
    view.search && '“' + view.search + '”',
    'due' in view && (view.due === 'lookahead' ? 'Next 14 days' : view.due),
    'jobId' in view &&
      view.jobId &&
      ((plugins.some((p) => p.routes?.some((r) => r.path === '/jobs')) &&
        db.jobs.find((job) => job.id === view.jobId)?.name) ||
        'Selected job'),
    view.groupBy && 'Grouped by ' + view.groupBy,
  ].filter(Boolean);
  return (
    <section aria-label={view.title} className="min-w-0 space-y-3 p-4 text-sm">
      <header className="flex items-center justify-between gap-3">
        <h2 className="mr-auto break-words text-base font-semibold">{view.title}</h2>
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums">{rows.length}</span>
        {action}
      </header>
      {controls}
      {filters.length > 1 && <p className="break-words text-xs text-muted-foreground">{filters.join(' · ')}</p>}
      {rows.length === 0 && <p className="text-muted-foreground">No matching records.</p>}
      <ul>
        {rows.slice(0, limit).map((row, index) => (
          <li key={row.id}>
            {row.group && row.group !== rows[index - 1]?.group && (
              <h3 className="break-words rounded-md bg-muted px-2 py-1.5 font-semibold">{row.group}</h3>
            )}
            <div className="flex items-start justify-between gap-2 border-b px-2 py-3">
              <div className="min-w-0 break-words">
                <div className="font-medium">{row.name}</div>
                {row.detail && <div className="mt-1 text-xs text-muted-foreground">{row.detail}</div>}
              </div>
              <span className="max-w-[45%] break-words text-right text-xs text-muted-foreground">{row.label}</span>
            </div>
          </li>
        ))}
      </ul>
      {rows.length > limit && (
        <Button variant="ghost" onClick={() => setLimit((n) => n + 50)}>
          Show more ({rows.length - limit} left)
        </Button>
      )}
    </section>
  );
}
