// Undo on a change in history (both history screens, through ChangeList): the button, shown to the
// person who made the change and to owners and admins, and the dialog that says what goes back and
// what changed since. Planning is core's (src/core/history/undo.ts); applying goes through
// update(), so the store's own undo and redo treat it like any edit.
import { useEffect, useMemo, useState } from 'react';
import { Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useHistorySource, useStore } from '../store';
import { cloud } from '../cloud';
import { meOf } from '../model';
import { useIsAdmin } from '../lib/useIsAdmin';
import { describedAs } from '../core/history/describe';
import { changeToUndo, notUndone, planUndo, readChange, undoDescription, undoSummary, whyNotUndoBy, type ChangeToUndo, type UndoActor } from '../core/history/undo';

/** The person using the app as undo sees them. In browser-only mode, the sample person as an admin. */
export function useUndoActor(): UndoActor {
  const { db } = useStore();
  const admin = useIsAdmin();
  const [accountId, setAccountId] = useState<string | null>(null);
  useEffect(() => {
    if (cloud) void cloud.auth.getUser().then(({ data }) => setAccountId(data.user?.id ?? null));
  }, []);
  const memberId = meOf(db)?.id;
  return useMemo(() => ({ memberId, accountId, admin }), [memberId, accountId, admin]);
}

/**
 * Undo for one change. `known` is the change as far as the list read it. When the list holds only
 * some of each change's rows (`complete` false: one record's history, one kind of record), the
 * button reads the rest to know whether to offer it; the dialog always reads the whole change (a
 * page of the list can end partway through one). Disabled, with the reason as its hint, when a
 * rule refuses or nothing is left to undo.
 */
export function UndoButton({ known, complete, actor, onUndone }: { known: ChangeToUndo; complete: boolean; actor: UndoActor; onUndone: () => void }) {
  const source = useHistorySource();
  const { db } = useStore();
  const [read, setRead] = useState<ChangeToUndo>();
  const [open, setOpen] = useState(false);
  const allowed = !whyNotUndoBy(known, actor);
  useEffect(() => {
    if (complete || !allowed) return;
    let current = true;
    readChange(source, known.id).then((rows) => current && setRead(changeToUndo(rows, db)), () => {});
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, known.id, complete, allowed]);
  const full = read ?? (complete ? known : undefined);
  const preview = useMemo(() => (full ? planUndo(db, full, actor, { skipConflicts: true }) : undefined), [db, full, actor]);
  const start = () => void readChange(source, known.id).then((rows) => (setRead(changeToUndo(rows, db)), setOpen(true)), () => {});
  if (!allowed) return null;
  // records changed since don't disable it: the dialog lists them
  const hint = !preview ? '' : preview.refused
    || (preview.restored.length || preview.conflicts.length ? '' : 'Already undone: everything is as it was before this change.');
  return (
    <>
      <button type="button" className="btn btn-sm m-2 shrink-0" disabled={!preview || !!hint} title={hint || undefined} aria-label={`Undo: ${known.description}`} onClick={start}>
        <Undo2 size={14} /> Undo
      </button>
      {open && read && <UndoDialog change={read} actor={actor} onClose={() => setOpen(false)} onUndone={() => (setOpen(false), onUndone())} />}
    </>
  );
}

function UndoDialog({ change, actor, onClose, onUndone }: { change: ChangeToUndo; actor: UndoActor; onClose: () => void; onUndone: () => void }) {
  const { db, update } = useStore();
  const plan = useMemo(() => planUndo(db, change, actor, { skipConflicts: true }), [db, change, actor]);
  const { restores, leaves } = undoSummary(change, plan);
  const note = notUndone(change);
  const apply = () => {
    // planned again on the data as it is at that moment: a record changed meanwhile is never overwritten
    update((d) => {
      const p = planUndo(d, change, actor, { skipConflicts: leaves.length > 0 });
      return p.restored.length ? describedAs(p.next, undoDescription(change)) : d;
    });
    onUndone();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Undo this change?</DialogTitle>
          <DialogDescription>{change.description}</DialogDescription>
        </DialogHeader>
        {plan.refused ? (
          <p role="alert" className="text-sm text-destructive">{plan.refused}</p>
        ) : (
          <div className="space-y-3 text-sm">
            {restores.length > 0 && (
              <section aria-label="What goes back">
                <h3 className="font-medium">What goes back</h3>
                <ul className="list-disc pl-5">{restores.map((r) => <li key={r}>{r}</li>)}</ul>
              </section>
            )}
            {leaves.length > 0 && (
              <section aria-label="Changed since">
                <h3 className="font-medium">Changed since, left as they are</h3>
                <ul className="list-disc pl-5">{leaves.map((r) => <li key={r}>{r}</li>)}</ul>
                <p className="mt-1 text-xs text-muted-foreground">
                  {plan.restored.length ? 'Undo never overwrites later work. Undo the rest, or cancel to leave everything as it is.' : 'Undo never overwrites later work, so nothing in this change can be undone now.'}
                </p>
              </section>
            )}
            {!plan.restored.length && !leaves.length && <p>Nothing is left to undo.</p>}
            {note && <p className="text-xs text-muted-foreground">{note}</p>}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          {!plan.refused && plan.restored.length > 0 && <Button type="button" onClick={apply}>{leaves.length ? 'Undo the rest' : 'Undo'}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
