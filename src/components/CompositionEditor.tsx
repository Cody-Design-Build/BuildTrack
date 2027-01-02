import { ConnectedEditor } from './ConnectedEditor';
import { useConnectedData } from '../useConnectedData';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Plus, X } from 'lucide-react';
import { useState } from 'react';
import type { Composition, CompositionFilters, DataWidget, Widget } from '../composition';
import { ACCOUNT_TYPES, JOB_STATUSES } from '../data';
import { usePlugins } from '../plugins/registry';
import { useStore } from '../store';
import { Button } from './ui/button';

export function starterComposition(): Composition {
  return {
    rows: [
      [
        { title: 'Open tasks', source: 'tasks', kind: 'metric', status: 'Open' },
        { title: 'Jobs', source: 'jobs', kind: 'metric' },
        { title: 'Contacts', source: 'contacts', kind: 'metric' },
      ],
      [
        { title: 'To do', source: 'tasks', kind: 'list', status: 'Open', sort: 'date' },
        { title: 'Jobs by status', source: 'jobs', kind: 'table', groupBy: 'status' },
      ],
    ],
  };
}

const field = 'h-8 min-w-0 w-full rounded-md border bg-background px-2 text-sm font-normal text-foreground';
const labelStyle = 'grid min-w-0 gap-1 text-xs font-medium text-muted-foreground';
const sources = { tasks: 'Tasks', jobs: 'Jobs', contacts: 'Contacts' };
const kinds = { metric: 'Metric', list: 'List', table: 'Table', bar: 'Bar chart', text: 'Text' };
const dueDates = { '': 'Any', overdue: 'Overdue', today: 'Today', lookahead: 'Next 14 days' };

function Choice<T extends string>({
  label,
  value,
  options,
  change,
}: {
  label: string;
  value: T;
  options: Partial<Record<T, string>>;
  change: (next: T) => void;
}) {
  const keys: T[] = [];
  for (const key in options) keys.push(key);
  return (
    <label className={labelStyle}>
      {label}
      <select
        className={field}
        value={value}
        onChange={(event) => {
          const next = keys.find((key) => key === event.target.value);
          if (next !== undefined) change(next);
        }}
      >
        {keys.map((key) => (
          <option key={key} value={key}>
            {options[key]}
          </option>
        ))}
      </select>
    </label>
  );
}

// The enclosing surface is validated after every edit. Keep unfinished text here until blur.
function TextField({
  label,
  value,
  change,
  title = false,
  optionalTitle = false,
}: {
  label: string;
  value?: string;
  change: (value: string) => void;
  title?: boolean;
  optionalTitle?: boolean;
}) {
  const [draft, setDraft] = useState<string>();
  return (
    <label className={labelStyle}>
      {label}
      <input
        className={field}
        maxLength={title || optionalTitle ? 80 : 160}
        value={draft ?? value ?? ''}
        onBlur={() => setDraft(undefined)}
        onChange={(event) => {
          const text = event.target.value;
          setDraft(text);
          if (!title || text.trim()) change(text.trim());
        }}
      />
    </label>
  );
}

