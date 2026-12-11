// Clean modal for creating or editing a Task.
import { useState } from 'react';
import { Lock } from 'lucide-react';
import { Actions, Field } from '../../components/Forms';
import { Modal } from '../../components/Page';
import { PartyPicker } from '../../components/Party';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { meOf } from '../../model';
import { isClosedProject } from './ProjectForm';
import { buildTask, deleteTask, putTask, visibleTasks, whyNotTask } from './tasks';
import type { Task, TasksDb } from './types';

export function PrivateTaskLock() {
  return (
    <span className="inline-flex shrink-0" title="Private — only visible to you">
      <Lock size={12} className="shrink-0 text-muted-foreground" aria-label="Private task" />
    </span>
  );
}

export interface TaskFormProps {
  onClose: () => void;
  task?: Task;
  presetName?: string;
  presetPartyId?: string;
  presetJobId?: string;
  presetProjectId?: string;
  presentation?: 'modal' | 'sheet';
  onSaved?: (id: string) => void;
}

export function TaskForm({
  onClose,
  task,
  presetName,
  presetPartyId,
  presetJobId,
  presetProjectId,
  presentation,
  onSaved,
}: TaskFormProps) {
  const { db, update } = useStoreOf<TasksDb>();
  const L = useLookups();
  const me = meOf(db);
  const initialProjectId = task?.projectId ?? presetProjectId ?? '';
  const initialProject = initialProjectId ? db.projects.find((p) => p.id === initialProjectId) : undefined;
  const [name, setName] = useState(task?.name ?? presetName ?? '');
  const [partyId, setPartyId] = useState(task?.partyId ?? presetPartyId ?? '');
  const [projectId, setProjectId] = useState(initialProjectId);
  const [jobId, setJobId] = useState(task?.jobId ?? initialProject?.jobId ?? presetJobId ?? '');
  const [due, setDue] = useState(task?.due ?? '');
  const [type, setType] = useState(task?.type ?? '');
  const [assignees, setAssignees] = useState<string[]>(task?.assignees ?? ([me?.id].filter(Boolean) as string[]));
  const [isPrivate, setIsPrivate] = useState<boolean>(Boolean(task?.privateFor));
  const effectivePrivateFor = isPrivate && me ? me.id : '';

  // with a person or account chosen, offer their jobs first
  const theirs = new Set((L.linksByParty.get(partyId) ?? []).map((l) => l.jobId));
  const jobs = [...db.jobs].sort((a, b) => Number(theirs.has(b.id)) - Number(theirs.has(a.id)) || a.name.localeCompare(b.name));
  // prioritize projects matching the chosen job, then open before Done/Archived
  const projects = [...db.projects].sort((a, b) => {
    const aMatch = jobId && a.jobId === jobId ? 1 : 0;
    const bMatch = jobId && b.jobId === jobId ? 1 : 0;
    if (aMatch !== bMatch) return bMatch - aMatch;
    const aClosed = isClosedProject(a.status) ? 1 : 0;
    const bClosed = isClosedProject(b.status) ? 1 : 0;
    if (aClosed !== bClosed) return aClosed - bClosed;
    return a.name.localeCompare(b.name);
  });
  const selectedProject = projectId ? db.projects.find((p) => p.id === projectId) : undefined;
  const why = whyNotTask(db, {
    name,
    projectId: projectId || undefined,
    jobId,
    partyId,
    privateFor: effectivePrivateFor || undefined,
  });

  const onProjectChange = (nextProjectId: string) => {
    setProjectId(nextProjectId);
    if (nextProjectId) {
      const p = db.projects.find((x) => x.id === nextProjectId);
      if (p) setJobId(p.jobId);
    }
  };

  const save = () => {
    if (why) return;
    const next = buildTask(
      {
        name,
        partyId,
        jobId,
        projectId,
        due,
        type,
        assignees: effectivePrivateFor ? [effectivePrivateFor] : assignees,
        privateFor: effectivePrivateFor,
      },
      task,
    );
    update((d) => putTask(d, next));
    onSaved?.(next.id);
    onClose();
  };

  return (
    <Modal title={task ? 'Edit Task' : 'New Task'} onClose={onClose} presentation={presentation}>
      <Field label="What needs doing?">
        <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <div className="field">
        <span className="field-label">With (person or account)</span>
        <PartyPicker value={partyId} onChange={setPartyId} placeholder="Nobody in particular" allowClear />
      </div>
      <Field label="Project">
        <select value={projectId} onChange={(e) => onProjectChange(e.target.value)}>
          <option value="">None</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {jobId && p.jobId === jobId ? ' ★' : p.jobId ? ` (${L.job.get(p.jobId)?.name ?? ''})` : ' (Company)'}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Job">
        <select value={jobId} onChange={(e) => setJobId(e.target.value)} disabled={!!selectedProject}>
          <option value="">None</option>
          {jobs.map((j) => (
            <option key={j.id} value={j.id}>
              {j.name}
              {theirs.has(j.id) ? ' ★' : ''}
            </option>
          ))}
        </select>
        {selectedProject && (
          <span className="form-note small">
            Job follows project “{selectedProject.name}”{selectedProject.jobId ? '' : ' (company project)'}.
          </span>
        )}
      </Field>
      <div className="field-row">
        <Field label="Due">
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </Field>
        <Field label="Type">
          <input value={type} onChange={(e) => setType(e.target.value)} placeholder="e.g. Site Visit" list="task-types" />
          <datalist id="task-types">
            {[...new Set(visibleTasks(db.tasks, me?.id).map((t) => t.type).filter(Boolean))].map((t) => <option key={t} value={t} />)}
          </datalist>
        </Field>
      </div>
      {me && (
        <div className="field">
          <label className="check text-sm">
            <input type="checkbox" checked={isPrivate} onChange={(e) => setIsPrivate(e.target.checked)} />
            <Lock size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span>Private — only visible to me</span>
          </label>
        </div>
      )}
      <Field label="Assigned to">
        {effectivePrivateFor && me ? (
          <p className="form-note small">Assigned to you only ({me.name})</p>
        ) : (
          <div className="chips">
            {db.team.map((m) => (
              <button
                key={m.id}
                type="button"
                className={'chip' + (assignees.includes(m.id) ? ' on' : '')}
                onClick={() => setAssignees((a) => (a.includes(m.id) ? a.filter((x) => x !== m.id) : [...a, m.id]))}
              >
                {m.name}
              </button>
            ))}
          </div>
        )}
      </Field>
      {name.trim() && why && <p className="form-warn">{why}</p>}
      <Actions
        onClose={onClose}
        onSave={save}
        canSave={!why}
        onDelete={task ? () => { update((d) => deleteTask(d, task.id)); onClose(); } : undefined}
      />
    </Modal>
  );
}
