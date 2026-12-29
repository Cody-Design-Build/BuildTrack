// The kinds of record that take notes while their plugins are on, and how a linked record is named
// and opened (each kind's `label` and `href`, from the plugin that owns it).
import { useMemo } from 'react';
import type { Db } from './data';
import { notableOf } from './seed';
import { usePlugins } from './plugins/registry';
import { labelOf } from './core/history/describe';
import { recordOf } from './core/notes/notes';
import type { Notable, RecordRef } from './core/notes/types';

/** The kinds of record that take notes, from core and the plugins that are on: pass it to putNote and editNote. */
export function useNotable(): Notable[] {
  const plugins = usePlugins();
  return useMemo(() => notableOf(plugins), [plugins]);
}

/** A linked record as the Log shows it, or undefined when it's gone or its plugin is off. */
export function linkOf(db: Db, notable: Notable[], ref: RecordRef): { ref: RecordRef; label: string; href?: string } | undefined {
  const kind = notable.find((n) => n.collection === ref.collection);
  const record = kind && recordOf(db, ref);
  if (!kind || !record) return undefined;
  return { ref, label: kind.label?.(record, db) || labelOf(record as Record<string, unknown>), href: kind.href?.(record) };
}

/** Up to `max` records of the kinds in `notable` whose name contains `query` (any case), skipping those `skip` says. */
export function findRecords(db: Db, notable: Notable[], query: string, skip: (ref: RecordRef) => boolean = () => false, max = 8) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return notable
    .flatMap((n) => ((db as unknown as Record<string, { id: string }[]>)[n.collection] ?? []).flatMap((r) => linkOf(db, notable, { collection: n.collection, id: r.id }) ?? []))
    .filter((l) => !skip(l.ref) && l.label.toLowerCase().includes(q))
    .slice(0, max);
}