function WidgetFields({ widget, change }: { widget: Widget; change: (widget: Widget) => void }) {
  const [draft, setDraft] = useState<string>();
  if (widget.kind === 'text')
    return (
      <div className="grid gap-2 border-t p-3">
        <Choice<Widget['kind']>
          label="Display"
          value={widget.kind}
          options={kinds}
          change={(next) => {
            if (next !== 'text')
              change({
                title: widget.title ?? 'Tasks',
                source: 'tasks',
                kind: next,
                groupBy: next === 'bar' ? 'status' : undefined,
              });
          }}
        />
        <TextField
          label="Heading (optional)"
          optionalTitle
          value={widget.title}
          change={(title) => change({ ...widget, title: title || undefined })}
        />
        <label className={labelStyle}>
          Text
          <textarea
            maxLength={2000}
            rows={5}
            className={field + ' h-auto py-2'}
            value={draft ?? widget.text}
            onChange={(event) => {
              const text = event.target.value;
              setDraft(text);
              if (text.trim()) change({ ...widget, text: text.trim() });
            }}
            onBlur={() => setDraft(undefined)}
          />
        </label>
      </div>
    );
  const { source, kind } = widget;
  const statuses =
    source === 'tasks'
      ? ['Open', 'Done']
      : source === 'jobs'
        ? JOB_STATUSES.map((status) => status.name)
        : ['Person', 'Company', ...ACCOUNT_TYPES];
  const patch = (fields: Partial<DataWidget>) => change({ ...widget, ...fields });
  return (
    <div className="grid gap-2 border-t p-3">
      <TextField title label="Title" value={widget.title} change={(title) => patch({ title })} />
      <Choice
        label="Source"
        value={source}
        options={sources}
        change={(next) =>
          patch({
            source: next,
            status: undefined,
            due: undefined,
            groupBy: kind === 'bar' ? 'status' : undefined,
            sort: undefined,
            descending: undefined,
            title: widget.title === sources[source] ? sources[next] : widget.title,
          })
        }
      />
      <Choice<Widget['kind']>
        label="Display"
        value={kind}
        options={kinds}
        change={(next) =>
          next === 'text'
            ? change({ kind: 'text', text: 'Write here' })
            : patch(
                next === 'metric' || next === 'bar'
                  ? {
                      kind: next,
                      sort: undefined,
                      descending: undefined,
                      groupBy: next === 'bar' ? (widget.groupBy ?? 'status') : undefined,
                    }
                  : { kind: next },
              )
        }
      />
      <TextField label="Search" value={widget.search} change={(search) => patch({ search: search || undefined })} />
      <label className={labelStyle}>
        {source === 'contacts' ? 'Contact type' : 'Status'}
        <select
          className={field}
          value={widget.status ?? ''}
          onChange={(event) => {
            const status = event.target.value || undefined;
            patch({ status, due: status === 'Done' ? undefined : widget.due });
          }}
        >
          <option value="">Any</option>
          {widget.status && !statuses.includes(widget.status) && <option>{widget.status}</option>}
          {statuses.map((status) => (
            <option key={status}>{status}</option>
          ))}
        </select>
      </label>
      {source === 'tasks' && (
        <Choice
          label="Task due date"
          value={widget.due ?? ''}
          options={dueDates}
          change={(due) =>
            patch({ due: due || undefined, status: due && widget.status === 'Done' ? 'Open' : widget.status })
          }
        />
      )}
      {kind !== 'metric' && kind !== 'bar' && (
        <>
          <Choice
            label="Sort by"
            value={widget.sort ?? 'name'}
            options={{
              name: 'Name',
              status: source === 'contacts' ? 'Contact type' : 'Status',
              ...(source !== 'contacts' && { date: source === 'jobs' ? 'End date' : 'Due date' }),
              ...(source !== 'jobs' && { job: 'Job' }),
            }}
            change={(sort) => patch({ sort })}
          />
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={!!widget.descending}
              onChange={(event) => patch({ descending: event.target.checked })}
            />
            Descending
          </label>
        </>
      )}
      {kind !== 'metric' && (
        <Choice
          label="Group by"
          value={widget.groupBy ?? ''}
          options={{
            ...(kind !== 'bar' && { '': 'No grouping' }),
            status: source === 'contacts' ? 'Contact type' : 'Status',
            ...(source !== 'jobs' && { job: 'Job' }),
          }}
          change={(groupBy) => patch({ groupBy: groupBy || undefined })}
        />
      )}
    </div>
  );
}

function SharedFilters({
  filters,
  change,
}: {
  filters: CompositionFilters;
  change: (value: CompositionFilters) => void;
}) {
  const { db } = useStore();
  const jobsEnabled = usePlugins().some((plugin) => plugin.routes?.some((route) => route.path === '/jobs'));
  return (
    <details className="rounded-lg border">
      <summary className="cursor-pointer p-3 text-sm font-medium">Shared filters</summary>
      <div className="grid gap-3 border-t p-3 sm:grid-cols-2">
        <TextField
          label="Shared search"
          value={filters.search}
          change={(search) => change({ ...filters, search: search || undefined })}
        />
        {(jobsEnabled || filters.jobId) && (
          <label className={labelStyle}>
            Job
            <select
              className={field}
              value={filters.jobId ?? ''}
              onChange={(event) => change({ ...filters, jobId: event.target.value || undefined })}
            >
              <option value="">All jobs</option>
              {filters.jobId && (!jobsEnabled || !db.jobs.some((job) => job.id === filters.jobId)) && (
                <option value={filters.jobId}>Unavailable job</option>
              )}
              {jobsEnabled &&
                db.jobs.map((job) => (
                  <option key={job.id} value={job.id}>
                    {job.name}
                  </option>
                ))}
            </select>
          </label>
        )}
        <Choice
          label="Task due date"
          value={filters.due ?? ''}
          options={dueDates}
          change={(due) => change({ ...filters, due: due || undefined })}
        />
        <label className="flex items-center gap-2 self-end py-1 text-sm">
          <input
            type="checkbox"
            checked={filters.assignee === 'me'}
            onChange={(event) => change({ ...filters, assignee: event.target.checked ? 'me' : undefined })}
          />
          Assigned to me
        </label>
      </div>
    </details>
  );
}

