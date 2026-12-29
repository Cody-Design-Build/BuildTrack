// Undo in history (both history screens, through ChangeList): the button on a change, and on the
// Changes page the one on an agent run, each shown to the person who made it and to owners and
// admins, and the dialog that says what goes back and what changed since. Planning is core's
// (src/core/history/undo.ts); applying goes through update(), so the store's own undo and redo
// treat it like any edit.
import { useEffect, useMemo, useState } from 'react';
import { Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useHistorySource, useStore } from '../store';
import { cloud } from '../cloud';
import { meOf } from '../model';
import { useIsAdmin } from '../lib/useIsAdmin';
import type { Db } from '../data';
import { describedAs } from '../core/history/described';
import { groupChanges, groupRuns, type Run } from '../core/history/changes';
import type { ResolvedEntry } from '../core/history/source';
import { changesToUndo, changeToUndo, notUndone, planUndo, planUndoRun, readChange, readRun, runLine, runSummary, runUndoDescription, undoDescription, undoSummary, whyNotUndoBy, type ChangeToUndo, type UndoActor, type UndoPlan } from '../core/history/undo';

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
  const { db } = useStore();
  const plan = useMemo(() => planUndo(db, change, actor, { skipConflicts: true }), [db, change, actor]);
  return (
    <Confirm
      title="Undo this change?" about={change.description} plan={plan} {...undoSummary(change, plan)} note={notUndone(change)} what="change"
      redo={(d, skipConflicts) => {
        const p = planUndo(d, change, actor, { skipConflicts });
        return p.restored.length ? describedAs(p.next, undoDescription(change)) : d;
      }}
      onClose={onClose} onUndone={onUndone}
    />
  );
}

/**
 * Undo for an agent run on the Changes page. `known` is its changes as far as the list read them;
 * `complete` is false when the list may hold only part of the run (one kind of record, or the
 * run reaches past the page loaded), and then nothing is worked out ahead. The dialog always reads
 * the whole run (readRun).
 */
export function UndoRunButton({ run, known, complete, actor, onUndone }: { run: Run; known: ChangeToUndo[]; complete: boolean; actor: UndoActor; onUndone: () => void }) {
  const source = useHistorySource();
  const { db } = useStore();
  const [read, setRead] = useState<ResolvedEntry[]>();
  const preview = useMemo(() => (complete ? planUndoRun(db, known, actor, { skipConflicts: true }) : undefined), [db, known, actor, complete]);
  if (whyNotUndoBy({ who: run.who, by: run.by, records: [] }, actor)) return null;
  const hint = !preview ? '' : preview.refused
    || (preview.restored.length || preview.conflicts.length ? '' : 'Already undone: everything is as it was before this run.');
  const start = () => void readRun(source, run.id, db).then(setRead, () => {});
  return (
    <>
      <button type="button" className="btn btn-sm shrink-0" disabled={!!hint} title={hint || undefined} onClick={start}>
        <Undo2 size={14} /> Undo this run
      </button>
      {read && <UndoRunDialog entries={read} actor={actor} onClose={() => setRead(undefined)} onUndone={() => (setRead(undefined), onUndone())} />}
    </>
  );
}

function UndoRunDialog({ entries, actor, onClose, onUndone }: { entries: ResolvedEntry[]; actor: UndoActor; onClose: () => void; onUndone: () => void }) {
  const { db } = useStore();
  // what the run is and did depends only on its history, read once
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const { run, changes, net } = useMemo(() => ({ run: groupRuns(groupChanges(entries, db))[0], changes: changesToUndo(entries, db), net: changeToUndo(entries, db) }), [entries]);
  const plan = useMemo(() => planUndoRun(db, changes, actor, { skipConflicts: true }), [db, changes, actor]);
  if (!run || !net) {
    const none: UndoPlan = { next: db, restored: [], conflicts: [], refused: "This run isn't in history any more." };
    return <Confirm title="Undo this run?" about="" plan={none} restores={[]} leaves={[]} note="" what="run" redo={(d) => d} onClose={onClose} onUndone={onUndone} />;
  }
  return (
    <Confirm
      title="Undo this run?" about={runLine(run)} plan={plan} {...runSummary(net, plan)} note={run.changes.map((c) => notUndone(c)).find(Boolean) ?? ''} what="run"
      redo={(d, skipConflicts) => {
        const p = planUndoRun(d, changes, actor, { skipConflicts });
        return p.restored.length ? describedAs(p.next, runUndoDescription(run)) : d;
      }}
      onClose={onClose} onUndone={onUndone}
    />
  );
}

/**
 * The confirmation both undos share: what goes back, what changed since and is left alone, and
 * Undo (or Undo the rest) and Cancel. `redo` plans again on the data as it is at that moment, so a
 * record changed meanwhile is never overwritten; it skips conflicts only when some were listed.
 */
function Confirm({ title, about, plan, restores, leaves, note, what, redo, onClose, onUndone }: {
  title: string; about: string; plan: UndoPlan; restores: string[]; leaves: string[]; note: string; what: 'change' | 'run';
  redo: (d: Db, skipConflicts: boolean) => Db; onClose: () => void; onUndone: () => void;
}) {
  const { update } = useStore();
  const apply = () => {
    update((d) => redo(d, leaves.length > 0));
    onUndone();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{about}</DialogDescription>
        </DialogHeader>
        {plan.refused ? (
          <p role="alert" className="text-sm text-destructive">{plan.refused}</p>
        ) : (
          <div className="max-h-[60vh] space-y-3 overflow-y-auto text-sm">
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
                  {plan.restored.length ? 'Undo never overwrites later work. Undo the rest, or cancel to leave everything as it is.' : `Undo never overwrites later work, so nothing in this ${what} can be undone now.`}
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
