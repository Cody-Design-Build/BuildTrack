import type { Db } from '../../data';
import { isVisibleToMe } from '../../model';
import { projectRefs, taskRefs } from '../registry';
import type { ScheduleEntry } from './types';

export interface ScheduleItem extends ScheduleEntry {
  itemKind?: 'entry' | 'project' | 'task';
  href?: string;
  privateFor?: string;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

function validYmd(s?: string): string {
  const v = s?.trim() ?? '';
  if (!YMD.test(v)) return '';
  return Number.isFinite(new Date(`${v}T00:00:00Z`).getTime()) ? v : '';
}

export function scheduledProjectItems(db: Db, jobId?: string): ScheduleItem[] {
  const jobIds = new Set(db.jobs.map((j) => j.id));
  const out: ScheduleItem[] = [];
  for (const p of projectRefs(db)) {
    const start = validYmd(p.startDate);
    const end = validYmd(p.endDate);
    if (!start && !end) continue;
    const rawJobId = p.jobId?.trim() ?? '';
    if (jobId !== undefined) {
      if (rawJobId !== jobId) continue;
    } else if (rawJobId && !jobIds.has(rawJobId)) {
      continue;
    }
    const effectiveStart = start || end;
    const effectiveEnd = end || start;
    out.push({
      id: `project:${p.id}`,
      jobId: rawJobId && jobIds.has(rawJobId) ? rawJobId : '',
      name: p.name,
      start: effectiveStart,
      end: effectiveEnd < effectiveStart ? effectiveStart : effectiveEnd,
      crewIds: p.ownerId ? [p.ownerId] : [],
      progress: p.progress ?? 0,
      itemKind: 'project',
      href: p.href ?? `/projects/${encodeURIComponent(p.id)}`,
    });
  }
  return out;
}

export function scheduledTaskItems(db: Db, meId?: string, jobId?: string): ScheduleItem[] {
  const jobIds = new Set(db.jobs.map((j) => j.id));
  const out: ScheduleItem[] = [];
  for (const t of taskRefs(db)) {
    if (!isVisibleToMe(t, meId)) continue;
    const due = validYmd(t.due);
    if (!due) continue;
    const rawJobId = t.jobId?.trim() ?? '';
    if (jobId !== undefined) {
      if (rawJobId !== jobId) continue;
    } else if (rawJobId && !jobIds.has(rawJobId)) {
      continue;
    }
    out.push({
      id: `task:${t.id}`,
      jobId: rawJobId && jobIds.has(rawJobId) ? rawJobId : '',
      name: t.name,
      start: due,
      end: due,
      crewIds: t.assignees,
      progress: t.done ? 100 : 0,
      itemKind: 'task',
      href: t.href,
      ...(t.privateFor ? { privateFor: t.privateFor } : {}),
    });
  }
  return out;
}
