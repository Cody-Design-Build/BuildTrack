import type { RecordRef } from '../../core/notes/types';
import type { Db } from '../../data';
import { isVisibleToMe, meOf } from '../../model';
import type { PluginBase } from '../sdk';

// Only these scalar fields and string lists can reach the grid, search or JSON panel.
const definitions = [
  ['Operations', 'jobs', 'name status address start end progress closed'],
  ['Operations', 'tasks', 'name done jobId due assignees projectId partyId type createdBy'],
  ['Operations', 'projects', 'name status jobId ownerId startDate endDate targetDate'],
  ['Operations', 'projectLinks', 'role projectId partyId'],
  ['Operations', 'scheduleEntries', 'name jobId start end crewIds progress group'],
  ['Contacts', 'accounts', 'name types trade phone email address'],
  ['Contacts', 'people', 'firstName lastName email phone address'],
  ['Contacts', 'memberships', 'personId accountId title primary'],
  ['Contacts', 'jobLinks', 'role jobId partyId'],
  ['Contacts', 'team', 'name initials'],
  ['Financial', 'budgets', 'title number jobId status partyId kind'],
  ['Financial', 'budgetLines', 'name budgetId costCodeId group costType quantity unit unitCost markup vendorId'],
  ['Financial', 'costCodes', 'name number'],
  ['Financial', 'invoices', 'title number jobId status partyId date due budgetIds'],
  ['Financial', 'bills', 'title number jobId status vendorId date due'],
  ['Financial', 'payments', 'date amount jobId invoiceId billId method'],
  ['Financial', 'expenses', 'description amount jobId vendorId date costCodeId'],
  ['Purchasing', 'bidPackages', 'title number jobId status costCodeId due'],
  ['Purchasing', 'bids', 'status packageId jobId vendorId invited received'],
  ['Documents', 'packages', 'name status jobId created layout'],
  ['Documents', 'packageParts', 'packageId'],
  ['Records', 'notes', 'kind date author body'],
  ['Records', 'abouts', 'body version updated updatedBy'],
  ['Records', 'activity', 'title date jobId partyId doc amount text'],
];

export const label = (key: string) => key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
export type Value = string | string[] | number | boolean | null;
export type Row = Record<string, Value> & { id: string };
export type Table = { key: string; group: string; fields: string[]; rows: Row[]; index: Map<string, Row> };
export type Catalog = Map<string, Table>;

const links: Record<string, string[]> = {
  jobId: ['jobs'],
  projectId: ['projects'],
  partyId: ['accounts', 'people'],
  accountId: ['accounts'],
  vendorId: ['accounts'],
  supplierId: ['accounts'],
  personId: ['people'],
  contactId: ['people'],
  budgetId: ['budgets'],
  budgetIds: ['budgets'],
  costCodeId: ['costCodes'],
  billId: ['bills'],
  invoiceId: ['invoices'],
  ownerId: ['team'],
  createdBy: ['team'],
  author: ['team'],
  assignees: ['team'],
  crewIds: ['team'],
};
export function targets(key: string, field: string): string[] {
  return field === 'packageId' ? [key === 'bids' ? 'bidPackages' : 'packages'] : (links[field] ?? []);
}
export function title(table: Table, row: Row) {
  if (table.key === 'links') return [row.from, row.relationship, row.to].join(' · ');
  if (table.key === 'people') return [row.firstName, row.lastName].filter(Boolean).join(' ') || row.id;
  return String(row.name || row.title || row.number || row.description || row.id);
}

