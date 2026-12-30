import { checkShifts, isReport, matchingAssignments } from './boardRules';
import type { Command, CrewAction, CrewState, Shift } from './types';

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

// Both the board and chat return submitted time to draft through the same scoped, revision-checked RPC.
export async function correctReport(
  before: CrewState,
  command: Extract<CrewAction, { type: 'correct' }>,
  write: (command: Command, revision: number) => Promise<CrewState>,
) {
  const { id, reason, replacement } = command;
  const old = before.entries.find((e) => e.id === id);
  if (
    !old ||
    old.status !== 'submitted' ||
    old.locked ||
    before.batches.some((b) => !b.void && b.allocations.some((a) => a.entryId === id))
  )
    throw Error('Choose an unlocked submitted entry.');
  if (!reason.trim()) throw Error('Give a reason for the correction.');
  if (replacement) {
    const row = replacement.row;
    if (
      row.site.trim().length > 300 ||
      (row.start ?? 0) < 0 ||
      (row.start ?? 0) + row.minutes + (row.breakMinutes ?? 0) > 1440
    )
      throw Error('Check the site and split overnight hours at midnight.');
    const check = checkShifts(
      [row],
      before.entries.filter((e) => e.id !== id && isReport(e)),
      false,
    );
    if (check.error) throw Error(check.error);
    if (row.day > pacificDay() || (old.assignmentId && (row.day !== old.day || row.personId !== old.personId)))
      throw Error('Check the date and linked assignment.');
  }
  const draft = await write({ type: 'transition', ids: [id], status: 'draft', reason }, before.revision);
  try {
    return replacement
      ? await submitReport(draft, [replacement.row], replacement.source, write, id)
      : await write({ type: 'transition', ids: [id], status: 'cancelled', reason }, draft.revision);
  } catch (error) {
    throw Error(
      'Hours were reopened. Check Board for a draft before retrying. ' + (error instanceof Error ? error.message : ''),
    );
  }
}
