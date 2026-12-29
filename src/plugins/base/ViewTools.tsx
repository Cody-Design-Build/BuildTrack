import { ArrowDown, ArrowUp, X, Columns3, ListFilter, ArrowDownUp, Group, RotateCcw } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { label, type Table } from './rows';
import { kind, operators, type View } from './view';

export function width(view: View, field: string) {
  return view.widths[field] ?? (field === view.columns[0] ? 224 : 164);
}
export function Resize({ view, field, change }: { view: View; field: string; change: (v: View) => void }) {
  const size = width(view, field);
  function resize(value: number) {
    change({ ...view, widths: { ...view.widths, [field]: Math.max(108, Math.min(540, value)) } });
  }
  return (
    <span
      role="separator"
      aria-orientation="vertical"
      tabIndex={0}
      aria-label={'Resize ' + label(field)}
      aria-valuenow={size}
      aria-valuemin={108}
      aria-valuemax={540}
      className="absolute inset-y-0 right-0 w-2 touch-none cursor-col-resize hover:bg-primary/40 focus:bg-primary/40"
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          resize(size + (e.key === 'ArrowLeft' ? -12 : 12));
        }
      }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.dataset.start = String(e.clientX - size);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(e.clientX - Number(e.currentTarget.dataset.start));
      }}
    />
  );
}

