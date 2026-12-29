import type { AnyDb, Changes, Key, Row } from './records';

const sources = {
  jobLinks: ['jobs', 'jobId', 'partyId', 'jobs.participant'],
  projectLinks: ['projects', 'projectId', 'partyId', 'projects.participant'],
  memberships: ['people', 'personId', 'accountId', 'contacts.membership'],
} as const;
type Source = keyof typeof sources;
const owned = (s: string): s is Source => Object.prototype.hasOwnProperty.call(sources, s);
const physical = ({ collection, id }: Key) => (owned(collection) ? { collection: 'links', id: collection + ':' + id } : { collection, id });

export function domainKey(key: Key): Key {
  if (key.collection !== 'links') return key;
  const i = key.id.indexOf(':');
  const name = key.id.slice(0, i);
  return i > 0 && owned(name) ? { collection: name, id: key.id.slice(i + 1) } : key;
}

// Domain projections preserve existing commands, history keys and saved view identifiers.
export function domainRow(row: Row): Row {
  const key = domainKey(row);
  if (!owned(key.collection) || row.collection !== 'links') return row;
  const [, left, right, type] = sources[key.collection];
  const data = row.data as { type: string; from: Key; to: Key; properties: Record<string, unknown> };
  if (data.type !== type) throw Error('Unexpected relationship type');
  return { ...row, ...key, data: { ...data.properties, id: key.id, [left]: data.from.id, [right]: data.to.id } };
}

export function storageChanges(changes: Changes, db: AnyDb): Changes {
  const parties = new Map<string, string>();
  for (const name of ['people', 'accounts'])
    for (const r of (db[name] ?? []) as { id: string }[]) parties.set(r.id, parties.has(r.id) ? '' : name);
  return {
    deletes: changes.deletes.map(physical),
    upserts: changes.upserts.map((row) => {
      if (!owned(row.collection)) return row;
      const [collection, left, right, type] = sources[row.collection];
      const { id: oldId, [left]: from, [right]: to, ...properties } = row.data as Record<string, unknown>;
      const target = right === 'accountId' ? 'accounts' : parties.get(String(to));
      if (!target || oldId !== row.id || !from || !to) throw Error('Missing or ambiguous relationship endpoint');
      const key = physical(row);
      return { ...row, ...key, data: { id: key.id, type, from: { collection, id: from }, to: { collection: target, id: to }, properties } };
    }),
  };
}
