import { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import type { ConnectedSource, ConnectedWidget } from '../connected';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Checkbox } from './ui/checkbox';

const actionLabels = {
  complete: 'Complete or reopen',
  assign: 'Reassign',
  edit: 'Edit task',
  create: 'Create task',
  agent: 'Ask Agent',
};
const measures = {
  count: 'Count',
  sum: 'Total amount',
  average: 'Average amount',
  overdue: 'Overdue tasks',
  completion: 'Completion rate',
  duration: 'Average duration',
  unassigned: 'Unassigned',
  budget: 'Budget',
  actual: 'Actual cost',
  remaining: 'Budget remaining',
};
const groupings = {
  job: 'Job',
  status: 'Status',
  month: 'Month',
  week: 'Week',
  vendor: 'Vendor',
  assignee: 'Assignee',
};
const kinds = { metric: 'Metric', bar: 'Bar chart', table: 'Records' };
const label = 'grid min-w-0 gap-1 text-xs font-medium text-muted-foreground';
const field = 'h-9 w-full min-w-0 rounded-md border bg-background px-2 text-sm text-foreground';

function Choice<T extends string>({
  name,
  value,
  options,
  labels,
  change,
}: {
  name: string;
  value: T;
  options: readonly T[];
  labels: Record<T, string>;
  change: (value: T) => void;
}) {
  return (
    <label className={label}>
      {name}
      <select
        className={field}
        value={value}
        onChange={(e) => {
          const option = options.find((k) => k === e.target.value);
          if (option) change(option);
        }}
      >
        {!options.includes(value) && (
          <option disabled value={value}>
            Unavailable
          </option>
        )}
        {options.map((option) => (
          <option key={option} value={option}>
            {labels[option]}
          </option>
        ))}
      </select>
    </label>
  );
}

// Keep incomplete titles and trailing spaces here until the user finishes typing.
function TextField({
  title = false,
  value,
  change,
}: {
  title?: boolean;
  value?: string;
  change: (next: string) => void;
}) {
  const [draft, setDraft] = useState<string>();
  return (
    <Input
      aria-label={title ? 'Connected title' : 'Status'}
      maxLength={80}
      className="text-foreground"
      value={draft ?? value ?? ''}
      placeholder={title ? 'Title' : 'Any status'}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        if (!title || text.trim()) change(text.trim());
      }}
      onBlur={() => setDraft(undefined)}
    />
  );
}

function initial(item: ConnectedSource): ConnectedWidget {
  return {
    title: item.label.slice(0, 80),
    source: item.source,
    collection: item.collection,
    kind: 'metric',
    measure: 'count',
  };
}