function moved<T>(items: T[], index: number, offset: number) {
  const next = [...items];
  next.splice(index + offset, 0, ...next.splice(index, 1));
  return next;
}

function OrderButtons({
  name,
  index,
  count,
  move,
  remove,
  horizontal = false,
}: {
  name: string;
  index: number;
  count: number;
  move: (offset: number) => void;
  remove: () => void;
  horizontal?: boolean;
}) {
  return (
    <div className="flex shrink-0">
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        disabled={!index}
        onClick={() => move(-1)}
        aria-label={`Move ${name} ${horizontal ? 'left' : 'up'}`}
      >
        {horizontal ? <ArrowLeft /> : <ArrowUp />}
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        disabled={index === count - 1}
        onClick={() => move(1)}
        aria-label={`Move ${name} ${horizontal ? 'right' : 'down'}`}
      >
        {horizontal ? <ArrowRight /> : <ArrowDown />}
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        disabled={horizontal && count === 1}
        onClick={remove}
        aria-label={`Remove ${name}`}
      >
        <X />
      </Button>
    </div>
  );
}

function newWidget(): Widget {
  return { title: 'Tasks', source: 'tasks', kind: 'list' };
}

export function CompositionEditor({
  value,
  onChange,
}: {
  value: Composition;
  onChange: (next: Composition) => void;
}) {
  const { rows } = value;
  const {catalog}=useConnectedData();
  const update = (rows: Widget[][]) => onChange({ ...value, rows });
  return (
    <div className="min-w-0 space-y-3">
      <ConnectedEditor widgets={value.connected??[]} catalog={catalog}
        onChange={widgets=>onChange({...value,connected:widgets.length?widgets:undefined,range:widgets.length?value.range:undefined})}/>
      {rows.some((row) => row.some((widget) => widget.kind !== 'text')) && (
        <SharedFilters filters={value.filters ?? {}} change={(filters) => onChange({ ...value, filters })} />
      )}
      {rows.map((row, i) => {
        const replace = (next: Widget[]) => update(rows.map((items, index) => (index === i ? next : items)));
        return (
          <section key={i} className="min-w-0 space-y-2 rounded-lg border bg-muted/30 p-2">
            <div className="flex items-center justify-between gap-1">
              <h3 className="pl-1 text-sm font-medium">Row {i + 1}</h3>
              <OrderButtons
                name={`row ${i + 1}`}
                count={rows.length}
                index={i}
                move={(offset) => update(moved(rows, i, offset))}
                remove={() => update(rows.filter((_, index) => index !== i))}
              />
            </div>
            <div className="grid items-start gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr))]">
              {row.map((widget, j) => (
                <div key={j} className="min-w-0 rounded-md border bg-background">
                  <div className="flex items-center justify-between gap-1 border-b px-2">
                    <span className="truncate text-xs text-muted-foreground">
                      {widget.kind === 'text' ? 'Text' : sources[widget.source] + ' · ' + kinds[widget.kind]}
                    </span>
                    <OrderButtons
                      horizontal
                      name={`row ${i + 1} column ${j + 1}`}
                      count={row.length}
                      index={j}
                      move={(offset) => replace(moved(row, j, offset))}
                      remove={() => replace(row.filter((_, index) => index !== j))}
                    />
                  </div>
                  <details>
                    <summary className="cursor-pointer break-words p-3 text-sm font-medium">
                      {widget.title ?? 'Text'}
                    </summary>
                    <WidgetFields
                      widget={widget}
                      change={(next) => replace(row.map((item, index) => (index === j ? next : item)))}
                    />
                  </details>
                </div>
              ))}
            </div>
            {row.length < 3 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`Add column to row ${i + 1}`}
                onClick={() => replace([...row, newWidget()])}
              >
                <Plus />
                Add column
              </Button>
            )}
          </section>
        );
      })}
      {rows.length < 8 && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => update([...rows, [newWidget()]])}>
            <Plus />
            Add row
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => update([...rows, [{ kind: 'text', text: 'Write here' }]])}
          >
            <Plus /> Add text
          </Button>
        </div>
      )}
    </div>
  );
}
