// Clean modal for creating or editing a Task.
import { useState } from 'react';
import { Lock } from 'lucide-react';
import { Actions, Field } from '../../components/Forms';
import { JobPicker } from '../../components/JobPicker';
import { Avatar } from '../../components/Layout';
import { Modal } from '../../components/Page';
import { PartyPicker } from '../../components/Party';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { meOf } from '../../model';
import { ProjectPicker } from './ProjectPicker';
import { buildTask, canChangeTaskPrivacy, deleteTask, putTask, visibleTasks, whyNotTask } from './tasks';
import type { Task, TasksDb } from './types';

export function TaskLabel({ task }: { task: Task }) {
  return (
    <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">
      <span>{task.name}</span>
      {task.description && (
        <span className="mt-1 line-clamp-2 text-xs font-normal text-muted-foreground">
          {task.description}
        </span>
      )}
    </span>
  );
}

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
  presentation = 'sheet',
  onSaved,
}: TaskFormProps) {
  const { db, update } = useStoreOf<TasksDb>();
  const L = useLookups();
  const me = meOf(db);
  const initialProjectId = task?.projectId ?? presetProjectId ?? '';
  const initialProject = initialProjectId ? db.projects.find((p) => p.id === initialProjectId) : undefined;
  const [description, setDescription] = useState(task?.description ?? '');
  const [name, setName] = useState(task?.name ?? presetName ?? '');
  const [partyId, setPartyId] = useState(task?.partyId ?? presetPartyId ?? '');
  const [projectId, setProjectId] = useState(initialProjectId);
  const [jobId, setJobId] = useState(task?.jobId ?? initialProject?.jobId ?? presetJobId ?? '');
  const [due, setDue] = useState(task?.due ?? '');
  const [type, setType] = useState(task?.type ?? '');
  const [assignees, setAssignees] = useState<string[]>(task?.assignees ?? ([me?.id].filter(Boolean) as string[]));
  const [isPrivate, setIsPrivate] = useState<boolean>(Boolean(task?.privateFor));
  const canTogglePrivate = canChangeTaskPrivacy(task, me?.id);
  const effectivePrivateFor = canTogglePrivate ? (isPrivate && me ? me.id : '') : (task?.privateFor ?? '');
  const creator = task?.createdBy ? L.team.get(task.createdBy) : undefined;
  const effectiveCreatedBy = task ? task.createdBy : me?.id;

  const selectedProject = projectId ? db.projects.find((p) => p.id === projectId) : undefined;
  const why = whyNotTask(db, {
    name,
    projectId: projectId || undefined,
    jobId,
    partyId,
    createdBy: effectiveCreatedBy,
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
        description,
        partyId,
        jobId,
        projectId,
        due,
        type,
        assignees: effectivePrivateFor ? [effectivePrivateFor] : assignees,
        ...(!task && me ? { createdBy: me.id } : {}),
        ...(canTogglePrivate ? { privateFor: effectivePrivateFor } : {}),
      },
      task,
    );
    update((d) => putTask(d, next));
    onSaved?.(next.id);
    onClose();
  };

  return (
    <Modal title={task ? 'Edit Task' : 'New Task'} onClose={onClose} presentation={presentation}>
      {creator && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Avatar text={creator.initials} color={creator.color} size={18} title={creator.name} />
          <span>Created by {creator.name}</span>
        </div>
      )}
      <Field label="What needs doing?">
        <textarea
          rows={2}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !why) {
              e.preventDefault();
              save();
            }
          }}
          autoFocus
        />
      </Field>
      <Field label="Description">
        <textarea
          rows={description.length > 300 ? 9 : 3}
          placeholder="Optional details, steps, or links"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <div className="field">
        <span className="field-label">With (person or account)</span>
        <PartyPicker value={partyId} onChange={setPartyId} placeholder="Nobody in particular" allowClear />
      </div>
      <div className="field">
        <label htmlFor="task-project" className="field-label">Project</label>
        <ProjectPicker
          id="task-project"
          value={projectId}
          onChange={onProjectChange}
          jobId={jobId || undefined}
          placeholder="No project (optional)"
          allowClear
        />
      </div>
      <div className="field">
        <label htmlFor="task-job" className="field-label">Job</label>
        <JobPicker
          id="task-job"
          value={jobId}
          onChange={setJobId}
          prioritizePartyId={partyId || undefined}
          disabled={Boolean(selectedProject)}
          placeholder="No job (optional)"
          allowClear
        />
        {selectedProject && (
          <span className="form-note small">Job follows the selected project.</span>
        )}
      </div>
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
      {canTogglePrivate && (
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
