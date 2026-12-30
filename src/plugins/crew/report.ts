import { checkShifts, isReport, matchingAssignments } from './boardRules';
import type { Command, CrewState, Shift } from './types';

export const pacificDay = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());

export async function submitReport(
  before: CrewState,
  rows: Shift[],
  source: string,
  write: (command: Command, revision: number) => Promise<CrewState>,
  replaceId?: string,
) {
  if (!rows.length || rows.length > 500 || rows.some((r) => r.day > pacificDay()))
    throw Error('Choose 1–500 rows for today or a past date.');
  const check = checkShifts(
    rows,
    before.entries.filter((e) => e.id !== replaceId && isReport(e)),
    false,
  );
  if (check.error) throw Error(check.error);
  if (check.duplicate && !replaceId) throw Error('Possible duplicate hours. Check Board before adding more.');
  const matches = matchingAssignments(rows, before.entries);
  const saved = await write(
    {
      type: 'save',
      planned: false,
      source,
      replaceId,
      rows: replaceId ? rows : rows.map((row, i) => ({ ...row, assignmentId: row.assignmentId ?? matches[i] })),
    },
    before.revision,
  );
  const known = new Set(before.entries.map((e) => e.id));
  const ids = saved.entries.filter((e) => !known.has(e.id) && e.status === 'draft').map((e) => e.id);
  // A stale or replayed save must never submit unrelated drafts.
  if (ids.length !== rows.length || saved.revision !== before.revision + 1)
    throw Error('Check saved drafts in Board before retrying.');
  try {
    const result = await write({ type: 'transition', status: 'submitted', ids }, saved.revision);
    const submitted = new Set(result.entries.filter((e) => e.status === 'submitted').map((e) => e.id));
    if (ids.some((id) => !submitted.has(id))) throw Error();
    return result;
  } catch {
    throw Error('Hours saved. Submission could not be verified. Check Board → Review before retrying.');
  }
}