const input = 'min-w-0 rounded-md border bg-card px-2 h-9 text-sm';
const btn = 'inline-flex items-center justify-center gap-1 rounded-md p-2 text-sm hover:bg-muted disabled:opacity-30';
export function ViewTools({
  table,
  view,
  change,
  reset,
}: {
  table: Table;
  view: View;
  change: (v: View) => void;
  reset: () => void;
}) {
  const { filters, sorts, columns } = view;
  const fields = table.fields;
  const options = fields.map((f) => (
    <option key={f} value={f}>
      {label(f)}
    </option>
  ));
  const next = fields.find((f) => !sorts.some((s) => s.field === f));
  const ordered = [...columns, ...fields.filter((f) => !columns.includes(f))];
  function move(i: number, delta: number) {
    const list = [...columns];
    list.splice(i + delta, 0, ...list.splice(i, 1));
    change({ ...view, columns: list });
  }
  function rule(field: string) {
    return { field, op: operators(field)[0], value: kind(field) === 'boolean' ? (field === 'done' ? 'Open' : 'Yes') : '' };
  }
  const panels = [
    {
      name: 'Columns',
      icon: Columns3,
      count: fields.length - columns.length,
      body: ordered.map((f, i) => (
        <div key={f} className="flex items-center gap-2">
          <label className="flex flex-1 items-center gap-2">
            <input
              type="checkbox"
              checked={columns.includes(f)}
              disabled={columns.length === 1 && columns.includes(f)}
              onChange={() =>
                change({ ...view, columns: columns.includes(f) ? columns.filter((c) => c !== f) : [...columns, f] })
              }
            />
            {label(f)}
          </label>
          {columns.includes(f) && (
            <>
              {[-1, 1].map((d) => (
                <button
                  key={d}
                  className={btn}
                  aria-label={'Move ' + label(f) + (d < 0 ? ' up' : ' down')}
                  disabled={i + d < 0 || i + d >= columns.length}
                  onClick={() => move(i, d)}
                >
                  {d < 0 ? <ArrowUp size={15} /> : <ArrowDown size={15} />}
                </button>
              ))}
            </>
          )}
        </div>
      )),
    },
    {
      name: 'Filter',
      icon: ListFilter,
      count: filters.length,
      body: (
        <>
          <p className="text-muted-foreground">Match all conditions</p>
          {filters.map((r, i) => {
            const set = (v: typeof r) => change({ ...view, filters: filters.map((a, j) => (j === i ? v : a)) });
            return (
              <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-1">
                <select
                  className={input}
                  aria-label="Filter field"
                  value={r.field}
                  onChange={(e) => set(rule(e.target.value))}
                >
                  {options}
                </select>
                <select
                  className={input}
                  aria-label="Condition"
                  value={r.op}
                  onChange={(e) => set({ ...r, op: e.target.value })}
                >
                  {operators(r.field).map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
                <button
                  className={btn}
                  aria-label="Remove filter"
                  onClick={() => change({ ...view, filters: filters.filter((a) => a !== r) })}
                >
                  <X size={16} />
                </button>
                {!['empty', 'not empty', 'today', 'this week'].includes(r.op) &&
                  (kind(r.field) === 'boolean' ? (
                    <select
                      className={input + ' col-span-2'}
                      aria-label="Filter value"
                      value={r.value}
                      onChange={(e) => set({ ...r, value: e.target.value })}
                    >
                      {(r.field === 'done' ? ['Open', 'Done'] : ['Yes', 'No']).map((o) => (
                        <option key={o}>{o}</option>
                      ))}
                    </select>
                  ) : (
                    <input
                      aria-label="Filter value"
                      className={input + ' col-span-2'}
                      placeholder="Enter value"
                      type={kind(r.field)}
                      value={r.value}
                      onChange={(e) => set({ ...r, value: e.target.value })}
                    />
                  ))}
              </div>
            );
          })}
          <button className={btn} onClick={() => change({ ...view, filters: [...filters, rule(columns[0])] })}>
            + Add filter
          </button>
        </>
      ),
    },
    {
      name: 'Sort',
      icon: ArrowDownUp,
      count: sorts.length,
      body: (
        <>
          {sorts.map((s, i) => (
            <div key={s.field} className="flex gap-1">
              <select
                aria-label="Sort field"
                className={input + ' flex-1'}
                value={s.field}
                onChange={(e) =>
                  change({ ...view, sorts: sorts.map((a) => (a === s ? { ...s, field: e.target.value } : a)) })
                }
              >
                {fields
                  .filter((f) => !sorts.some((a) => a !== s && a.field === f))
                  .map((f) => (
                    <option key={f} value={f}>
                      {label(f)}
                    </option>
                  ))}
              </select>
              <select
                aria-label="Direction"
                className={input}
                value={s.descending ? 'Descending' : 'Ascending'}
                onChange={() =>
                  change({ ...view, sorts: sorts.map((a) => (a === s ? { ...s, descending: !s.descending } : a)) })
                }
              >
                <option>Ascending</option>
                <option>Descending</option>
              </select>
              <button
                className={btn}
                aria-label="Remove sort"
                onClick={() => change({ ...view, sorts: sorts.filter((_, j) => i !== j) })}
              >
                <X size={16} />
              </button>
            </div>
          ))}
          <button
            disabled={!next}
            className={btn}
            onClick={() => next && change({ ...view, sorts: [...sorts, { field: next, descending: false }] })}
          >
            + Add sort
          </button>
        </>
      ),
    },
    {
      name: 'Group',
      icon: Group,
      count: view.group ? 1 : 0,
      body: (
        <select
          aria-label="Group by"
          className={input}
          value={view.group}
          onChange={(e) => change({ ...view, group: e.target.value })}
        >
          <option value="">No grouping</option>
          {options}
        </select>
      ),
    },
  ];
  return (
    <div className="flex shrink-0 flex-wrap gap-1">
      {panels.map(({ name, icon: Icon, count, body }) => (
        <Popover key={name}>
          <PopoverTrigger className={btn + (count ? ' bg-primary/10 text-primary' : '')}>
            <Icon size={15} />
            {name}
            {count > 0 && ' ' + count}
          </PopoverTrigger>
          <PopoverContent align="start" className="grid max-h-[60dvh] w-[min(360px,88vw)] gap-2 overflow-auto text-sm">
            <strong>{name}</strong>
            {body}
          </PopoverContent>
        </Popover>
      ))}
      <button className={btn + ' text-muted-foreground'} onClick={reset}>
        <RotateCcw size={14} />
        Reset
      </button>
    </div>
  );
}
