import type { Db } from '../../data';
import type { Notable } from '../../core/notes/types';
import { putNote, whyNotNote } from '../../core/notes/notes';
import { budgetLabel } from '../../core/money-in/budgets';
import { meOf, todayYmd } from '../../model';

export interface DraftContext {
  internalReason?: string;
  reportedBy?: string;
  previousBudgetId?: string;
  skipReason?: boolean;
}


// Save the explanation in the shared Log, never in the printable budget.notes.
// Call before the single store update or MCP save, so both changes undo together.
export function recordDraftContext(db: Db, notable: Notable[], id: string, input: DraftContext, byAgent: boolean, editing = false) {
  const draft = db.budgets.find(b => b.id === id);
  if (!draft) throw new Error('Draft unavailable.');
  const reason = input.internalReason?.trim();
  const reporter = input.reportedBy?.trim();
  const previousId = input.previousBudgetId ?? (editing ? undefined : draft.clonedFromId);
  if (input.skipReason && (reason || reporter || input.previousBudgetId)) throw new Error('Choose either a reason or skipReason.');
  if (!reason) return db;
  const previous = previousId && db.budgets.find(b => b.id === previousId && b.jobId === draft.jobId && b.id !== id);
  if (previousId && !previous) throw new Error('Choose an earlier document on this job.');
  const records = previous ? [draft, previous] : [draft];
  const note = {
    about: records.map(b => ({ collection: 'budgets', id: b.id })),
    author: meOf(db)?.id ?? '',
    byAgent,
    kind: 'note' as const,
    date: todayYmd(),
    body: [
      `${editing ? 'Updated' : 'Created'} ${budgetLabel(draft)}${previous ? ` (related to ${budgetLabel(previous)})` : ''}. ${reason}`,
      ...(reporter ? [`Source: ${reporter}`] : []),
    ].join('\n\n'),
  };
  const problem = whyNotNote(db, notable, note);
  if (problem) throw new Error(problem);
  return putNote(db, notable, note);
}
