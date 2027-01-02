import { useEffect, useState } from 'react';
import { cloud, currentCompany, hasPartialRecords, signedInAccount } from '../../cloud';
import { Button } from '../../components/ui/button';
import { Checkbox } from '../../components/ui/checkbox';
import { Input } from '../../components/ui/input';
import { isVisibleToMe, meOf } from '../../model';
import { useStoreOf } from '../../store';
import type { TaskActionProps } from '../sdk';
import { TaskForm } from './TaskForm';
import { editTaskCell, putTask, setTaskDone, whyNotTask } from './tasks';
import type { Task, TasksDb } from './types';

// Coalesce concurrent checks for rows on the same job. The server checks the
// actual record and destination again on save, including after a role change.
const pending = new Map<string, Promise<boolean>>();
function check(key: string, company: string, job: string, create: boolean) {
  const running = pending.get(key);
  if (running) return running;
  const request = (async () => {
    if (!cloud) return false;
    const result = await cloud.rpc('task_update_allowed', { company, job });
    if (!result.error && result.data === true) return true;
    if (!create) return false;
    const grant = await cloud.rpc('business_access', { company, resource: 'tasks', action: 'create' });
    return !grant.error && grant.data?.allowed === true;
  })()
    .catch(() => false)
    .finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

function useTaskWrite(job: string, create = false, enabled = true) {
  const company = currentCompany();
  const restricted = hasPartialRecords();
  const key = JSON.stringify([company, signedInAccount()?.email, job, create]);
  const [allowed, setAllowed] = useState<string>();
  useEffect(() => {
    if (!enabled || !restricted || !company) return;
    let active = true;
    function refresh() {
      void check(key, company!, job, create).then((ok) => {
        if (active) setAllowed(ok ? key : undefined);
      });
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, [company, restricted, key, job, create, enabled]);
  return !restricted || allowed === key;
}

export function TaskCreate({ jobId }: { jobId?: string }) {
  const { db } = useStoreOf<TasksDb>();
  const allowed = useTaskWrite(jobId ?? '', true);
  const [open, setOpen] = useState(false);
  if (!allowed || (jobId && !db.jobs.some((j) => j.id === jobId))) return null;
  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
        New task
      </Button>
      {open && <TaskForm presetJobId={jobId} onClose={() => setOpen(false)} />}
    </>
  );
}

export function TaskActions({ id, actions, onAgent }: TaskActionProps) {
  const { db, update } = useStoreOf<TasksDb>();
  const task = db.tasks.find((t) => t.id === id);
  const write = useTaskWrite(
    task?.jobId ?? '',
    false,
    actions.some((a) => a === 'edit' || a === 'assign' || a === 'complete'),
  );
  const [draft, setDraft] = useState<{ mode: 'edit' | 'assign'; original: Task; value: Task }>();
  const [error, setError] = useState('');
  if (!task || !isVisibleToMe(task, meOf(db)?.id)) return null;
  const canAssign = !task.privateFor && db.team.length > 0;
  function apply(d: TasksDb) {
    const current = d.tasks.find((t) => t.id === id);
    if (
      !current ||
      !isVisibleToMe(current, meOf(d)?.id) ||
      JSON.stringify(current) !== JSON.stringify(draft?.original ?? task)
    )
      return { db: d, error: 'Task changed. Review it before trying again.' };
    if (!draft) return { db: setTaskDone(d, id, !current.done), error: whyNotTask(d, current) };
    if (draft.mode === 'assign') {
      const assignees = draft.value.assignees;
      if (current.privateFor || assignees.some((a) => !d.team.some((m) => m.id === a)))
        return { db: d, error: 'Check the current team before assigning.' };
      return { db: putTask(d, { ...current, assignees }), error: whyNotTask(d, current) };
    }
    const title = editTaskCell(d, id, 'name', current.name, draft.value.name, meOf(d)?.id);
    if (title.error) return title;
    const due = editTaskCell(title.db, id, 'due', current.due, draft.value.due, meOf(d)?.id);
    return due.error ? { db: d, error: due.error } : due;
  }
  function save() {
    const result = apply(db);
    if (result.error) return setError(result.error);
    update((d) => apply(d).db, { label: 'Updated task', toast: true });
    setDraft(undefined);
    setError('');
  }
  const button = { size: 'xs', type: 'button', variant: 'outline' } as const;
  return (
    <div className="flex flex-wrap gap-1">
      {write && draft && actions.includes(draft.mode) ? (
        <div className="grid min-w-44 gap-2 whitespace-normal">
          {draft.mode === 'edit' ? (
            <>
              <Input
                aria-label="Task title"
                value={draft.value.name}
                onChange={(e) => setDraft({ ...draft, value: { ...draft.value, name: e.target.value } })}
              />
              <Input
                aria-label="Due date"
                type="date"
                value={draft.value.due}
                onChange={(e) => setDraft({ ...draft, value: { ...draft.value, due: e.target.value } })}
              />
            </>
          ) : (
            db.team.map(({ id, name }) => (
              <label key={id} className="flex items-center gap-2">
                <Checkbox
                  checked={draft.value.assignees.includes(id)}
                  onCheckedChange={(checked) => {
                    const ids = draft.value.assignees;
                    setDraft({
                      ...draft,
                      value: {
                        ...draft.value,
                        assignees: checked ? [...ids, id] : ids.filter((a) => a !== id),
                      },
                    });
                  }}
                />
                {name}
              </label>
            ))
          )}
          <div className="flex gap-1">
            <Button
              {...button}
              onClick={() => {
                setDraft(undefined);
                setError('');
              }}
            >
              Cancel
            </Button>
            <Button {...button} variant="default" onClick={save}>
              Save
            </Button>
          </div>
        </div>
      ) : (
        <>
          {write && actions.includes('complete') && (
            <Button {...button} onClick={save}>
              {task.done ? 'Reopen' : 'Complete'}
            </Button>
          )}
          {write && actions.includes('edit') && (
            <Button {...button} onClick={() => setDraft({ mode: 'edit', original: task, value: task })}>
              Edit
            </Button>
          )}
          {write && canAssign && actions.includes('assign') && (
            <Button {...button} onClick={() => setDraft({ mode: 'assign', original: task, value: task })}>
              Assign
            </Button>
          )}
          {onAgent && actions.includes('agent') && (
            <Button {...button} onClick={onAgent}>
              Ask Agent
            </Button>
          )}
        </>
      )}
      {error && (
        <span role="alert" className="text-xs whitespace-normal text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}