export function ConnectedEditor({
  widgets,
  catalog,
  onChange,
}: {
  widgets: ConnectedWidget[];
  catalog: ConnectedSource[];
  onChange: (next: ConnectedWidget[]) => void;
}) {
  const first = catalog.find((item) => item.source === 'tasks') ?? catalog[0];
  return (
    <div className="@container min-w-0 space-y-2">
      {widgets.map((widget, i) => {
        const current = catalog.findIndex(
          (item) => item.source === widget.source && item.collection === widget.collection,
        );
        const groups = catalog[current]?.groups ?? [];
        const update = (patch: Partial<ConnectedWidget>) =>
          onChange(widgets.map((w, j) => (i === j ? { ...w, ...patch } : w)));
        function move(delta: number) {
          const next = [...widgets];
          next.splice(i, 1);
          next.splice(i + delta, 0, widget);
          onChange(next);
        }
        return (
          <section
            key={i}
            aria-label={'Connected widget ' + (i + 1)}
            className="min-w-0 space-y-2 rounded-md border p-3"
          >
            <div className="flex min-w-0 items-center gap-1">
              <TextField title value={widget.title} change={(title) => update({ title })} />
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={i === 0}
                aria-label={'Move ' + widget.title + ' up'}
                onClick={() => move(-1)}
              >
                <ArrowUp />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={i === widgets.length - 1}
                aria-label={'Move ' + widget.title + ' down'}
                onClick={() => move(1)}
              >
                <ArrowDown />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={'Remove ' + widget.title}
                onClick={() => onChange(widgets.filter((_, j) => i !== j))}
              >
                <X />
              </Button>
            </div>
            <div className="grid min-w-0 gap-2 @sm:grid-cols-2 @3xl:grid-cols-3">
              <label className={label}>
                Data source
                <select
                  className={field}
                  value={current}
                  onChange={(e) => {
                    const source = catalog[Number(e.target.value)];
                    if (source)
                      onChange(
                        widgets.map((w, j) =>
                          j === i
                            ? {
                                ...initial(source),
                                title: w.title === catalog[current]?.label ? source.label.slice(0, 80) : w.title,
                              }
                            : w,
                        ),
                      );
                  }}
                >
                  {current === -1 && (
                    <option value={-1} disabled>
                      Unavailable source
                    </option>
                  )}
                  {catalog.map((source, index) => (
                    <option key={index} value={index}>
                      {source.label}
                    </option>
                  ))}
                </select>
              </label>
              <Choice
                name="Display"
                value={widget.kind}
                options={groups.length ? ['metric', 'bar', 'table'] : ['metric', 'table']}
                labels={kinds}
                change={(kind) =>
                  update({
                    kind,
                    groupBy: kind === 'bar' ? groups[0] : undefined,
                    measure: kind === 'table' ? 'count' : widget.measure,
                  })
                }
              />
              {widget.kind !== 'table' && (
                <Choice
                  name="Calculation"
                  value={widget.measure}
                  options={catalog[current]?.measures ?? []}
                  labels={measures}
                  change={(measure) =>
                    update({
                      measure,
                      status:
                        widget.source === 'banking' && ['sum', 'average'].includes(measure)
                          ? undefined
                          : widget.status,
                    })
                  }
                />
              )}
              {widget.kind === 'bar' && (
                <Choice
                  name="Group by"
                  value={widget.groupBy ?? groups[0]}
                  options={groups}
                  labels={groupings}
                  change={(groupBy) => update({ groupBy })}
                />
              )}
              {widget.source === 'banking' ? (
                ['average', 'sum'].includes(widget.measure) ? (
                  <p className="self-end pb-2 text-xs text-muted-foreground">Posted transactions only</p>
                ) : (
                  <Choice
                    name="Status"
                    value={widget.status ?? ''}
                    options={['', 'Posted', 'Pending']}
                    labels={{ '': 'All transactions', Posted: 'Posted', Pending: 'Pending' }}
                    change={(status) => update({ status: status || undefined })}
                  />
                )
              ) : (
                widget.source !== 'custom' && (
                  <label className={label}>
                    Status
                    <TextField value={widget.status} change={(status) => update({ status: status || undefined })} />
                  </label>
                )
              )}
            </div>
            {!!catalog[current]?.actions?.length && (
              <fieldset className="mt-3 flex flex-wrap gap-x-4 gap-y-2 border-t pt-2">
                <legend className="text-xs font-medium text-muted-foreground">
                  {widget.source === 'custom' ? 'Record actions' : 'Task actions'}
                </legend>
                {catalog[current].actions?.map((action) => {
                  const actions = widget.actions ?? [];
                  return (
                    <label key={action} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={actions.includes(action)}
                        onCheckedChange={(checked) => {
                          const next = checked ? [...actions, action] : actions.filter((value) => value !== action);
                          update({ actions: next.length ? next : undefined });
                        }}
                      />
                      {widget.source === 'custom'
                        ? action === 'create'
                          ? 'Create record'
                          : 'Edit record'
                        : actionLabels[action]}
                    </label>
                  );
                })}
                <p className="w-full text-xs text-muted-foreground">
                  Leave unchecked for a read-only view. Each person's permissions still apply.
                </p>
              </fieldset>
            )}
          </section>
        );
      })}
      {first && widgets.length < 12 && (
        <Button type="button" size="sm" variant="outline" onClick={() => onChange([...widgets, initial(first)])}>
          <Plus /> Add connected widget
        </Button>
      )}
    </div>
  );
}
