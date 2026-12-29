// Multiplayer-safe, record-level undo/redo patches for BuildTrack's Db object.
// Captures only the records (by id + reference) and top-level fields changed in an update()
// so undoing a local edit never overwrites concurrent remote edits from teammates.

export interface RecordChange {
  id: string;
  before: unknown;
  after: unknown;
  beforeIndex?: number;
}

export interface CollectionPatch {
  collection: string;
  changes: RecordChange[];
  order?: { before: string[]; after: string[] };
}

export interface FieldPatch {
  key: string;
  before: unknown;
  after: unknown;
}

export interface DbPatch {
  label?: string;
  collections: CollectionPatch[];
  fields: FieldPatch[];
}

type RecordLike = { id: string } & Record<string, unknown>;

function isRecordArray(value: unknown): value is RecordLike[] {
  if (!Array.isArray(value)) return false;
  // Empty arrays can still be record arrays when paired with a non-empty record array.
  return value.every((item) => Boolean(item) && typeof item === 'object' && typeof (item as RecordLike).id === 'string');
}

function diffCollection(prevArr: readonly RecordLike[], nextArr: readonly RecordLike[]): RecordChange[] {
  if (prevArr === nextArr) return [];
  const prevById = new Map<string, { item: RecordLike; index: number }>();
  for (let i = 0; i < prevArr.length; i++) {
    prevById.set(prevArr[i].id, { item: prevArr[i], index: i });
  }
  const nextById = new Map<string, RecordLike>();
  for (const item of nextArr) {
    nextById.set(item.id, item);
  }

  const changes: RecordChange[] = [];
  for (const [id, { item: before, index }] of prevById.entries()) {
    const after = nextById.get(id);
    if (after === undefined) {
      changes.push({ id, before, after: undefined, beforeIndex: index });
    } else if (before !== after) {
      changes.push({ id, before, after, beforeIndex: index });
    }
  }
  for (const item of nextArr) {
    if (!prevById.has(item.id)) {
      changes.push({ id: item.id, before: undefined, after: item });
    }
  }
  return changes;
}

/**
 * Computes a minimal record-level patch from `prev` to `next`.
 * Returns `null` when nothing actually changed so no-op updates never pollute the undo stack.
 */
export function diffDbPatch<T extends object>(prev: T, next: T, label?: string): DbPatch | null {
  if (prev === next) return null;
  const prevRec = prev as Record<string, unknown>;
  const nextRec = next as Record<string, unknown>;
  const keys = new Set([...Object.keys(prevRec), ...Object.keys(nextRec)]);
  const collections: CollectionPatch[] = [];
  const fields: FieldPatch[] = [];

  for (const key of keys) {
    const a = prevRec[key];
    const b = nextRec[key];
    if (a === b) continue;

    if (Array.isArray(a) && Array.isArray(b) && (a.length > 0 || b.length > 0) && isRecordArray(a) && isRecordArray(b)) {
      const changes = diffCollection(a, b);
      // A packet move changes only the order of existing records.
      if (key === 'packageParts' && !changes.length && a.length === b.length) {
        const moved = a.map((item, i) => item.id !== b[i].id ? i : -1).filter(i => i >= 0);
        if (moved.length) collections.push({ collection: key, changes, order: {
          before: moved.map(i => a[i].id), after: moved.map(i => b[i].id),
        } });
      } else if (changes.length > 0) {
        collections.push({ collection: key, changes });
      }
    } else {
      fields.push({ key, before: a, after: b });
    }
  }

  if (collections.length === 0 && fields.length === 0) return null;
  return { label, collections, fields };
}

/**
 * Applies a previously captured `DbPatch` onto `current` in `'undo'` or `'redo'` direction.
 * Preserves untouched collections and untouched records by reference (sync-friendly & multiplayer-safe).
 */
export function applyDbPatch<T extends object>(current: T, patch: DbPatch, direction: 'undo' | 'redo'): T {
  const next: Record<string, unknown> = { ...(current as Record<string, unknown>) };

  for (const { collection, changes, order } of patch.collections) {
    const existing = Array.isArray(next[collection]) ? [...(next[collection] as RecordLike[])] : [];
    const byId = new Map<string, number>();
    for (let i = 0; i < existing.length; i++) {
      if (existing[i] && typeof existing[i].id === 'string') {
        byId.set(existing[i].id, i);
      }
    }

    if (order) {
      // Reuse current records and leave concurrent additions in their slots.
      const ids = (direction === 'undo' ? order.before : order.after).filter(id => byId.has(id));
      const moved = new Set(ids);
      let index = 0;
      next[collection] = existing.map(item => moved.has(item.id) ? existing[byId.get(ids[index++])!] : item);
      continue;
    }

    const toDelete = new Set<string>();
    const toInsert: { item: RecordLike; index?: number }[] = [];

    for (const change of changes) {
      const target = direction === 'undo' ? change.before : change.after;
      if (target === undefined) {
        toDelete.add(change.id);
      } else {
        const idx = byId.get(change.id);
        if (idx !== undefined) {
          existing[idx] = target as RecordLike;
        } else {
          toInsert.push({ item: target as RecordLike, index: direction === 'undo' ? change.beforeIndex : undefined });
        }
      }
    }

    const filtered = toDelete.size > 0 ? existing.filter((item) => !toDelete.has(item.id)) : existing;

    if (toInsert.length > 0) {
      // Sort indexed re-insertions ascending so earlier indices land in their original slots
      toInsert.sort((a, b) => (a.index ?? Number.POSITIVE_INFINITY) - (b.index ?? Number.POSITIVE_INFINITY));
      for (const { item, index } of toInsert) {
        if (typeof index === 'number' && index >= 0 && index <= filtered.length) {
          filtered.splice(index, 0, item);
        } else {
          filtered.push(item);
        }
      }
    }

    next[collection] = filtered;
  }

  for (const { key, before, after } of patch.fields) {
    next[key] = direction === 'undo' ? before : after;
  }

  return next as T;
}
