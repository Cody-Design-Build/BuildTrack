import { useRef, useState, type ReactNode } from 'react';
import { Check, Pencil, X } from 'lucide-react';
import { meOf } from '../../model';
import { useStoreOf } from '../../store';
import { editTaskCell, type TaskField } from './tasks';
import type { TasksDb } from './types';

const labels = { name: 'title', due: 'due date', jobId: 'job' };

export function TaskCell({
  collection,
  id,
  field,
  children,
}: {
  collection: string;
  id: string;
  field: string;
  children: ReactNode;
}) {
  if (collection !== 'tasks' || (field !== 'name' && field !== 'due' && field !== 'jobId')) return children;
  return (
    <Editable id={id} field={field}>
      {children}
    </Editable>
  );
}

function Editable({ id, field, children }: { id: string; field: TaskField; children: ReactNode }) {
  const { db, update } = useStoreOf<TasksDb>();
  const [draft, set] = useState<{ original: string; value: string; error: string }>();
  const input = useRef<HTMLInputElement>(null);
  const task = db.tasks.find((t) => t.id === id);
  if (!task || (field === 'jobId' && task.projectId)) return children;
  const label = labels[field];
  function save() {
    if (!draft) return false;
    if (input.current?.validity.badInput) {
      set({ ...draft, error: 'Enter a valid date.' });
      return false;
    }
    const apply = (d: TasksDb) => editTaskCell(d, id, field, draft.original, draft.value, meOf(d)?.id);
    const result = apply(db);
    if (result.error) {
      set({ ...draft, error: result.error });
      return false;
    }
    if (result.db !== db) update((d) => apply(d).db, { label: 'Updated task ' + label, toast: true });
    set(undefined);
    return true;
  }
  const props = {
    autoFocus: true,
    'aria-label': 'Task ' + label,
    className: 'w-full min-w-0 rounded border bg-background p-1',
    value: draft?.value ?? '',
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      if (draft) set({ ...draft, value: e.target.value, error: '' });
    },
  };
  return (
    <div
      data-task-cell=""
      className="min-w-0 flex-1"
      onKeyDown={(e) => {
        if (!draft) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          set(undefined);
        } else if (e.target instanceof HTMLButtonElement) return;
        else if (e.key === 'Enter') {
          e.preventDefault();
          save();
        } else if (e.key === 'Tab') {
          const cells = Array.from(e.currentTarget.closest('table')!.querySelectorAll('[data-task-cell]'));
          const next = cells[cells.indexOf(e.currentTarget) + (e.shiftKey ? -1 : 1)]?.querySelector<HTMLElement>('[data-edit],input,select');
          if (!save()) {
            e.preventDefault();
            return;
          }
          if (next) e.preventDefault();
          next?.focus();
        }
      }}
    >
      {!draft ? (
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1 truncate">{children}</div>
          <button
            className="rounded p-2 text-muted-foreground hover:bg-muted"
            data-edit=""
            aria-label={'Edit ' + label + ' for ' + task.name}
            onClick={() => set({ original: task[field], value: task[field], error: '' })}
          >
            <Pencil size={14} />
          </button>
        </div>
      ) : (
        <div className="py-1">
          {field === 'jobId' ? (
            <select {...props}>
              <option value="">No job</option>
              {db.jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.name}
                </option>
              ))}
            </select>
          ) : (
            <input ref={input} {...props} type={field === 'due' ? 'date' : 'text'} />
          )}
          {draft.error && (
            <div role="alert" className="whitespace-normal text-xs text-destructive">
              {draft.error}
            </div>
          )}
          <div className="flex justify-end">
            <button aria-label="Cancel edit" className="rounded p-2 hover:bg-muted" onClick={() => set(undefined)}>
              <X size={16} />
            </button>
            <button aria-label="Save edit" className="rounded p-2 hover:bg-muted" onClick={save}>
              <Check size={16} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
