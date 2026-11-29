// The Files page's rules: finding files and grouping them by the kind of record that holds them.
import type { Db } from '../../data';
import type { FileUse } from '../sdk';
import { partyName } from '../../model';

export interface FileGroup {
  kind: string;
  uses: FileUse[];
}

/**
 * The uses whose file name, record, kind, job or party contains the search (any case), grouped by
 * kind in alphabetical order, newest file first in each.
 */
export function fileGroups(db: Pick<Db, 'jobs' | 'people' | 'accounts'>, uses: FileUse[], search = ''): FileGroup[] {
  const q = search.trim().toLowerCase();
  const jobName = new Map(db.jobs.map((j) => [j.id, j.name]));
  const found = (u: FileUse) => !q || [u.file.name, u.label, u.kind, u.jobId && jobName.get(u.jobId), u.partyId && partyName(db, u.partyId)].join(' ').toLowerCase().includes(q);
  const groups = new Map<string, FileUse[]>();
  for (const u of uses.filter(found)) {
    const list = groups.get(u.kind) ?? [];
    list.push(u);
    groups.set(u.kind, list);
  }
  return [...groups]
    .map(([kind, list]) => ({ kind, uses: list.sort((a, b) => b.file.uploaded.localeCompare(a.file.uploaded)) }))
    .sort((a, b) => a.kind.localeCompare(b.kind));
}

/** Every record one stored file is used on. */
export const usesOf = (uses: FileUse[], fileId: string) => uses.filter((u) => u.file.fileId === fileId);
