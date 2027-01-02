import { ConnectedView } from './ConnectedView';
import { useConnectedData } from '../useConnectedData';
import type { ConnectedWidget, ConnectedFilters } from '../connected';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownAZ, ArrowUpAZ, SlidersHorizontal } from 'lucide-react';
import { fmtDate, meOf, todayYmd } from '../model';
import { taskRefs, usePlugins } from '../plugins/registry';
import { useStore } from '../store';
import {
  dueSchema,
  sortSchema,
  type Composition,
  type CompositionFilters,
  type DataWidget,
  type Widget,
} from '../composition';
import { barCounts, compositionData, type CompositionRow } from '../composition-data';
import { useViewSearch } from './PageEvidence';
import { Button } from './ui/button';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';

const field = 'min-w-0 max-w-full rounded-md border bg-background px-2 py-1.5 text-sm';
const dueLabels = { overdue: 'Overdue', today: 'Due today', lookahead: 'Next 14 days' };
type Query = ReturnType<typeof compositionData>['query'];

function Records({ rows, widget, external }: { rows: CompositionRow[]; widget: DataWidget; external: boolean }) {
  const [limit, setLimit] = useState(12);
  if (!rows.length) return <p className="p-4 text-sm text-muted-foreground">No matching records.</p>;
  const jobs = widget.source !== 'jobs';
  const date = widget.source !== 'contacts';
  const table = widget.kind === 'table';
  const results = rows.slice(0, limit).map((row, index) => {
    const group = row.group && row.group !== rows[index - 1]?.group;
    const name = (
      <Link
        className="font-medium hover:underline"
        to={row.href}
        target={external ? '_blank' : undefined}
        rel="noopener"
      >
        {row.name}
      </Link>
    );
    return table ? (
      <Fragment key={row.id}>
        {group && (
          <tr>
            <th scope="rowgroup" className="bg-muted px-4 py-2" colSpan={2 + Number(jobs) + Number(date)}>
              {row.group}
            </th>
          </tr>
        )}
        <tr className="border-t align-top">
          <td className="min-w-44 px-4 py-2">
            {name}
            {row.detail && <div className="text-xs text-muted-foreground">{row.detail}</div>}
          </td>
          {jobs && <td className="min-w-28 px-3 py-2">{row.job || '—'}</td>}
          <td className="px-3 py-2">{row.status}</td>
          {date && <td className="whitespace-nowrap px-3 py-2">{fmtDate(row.date) || '—'}</td>}
        </tr>
      </Fragment>
    ) : (
      <li key={row.id} className="border-t">
        {group && <h4 className="bg-muted px-4 py-1.5 text-xs font-semibold">{row.group}</h4>}
        <div className="px-4 py-2.5">
          {name}
          <div className="mt-1 text-xs text-muted-foreground">
            {[jobs && row.job, row.detail, row.status, fmtDate(row.date)].filter(Boolean).join(' · ')}
          </div>
        </div>
      </li>
    );
  });
  return (
    <>
      {table ? (
        <div className="overflow-x-auto">
          <table aria-label={widget.title} className="w-full text-left text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2">Name</th>
                {jobs && <th className="px-3 py-2">Job</th>}
                <th className="px-3 py-2">{widget.source === 'contacts' ? 'Type' : 'Status'}</th>
                {date && <th className="px-3 py-2">{jobs ? 'Due' : 'End date'}</th>}
              </tr>
            </thead>
            <tbody>{results}</tbody>
          </table>
        </div>
      ) : (
        <ul className="text-sm">{results}</ul>
      )}
      {limit < rows.length && (
        <Button variant="ghost" className="w-full" onClick={() => setLimit(limit + 24)}>
          Show more ({rows.length - limit} left)
        </Button>
      )}
    </>
  );
}

function Bars({ rows, title }: { rows: CompositionRow[]; title: string }) {
  const groups = useMemo(() => barCounts(rows), [rows]);
  const [limit, setLimit] = useState(12);
  if (!groups.length) return <p className="px-4 pb-4 text-sm text-muted-foreground">No matching records.</p>;
  const max = groups[0][1];
  return (
    <>
      <ul aria-label={title} className="space-y-3 px-4 pb-4">
        {groups.slice(0, limit).map(([label, count]) => (
          <li key={label}>
            <div className="mb-1 flex justify-between gap-3 text-sm">
              <span>{label}</span>
              <strong className="tabular-nums">{count}</strong>
            </div>
            <div aria-hidden className="h-2 overflow-hidden rounded bg-muted">
              <div className="h-full rounded bg-primary" style={{ width: (100 * count) / max + '%' }} />
            </div>
          </li>
        ))}
      </ul>
      {groups.length > limit && (
        <Button variant="ghost" onClick={() => setLimit(limit + 24)}>
          Show more ({groups.length - limit} left)
        </Button>
      )}
    </>
  );
}

