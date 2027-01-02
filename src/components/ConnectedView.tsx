import { ConnectedTaskActions, ConnectedTaskCreate } from './ConnectedTaskActions';
import { CollectionAction, CollectionRecords } from './ConnectedCollection';
import { AskAboutTask } from './TaskAgentDraft';
import { useContext, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, RotateCcw } from 'lucide-react';
import {
  connectedGroups,
  formatValue,
  type CollectionData,
  type ConnectedFilters,
  type ConnectedGroup,
  type ConnectedResult,
  type ConnectedRow,
  type ConnectedWidget,
  type JobOption,
} from '../connected';
import { fmtDate } from '../model';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Table, TableHeader, TableHead, TableBody, TableRow, TableCell } from './ui/table';

type Props = {
  widgets: ConnectedWidget[];
  jobs: JobOption[];
  result: (widget: ConnectedWidget) => ConnectedResult;
  filters: ConnectedFilters;
  onChange: (next: ConnectedFilters) => void;
};

function Records({
  title,
  rows,
  names,
  actions,
}: {
  actions?: ConnectedWidget['actions'];
  title: string;
  rows: ConnectedRow[];
  names: Map<string, string>;
}) {
  const ask = useContext(AskAboutTask);
  const [limit, setLimit] = useState(20);
  const amount = rows.some((row) => row.amount != null);
  const dated = rows.some((row) => row.date);
  const people = rows.some((row) => row.assignees);
  const vendors = rows.some((row) => row.vendor);
  const linked = rows.some((row) => row.jobIds.length);
  const budget = rows.some((row) => row.budget != null);
  const actual = rows.some((row) => row.actual != null);
  const duration = rows.some((row) => row.duration != null);
  const money = (amount?: number, currency?: string) =>
    amount == null
      ? '—'
      : amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 }) +
        ' ' +
        (currency || 'unknown currency');
  return (
    <div className="min-w-0">
      <Table aria-label={title}>
        <TableHeader>
          <TableRow>
            <TableHead>Record</TableHead>
            {linked && <TableHead>Job</TableHead>}
            {dated && <TableHead>Date</TableHead>}
            {people && <TableHead>Assigned to</TableHead>}
            {vendors && <TableHead>Vendor</TableHead>}
            <TableHead>Status</TableHead>
            {budget && <TableHead className="text-right">Budget</TableHead>}
            {actual && <TableHead className="text-right">Actual</TableHead>}
            {duration && <TableHead className="text-right">Days</TableHead>}
            {amount && <TableHead className="text-right">Amount</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.slice(0, limit).map((row) => (
            <TableRow key={row.id}>
              <TableCell className="max-w-xs min-w-36 whitespace-normal break-words">
                {row.href && /^\/(?![\\/])/.test(row.href) ? (
                  <a
                    className="font-medium hover:underline"
                    href={row.href}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {row.name}
                  </a>
                ) : (
                  row.name
                )}
                {row.detail && <div className="text-xs text-muted-foreground">{row.detail}</div>}
                {actions?.some((action) => action !== 'create') && (
                  <ConnectedTaskActions
                    key={actions.join()}
                    id={row.id}
                    actions={actions}
                    onAgent={ask && actions.includes('agent') ? () => ask({ id: row.id, name: row.name }) : undefined}
                  />
                )}
              </TableCell>
              {linked && (
                <TableCell>{row.jobIds.map((id) => names.get(id) ?? 'Unavailable job').join(', ') || '—'}</TableCell>
              )}
              {dated && <TableCell>{row.date ? fmtDate(row.date) : '—'}</TableCell>}
              {people && <TableCell>{row.assignees?.join(', ') || 'Unassigned'}</TableCell>}
              {vendors && <TableCell>{row.vendor || '—'}</TableCell>}
              <TableCell>{row.status || '—'}</TableCell>
              {budget && <TableCell className="text-right tabular-nums">{money(row.budget, row.currency)}</TableCell>}
              {actual && <TableCell className="text-right tabular-nums">{money(row.actual, row.currency)}</TableCell>}
              {duration && <TableCell className="text-right tabular-nums">{row.duration ?? '—'}</TableCell>}
              {amount && <TableCell className="text-right tabular-nums">{money(row.amount, row.currency)}</TableCell>}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {rows.length > limit && (
        <Button type="button" size="sm" variant="ghost" onClick={() => setLimit(limit + 20)}>
          Show more records ({rows.length - limit})
        </Button>
      )}
    </div>
  );
}

function Results({
  custom,
  widget,
  groups,
  names,
  selectJob,
}: {
  custom?: CollectionData;
  widget: ConnectedWidget;
  groups: ConnectedGroup[];
  names: Map<string, string>;
  selectJob: (id: string) => void;
}) {
  const [selected, setSelected] = useState<string>();
  const [limit, setLimit] = useState(12);
  const detail = groups.find((g) => g.key === selected);
  const first = groups[0];
  if (!first || (!first.rows.length && widget.kind !== 'metric'))
    return <p className="text-sm text-muted-foreground">No matching records.</p>;
  const records = (group: ConnectedGroup, title: string) =>
    custom ? (
      <CollectionRecords
        key={group.key}
        data={custom}
        title={title}
        rows={group.rows}
        edit={!!widget.actions?.includes('edit')}
      />
    ) : (
      <Records key={group.key} actions={widget.actions} title={title} rows={group.rows} names={names} />
    );
  if (widget.kind === 'table') return records(first, widget.title);
  const metric = widget.kind === 'metric';
  const low = groups.reduce((n, g) => Math.min(n, g.value ?? 0), 0);
  const high = groups.reduce((n, g) => Math.max(n, g.value ?? 0), 0);
  const span = high - low || 1;
  const comparable = groups.every((g) => g.unit === first.unit);
  return (
    <>
      {groups.slice(0, limit).map((g) => {
        const expanded = selected === g.key;
        const value = g.value ?? 0;
        return (
          <Button
            key={g.key}
            type="button"
            variant="ghost"
            aria-expanded={expanded}
            aria-label={metric ? widget.title + ' · ' + formatValue(g) : undefined}
            disabled={!g.rows.length}
            className="h-auto w-full min-w-0 flex-col items-stretch gap-1 whitespace-normal px-1 py-2 text-left"
            onClick={() => {
              setSelected(expanded ? undefined : g.key);
              if (!expanded && widget.groupBy === 'job' && names.has(g.key)) selectJob(g.key);
            }}
          >
            <span className="flex flex-wrap items-center gap-2">
              {!metric && <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{g.label}</span>}
              <span className={metric ? 'mr-auto text-2xl font-semibold tabular-nums' : 'tabular-nums'}>
                {formatValue(g)}
              </span>
              {expanded ? <ChevronUp /> : <ChevronDown />}
            </span>
            {!metric && comparable && g.value !== null && (
              <span className="relative h-2 overflow-hidden rounded-sm bg-muted">
                <span
                  className="absolute inset-y-0 rounded-sm bg-primary"
                  style={{
                    left: (100 * (Math.min(value, 0) - low)) / span + '%',
                    width: (100 * Math.abs(value)) / span + '%',
                  }}
                />
              </span>
            )}
          </Button>
        );
      })}
      {groups.length > limit && (
        <Button type="button" size="sm" variant="ghost" onClick={() => setLimit(limit + 12)}>
          More groups ({groups.length - limit})
        </Button>
      )}
      {detail && (
        <div className="mt-2 min-w-0 border-t pt-2">
          <div className="text-xs text-muted-foreground">
            {detail.rows.length} {detail.rows.length === 1 ? 'record' : 'records'}
          </div>
          {records(detail, widget.title + ' details')}
        </div>
      )}
    </>
  );
}

export function ConnectedView({ widgets, result, jobs, filters, onChange }: Props) {
  const names = useMemo(() => new Map(jobs.map((job) => [job.id, job.name])), [jobs]);
  const sources = widgets.map(result);
  const hasJobs = sources.some((data) => 'rows' in data && data.jobLinks !== false);
  const [incomplete, setIncomplete] = useState<ConnectedFilters>();
  const current = incomplete ?? filters;
  const invalid = !!incomplete;
  const hasDates =
    widgets.some((w) => w.source !== 'contacts' && w.source !== 'custom') ||
    sources.some((data) => 'rows' in data && data.custom?.collection.definitions.some((f) => f.type === 'date'));
  const [reset, setReset] = useState(0);
  function apply(next: ConnectedFilters) {
    setReset((n) => n + 1);
    if (next.from && next.to && next.from > next.to) return setIncomplete(next);
    setIncomplete(undefined);
    onChange(next);
  }
  return (
    <div className="@container min-w-0 space-y-3">
      {(hasJobs || hasDates || current.jobId || current.from || current.to) && (
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          {(hasJobs || filters.jobId) && (
            <label className="grid min-w-0 flex-[2_1_12rem] gap-1 text-xs text-muted-foreground">
              Job
              <select
                className="h-9 min-w-0 max-w-full rounded-md border bg-background px-2 text-sm text-foreground"
                aria-label="Connected job"
                value={current.jobId ?? ''}
                onChange={(e) => apply({ ...current, jobId: e.target.value || undefined })}
              >
                <option value="">All jobs</option>
                {filters.jobId && !names.has(filters.jobId) && <option value={current.jobId}>Unavailable job</option>}
                {jobs.map((job) => (
                  <option key={job.id} value={job.id}>
                    {job.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {(hasDates || filters.from || filters.to) &&
            (['from', 'to'] as const).map((key) => (
              <label key={key} className="grid min-w-0 flex-[1_1_9rem] gap-1 text-xs text-muted-foreground">
                {key === 'from' ? 'From' : 'To'}
                <Input
                  type="date"
                  className="px-2 text-foreground"
                  aria-label={key === 'from' ? 'From date' : 'To date'}
                  aria-invalid={!!invalid}
                  value={current[key] ?? ''}
                  onChange={(e) => apply({ ...current, [key]: e.target.value || undefined })}
                />
              </label>
            ))}
          <Button type="button" variant="ghost" aria-label="Reset filters" onClick={() => apply({})}>
            <RotateCcw /> Reset
          </Button>
        </div>
      )}
      {invalid ? (
        <p role="alert" className="text-sm text-destructive">
          Choose an end date on or after the start date.
        </p>
      ) : (
        <div key={reset} className="grid min-w-0 gap-3 @lg:grid-cols-2 @3xl:grid-cols-3">
          {(filters.from || filters.to) && (
            <p className="col-span-full text-xs text-muted-foreground">Records without a date are excluded.</p>
          )}
          {widgets.map((widget, i) => {
            const data = sources[i];
            const blocked =
              'error' in data
                ? data.error
                : data.jobLinks === false &&
                    (widget.groupBy === 'job' ||
                      filters.jobId ||
                      (widget.source !== 'tasks' && widget.measure === 'unassigned'))
                  ? 'Job links unavailable for this source.'
                  : undefined;
            return (
              <section
                key={i}
                aria-label={widget.title}
                className={
                  'min-w-0 rounded-lg border bg-card p-3 text-card-foreground [overflow-wrap:anywhere] ' +
                  (widget.kind === 'metric' &&
                  (widgets[i - 1]?.kind === 'metric' || widgets[i + 1]?.kind === 'metric')
                    ? 'has-[[aria-expanded=true]]:col-span-full'
                    : 'col-span-full')
                }
              >
                <h3 className="mb-1 text-sm font-semibold">{widget.title}</h3>
                {blocked ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    {blocked}
                  </p>
                ) : (
                  'rows' in data && (
                    <>
                      {widget.actions?.includes('create') &&
                        (data.custom ? (
                          <CollectionAction data={data.custom} jobId={filters.jobId} />
                        ) : (
                          widget.source === 'tasks' && <ConnectedTaskCreate jobId={filters.jobId} />
                        ))}
                      {data.warning && <p className="text-xs text-muted-foreground">{data.warning}</p>}
                      <Results
                        custom={data.custom}
                        widget={widget}
                        groups={connectedGroups(widget, data.rows, filters, jobs)}
                        names={names}
                        selectJob={(id) => onChange({ ...filters, jobId: id })}
                      />
                    </>
                  )
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
