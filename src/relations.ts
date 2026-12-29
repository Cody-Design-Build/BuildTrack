import type { Db } from './data';
import type { RecordRef } from './core/notes/types';

export type Relation = { id: string; from: RecordRef; to: RecordRef; type: 'related' };
type Visible = ReadonlyMap<string, { index: ReadonlyMap<string, unknown> }>;
const key = (r: RecordRef) => JSON.stringify([r.collection, r.id]);
const visible = (tables: Visible, r: RecordRef) => tables.get(r.collection)?.index.has(r.id);

export function related(db: Db, tables: Visible, ref: RecordRef): RecordRef[] {
  if (!visible(tables, ref)) return [];
  const result: RecordRef[] = [];
  for (const { from, to, type } of db.links) {
    if (type !== 'related') continue;
    const other = key(from) === key(ref) ? to : key(to) === key(ref) ? from : undefined;
    if (other && visible(tables, other)) result.push(other);
  }
  return result;
}

export function relate(db: Db, tables: Visible, a: RecordRef, b: RecordRef, remove = false): Db {
  if (!visible(tables, a) || !visible(tables, b) || key(a) === key(b)) throw Error('Choose two visible, distinct records.');
  const [from, to] = key(a) < key(b) ? [a, b] : [b, a];
  const id = JSON.stringify(['related', key(from), key(to)]);
  if (db.links.some((l) => l.id === id) !== remove) return db;
  return { ...db, links: remove ? db.links.filter((l) => l.id !== id) : [...db.links, { id, from, to, type: 'related' }] };
}

// A disabled or missing module isn't evidence that an endpoint was deleted.
export function removeDeletedLinks(before: Db, next: Db): Db {
  if (!next.links?.length || before === next) return next;
  const removed = new Map<string, Set<string>>();
  function deleted({ collection, id }: RecordRef) {
    const old = Reflect.get(before, collection);
    const current = Reflect.get(next, collection);
    if (old === current || !Array.isArray(old) || !Array.isArray(current)) return false;
    if (!removed.has(collection)) {
      const kept = new Set(current.map((r) => r.id));
      removed.set(collection, new Set(old.map((r) => r.id).filter((id) => !kept.has(id))));
    }
    return removed.get(collection)!.has(id);
  }
  const links = next.links.filter((l) => !deleted(l.from) && !deleted(l.to));
  return links.length === next.links.length ? next : { ...next, links };
}