function Tile({
  widget,
  query,
  filters,
  change,
  external,
}: {
  external: boolean;
  widget: DataWidget;
  query: Query;
  filters: CompositionFilters;
  change: (next: DataWidget) => void;
}) {
  const rows = useMemo(() => query(widget, filters), [query, widget, filters]);
  const metric = widget.kind === 'metric';
  const subtitle = [
    widget.title.toLowerCase() !== widget.source && widget.source,
    widget.status,
    widget.due && dueLabels[widget.due],
    widget.search && '“' + widget.search + '”',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <section
      aria-label={widget.title}
      className="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card text-card-foreground [overflow-wrap:anywhere]"
    >
      <header className={metric ? 'px-3 pt-3' : 'flex items-center gap-2 p-4'}>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">{widget.title}</h3>
          {subtitle && <p className="mt-0.5 text-xs text-muted-foreground first-letter:uppercase">{subtitle}</p>}
        </div>
        {rows && !metric && widget.kind !== 'bar' && (
          <>
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums">{rows.length}</span>
            <Popover>
              <PopoverTrigger aria-label={'Sort and group ' + widget.title} className="rounded p-1.5 hover:bg-muted">
                <SlidersHorizontal className="size-4" />
              </PopoverTrigger>
              <PopoverContent align="end" className="grid w-56 gap-3 text-sm">
                <label className="grid gap-1">
                  Sort by
                  <select
                    aria-label="Sort by"
                    className={field}
                    value={widget.sort ?? 'name'}
                    onChange={(e) => change({ ...widget, sort: sortSchema.parse(e.target.value) })}
                  >
                    <option value="name">Name</option>
                    <option value="status">Status</option>
                    {widget.source !== 'contacts' && <option value="date">Date</option>}
                    {widget.source !== 'jobs' && <option value="job">Job</option>}
                  </select>
                </label>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => change({ ...widget, descending: !widget.descending })}
                >
                  {widget.descending ? (
                    <>
                      <ArrowUpAZ />
                      Descending
                    </>
                  ) : (
                    <>
                      <ArrowDownAZ />
                      Ascending
                    </>
                  )}
                </Button>
                <label className="grid gap-1">
                  Group by
                  <select
                    aria-label="Group by"
                    className={field}
                    value={widget.groupBy ?? ''}
                    onChange={(e) =>
                      change({
                        ...widget,
                        groupBy:
                          e.target.value === 'job' ? 'job' : e.target.value === 'status' ? 'status' : undefined,
                      })
                    }
                  >
                    <option value="">None</option>
                    <option value="status">Status</option>
                    {widget.source !== 'jobs' && <option value="job">Job</option>}
                  </select>
                </label>
              </PopoverContent>
            </Popover>
          </>
        )}
      </header>
      {!rows ? (
        <p className="px-4 pb-4 text-sm text-muted-foreground">Module unavailable</p>
      ) : widget.kind === 'bar' ? (
        <Bars rows={rows} title={widget.title} />
      ) : metric ? (
        <p className="mt-auto px-3 pt-2 pb-3 text-2xl font-semibold tabular-nums">{rows.length}</p>
      ) : (
        <Records external={external} rows={rows} widget={widget} key={JSON.stringify([widget, filters])} />
      )}
    </section>
  );
}

function rowLayout(row: Widget[]) {
  if (row.length === 1) return 'grid-cols-1';
  if (row.every((widget) => widget.kind === 'metric')) {
    return row.length === 2 ? 'grid-cols-2' : 'grid-cols-1 @[20rem]:grid-cols-3';
  }
  return row.length === 2
    ? 'items-start grid-cols-1 @2xl:grid-cols-2'
    : 'items-start grid-cols-1 @2xl:grid-cols-2 @5xl:grid-cols-3';
}

function ViewSearch({ search, apply }: { search: string; apply: (value: string) => void }) {
  useViewSearch(search, apply);
  return null;
}

function ConnectedSection({widgets,data,filters,onChange}:{
  widgets:ConnectedWidget[];data:ReturnType<typeof compositionData>;filters:ConnectedFilters;
  onChange:(next:ConnectedFilters)=>void;
}) {
  const {result}=useConnectedData(widgets,data);
  return <div data-agent-ui>
    <ConnectedView widgets={widgets} jobs={data.jobs} result={result} filters={filters} onChange={onChange}/>
  </div>;
}