export function recordCatalog(db: Db, plugins: PluginBase[]): Catalog {
  const me = meOf(db)?.id;
  const sources = new Map<string, readonly { id: string }[]>([
    ['team', db.team],
    ['payments', db.payments],
    ['costCodes', db.costCodes],
  ]);
  const coreLists: Record<string, readonly { id: string }[]> = {
    jobs: db.jobs,
    jobLinks: db.jobLinks,
    people: db.people,
    accounts: db.accounts,
    memberships: db.memberships,
    budgets: db.budgets,
    budgetLines: db.budgetLines,
    bills: db.bills,
    invoices: db.invoices,
    expenses: db.expenses,
    activity: db.activity,
    notes: db.notes,
    abouts: db.abouts,
  };
  for (const plugin of plugins) {
    const own = plugin.explorerRows?.(db);
    for (const key of plugin.collections ?? []) {
      const list = own?.[key] ?? coreLists[key];
      if (list) sources.set(key, list);
    }
  }
  const tables: Catalog = new Map();
  for (const [group, key, names] of [...definitions, ...plugins.flatMap(p => p.explorerFields ?? [])]) {
    if (tables.has(key)) throw Error("Duplicate collection definition: " + key);
    const source = sources.get(key);
    if (!source) continue;
    const fields = [...names.split(' '), 'id'];
    const rows: Row[] = [];
    for (const record of source) {
      if (!isVisibleToMe(record as { privateFor?: string }, me)) continue;
      if (key === 'notes' || key === 'abouts') {
        const refs = [Reflect.get(record, 'about')].flat();
        if (refs.some((ref) => ref?.collection === 'tasks' && !tables.get('tasks')?.index.has(ref.id))) continue;
      }
      const row: Row = { id: record.id };
      for (const field of fields) {
        const v: unknown = Reflect.get(record, field);
        if (
          v === null ||
          typeof v === 'string' ||
          typeof v === 'number' ||
          typeof v === 'boolean' ||
          (Array.isArray(v) && v.every((item) => typeof item === 'string'))
        )
          row[field] = v;
      }
      rows.push(row);
    }
    tables.set(key, { key, group, fields, rows, index: new Map(rows.map((r) => [r.id, r])) });
  }
  return tables;
}

export function matches(tables: Catalog, table: Table, row: Row, query: string) {
  const term = query.trim().toLowerCase();
  if (!term) return true;
  return table.fields.some(field => {
    const value = row[field];
    if (value == null) return false;
    if (String(value).toLowerCase().includes(term)) return true;
    if (field === 'done' && (value ? 'done' : 'open').includes(term)) return true;
    return targets(table.key, field).some(key => {
      const target = tables.get(key);
      return target && [value].flat().some(id => {
        const linked = typeof id === 'string' && target.index.get(id);
        return linked && title(target, linked).toLowerCase().includes(term);
      });
    });
  });
}

export const junctions = ['jobLinks', 'projectLinks', 'memberships'];

export function catalog(db: Db, plugins: PluginBase[]): Catalog {
  const tables = recordCatalog(db, plugins);
  const rows: Row[] = [];
  const index = new Map<string, Row>();
  const fields = ['from', 'relationship', 'to', 'fromCollection', 'toCollection', 'title', 'primary', 'id'];
  const links = { key: 'links', group: 'Records', fields, rows, index };
  tables.set('links', links);

  function add(id: string, from: RecordRef, to: RecordRef, relationship: string, membership?: Row) {
    const source = tables.get(from.collection);
    const target = tables.get(to.collection);
    const left = source?.index.get(from.id);
    const right = target?.index.get(to.id);
    if (!source || !target || !left || !right) return;
    const row: Row = {
      id, from: title(source, left), relationship, to: title(target, right),
      fromCollection: from.collection, toCollection: to.collection,
      fromId: from.id, toId: to.id,
      title: membership?.title ?? null, primary: membership?.primary ?? null,
    };
    rows.push(row);
    index.set(id, row);
  }

  for (const key of junctions) {
    for (const row of tables.get(key)?.rows ?? []) {
      const id = key + ':' + row.id;
      if (key === 'memberships') {
        add(id, { collection: 'people', id: String(row.personId) }, { collection: 'accounts', id: String(row.accountId) }, 'Member of', row);
      } else {
        const job = key === 'jobLinks';
        const party = String(row.partyId);
        const collection = tables.get('people')?.index.has(party) ? 'people' : 'accounts';
        add(id, { collection: job ? 'jobs' : 'projects', id: String(job ? row.jobId : row.projectId) }, { collection, id: party }, String(row.role));
      }
    }
    tables.delete(key);
  }
  const endpoint = (ref: RecordRef) => junctions.includes(ref.collection) ? { collection: 'links', id: ref.collection + ':' + ref.id } : ref;
  for (const link of db.links) add(link.id, endpoint(link.from), endpoint(link.to), 'Related to');
  return tables;
}
