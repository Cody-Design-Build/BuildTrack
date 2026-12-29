import { matches, targets, title, type Catalog, type Row, type Table } from './rows';

export type Filter = { field: string; op: string; value: string };
export type View = {
  version: 1;
  columns: string[];
  widths: Record<string, number>;
  filters: Filter[];
  sorts: { field: string; descending: boolean }[];
  group: string;
};

export function initial(table: Table): View {
  return { version: 1, columns: table.fields.length > 1 ? table.fields.filter(field => field !== 'id') : table.fields, widths: {}, filters: [], sorts: [], group: '' };
}

export function kind(field: string) {
  if (
    [
      'start',
      'end',
      'due',
      'date',
      'created',
      'updated',
      'received',
      'invited',
      'startDate',
      'endDate',
      'targetDate',
    ].includes(field)
  )
    return 'date';
  if (['done', 'closed', 'primary'].includes(field)) return 'boolean';
  if (['amount', 'quantity', 'unitCost', 'progress', 'markup', 'version'].includes(field)) return 'number';
  return 'text';
}

export function operators(field: string) {
  const type = kind(field);
  const options =
    type === 'date'
      ? ['this week', 'today', 'before', 'after', 'is']
      : type === 'boolean'
        ? ['is', 'is not']
        : type === 'number'
          ? ['is', 'greater than', 'less than']
          : ['contains', 'is', 'is not'];
  return [...options, 'empty', 'not empty'];
}

export function textOf(tables: Catalog, table: Table, row: Row, field: string) {
  const value = row[field];
  if (value == null || value === '') return '';
  const refs = targets(table.key, field);
  if (refs.length)
    return [value]
      .flat()
      .map((id) => {
        for (const key of refs) {
          const target = tables.get(key);
          const linked = target?.index.get(String(id));
          if (target && linked) return title(target, linked);
        }
        return 'Unavailable';
      })
      .join(', ');
  if (field === 'done') return value ? 'Done' : 'Open';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (kind(field) === 'date') return String(value).slice(0, 10);
  return Array.isArray(value) ? value.join(', ') : String(value);
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export function evaluate(tables: Catalog, table: Table, view: View, search: string, today: string) {
  const date = new Date(today + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  const start = date.toISOString().slice(0, 10);
  date.setUTCDate(date.getUTCDate() + 7);
  const end = date.toISOString().slice(0, 10);
  const text = (row: Row, f: string) => textOf(tables, table, row, f);
  const rows = table.rows.filter(
    (row) =>
      matches(tables, table, row, search) &&
      view.filters.every(({ field, op, value }) => {
        const actual = text(row, field);
        if (op === 'empty') return !actual;
        if (op === 'not empty') return !!actual;
        if (op === 'this week') return actual >= start && actual < end;
        if (op === 'today') return actual === today;
        if (!value.trim()) return true;
        if (!actual) return false;
        const diff = kind(field) === 'number' ? Number(actual) - Number(value) : collator.compare(actual, value.trim());
        switch (op) {
          case 'contains':
            return actual.toLowerCase().includes(value.trim().toLowerCase());
          case 'is':
            return diff === 0;
          case 'is not':
            return diff !== 0;
          case 'greater than':
          case 'after':
            return diff > 0;
          case 'less than':
          case 'before':
            return diff < 0;
          default:
            return false;
        }
      }),
  );
  if (view.sorts.length)
    rows.sort((a, b) => {
      for (const { field, descending } of view.sorts) {
        const x = text(a, field),
          y = text(b, field);
        if (!x !== !y) return x ? -1 : 1;
        const diff = kind(field) === 'number' ? Number(x) - Number(y) : collator.compare(x, y);
        if (diff) return descending ? -diff : diff;
      }
      return a.id.localeCompare(b.id);
    });
  const map = new Map<string, { key: string; name: string; rows: Row[] }>();
  for (const row of rows) {
    const name = view.group ? text(row, view.group) : '';
    const key = name && targets(table.key, view.group).length ? JSON.stringify(row[view.group]) : name;
    const group = map.get(key) ?? { key, name, rows: [] };
    group.rows.push(row);
    map.set(key, group);
  }
  return { rows, groups: [...map.values()].sort((a, b) => collator.compare(a.name, b.name)) };
}

// Session drafts may be stale or incomplete after a browser restore.
export function restore(table: Table, json: string): View {
  const v: View = JSON.parse(json);
  const field = (f: string) => table.fields.includes(f);
  if (
    v?.version !== 1 ||
    !Array.isArray(v.columns) ||
    !v.columns.length ||
    !v.columns.every(field) ||
    new Set(v.columns).size !== v.columns.length ||
    !v.widths ||
    typeof v.widths !== 'object' ||
    Array.isArray(v.widths) ||
    !Object.entries(v.widths).every(([f, n]) => field(f) && Number.isFinite(n) && n >= 108 && n <= 540) ||
    !Array.isArray(v.filters) ||
    !v.filters.every((r) => r && field(r.field) && operators(r.field).includes(r.op) && typeof r.value === 'string') ||
    !Array.isArray(v.sorts) ||
    !v.sorts.every((s) => s && field(s.field) && typeof s.descending === 'boolean') ||
    !(v.group === '' || field(v.group))
  )
    return initial(table);
  return v;
}