export function CompositionView({
  title,
  value,
  actions,
  external = false,
}: {
  external?: boolean;
  title: string;
  value: Composition;
  actions?: (current: Composition) => ReactNode;
}) {
  const { db } = useStore();
  const plugins = usePlugins();
  const [rows, setRows] = useState(value.rows);
  const [range,setRange]=useState<ConnectedFilters>(value.range??{});
  const hasData = rows.some((row) => row.some((w) => w.kind !== 'text'));
  const [today, setToday] = useState(todayYmd);
  useEffect(() => {
    if (!hasData && !value.connected) return;
    const timer = window.setInterval(() => setToday(todayYmd()), 60000);
    return () => window.clearInterval(timer);
  }, [hasData, value.connected]);
  const data = useMemo(
    () =>
      hasData || value.connected
        ? compositionData({
            db,
            tasks: taskRefs(db),
            viewer: meOf(db)?.id,
            today,
            routes: new Set(plugins.flatMap((plugin) => plugin.routes?.map((route) => route.path) ?? [])),
          })
        : undefined,
    [db, plugins, today, hasData, value.connected],
  );
  const [filters, setFilters] = useState<CompositionFilters>(value.filters ?? {});
  const [search, setSearch] = useState(value.filters?.search ?? '');
  const current = useMemo(() => ({ ...filters, search: search.trim() || undefined }), [filters, search]);
  const hasTasks = rows.some((row) => row.some((w) => w.kind !== 'text' && w.source === 'tasks'));
  return (
    <article className="@container min-w-0 space-y-4" aria-label={title}>
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto min-w-0 break-words text-xl font-semibold">{title}</h2>
        {actions?.({ ...value, rows, filters: current, ...(value.connected ? {range} : {}) })}
      </header>
      {data && value.connected && <ConnectedSection widgets={value.connected} data={data} filters={range} onChange={setRange}/>}
      {data && hasData && (
        <div className="flex flex-wrap items-center gap-2">
          <ViewSearch search={search} apply={setSearch} />
          <input
            className={field + ' flex-[1_1_11rem]'}
            aria-label="Search all widgets"
            type="search"
            placeholder="Search this view"
            maxLength={160}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            aria-label="Filter by job"
            className={field + ' w-48'}
            value={filters.jobId ?? ''}
            onChange={(e) => setFilters({ ...filters, jobId: e.target.value || undefined })}
          >
            <option value="">All jobs</option>
            {filters.jobId && !data.jobs.some((job) => job.id === filters.jobId) && (
              <option value={filters.jobId}>Unavailable job</option>
            )}
            {data.jobs.map((job) => (
              <option key={job.id} value={job.id}>
                {job.name}
              </option>
            ))}
          </select>
          {hasTasks && (
            <>
              <select
                aria-label="Filter tasks by due date"
                className={field}
                value={filters.due ?? ''}
                onChange={(e) =>
                  setFilters({ ...filters, due: e.target.value ? dueSchema.parse(e.target.value) : undefined })
                }
              >
                <option value="">Any task date</option>
                {Object.entries(dueLabels).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={filters.assignee === 'me'}
                  onChange={(e) => setFilters({ ...filters, assignee: e.target.checked ? 'me' : undefined })}
                />
                My tasks
              </label>
            </>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setFilters(value.filters ?? {});
              setSearch(value.filters?.search ?? '');
              setRows(value.rows);
            }}
          >
            Reset
          </Button>
        </div>
      )}
      {rows.map((row, i) => (
        <div key={i} className={'grid min-w-0 gap-3 ' + rowLayout(row)}>
          {row.map((widget, j) =>
            widget.kind === 'text' ? (
              <div key={j} className="min-w-0 space-y-2 py-2 [overflow-wrap:anywhere]">
                {widget.title && <h3 className="font-semibold">{widget.title}</h3>}
                <p className="whitespace-pre-wrap text-sm leading-relaxed">{widget.text}</p>
              </div>
            ) : (
              data && (
                <Tile
                  external={external}
                  key={j}
                  widget={widget}
                  query={data.query}
                  filters={current}
                  change={(next) =>
                    setRows(rows.map((r, k) => (i === k ? r.map((w, l) => (l === j ? next : w)) : r)))
                  }
                />
              )
            ),
          )}
        </div>
      ))}
    </article>
  );
}
