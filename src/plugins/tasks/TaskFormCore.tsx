// Core Task create/edit modal without MailDrawer, shared by TaskForm and ThreadQuickConnectBar
// to avoid circular imports.
import { useState, type ReactNode } from 'react';
import { Actions, Field } from '../../components/Forms';
import { Modal } from '../../components/Page';
import { PartyPicker } from '../../components/Party';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { meOf } from '../../model';
import { isClosedProject } from './ProjectForm';
import { buildTask, putTask, whyNotTask } from './tasks';
import type { Task, TasksDb } from './types';

export interface TaskFormCoreProps {
  onClose: () => void;
  task?: Task;
  presetName?: string;
  presetPartyId?: string;
  presetJobId?: string;
  presetProjectId?: string;
  extraAction?: ReactNode;
}

export function TaskFormCore({
  onClose,
  task,
  presetName,
  presetPartyId,
  presetJobId,
  presetProjectId,
  extraAction,
}: TaskFormCoreProps) {
  const { db, update } = useStoreOf<TasksDb>();
  const L = useLookups();
  const initialProjectId = task?.projectId ?? presetProjectId ?? '';
  const initialProject = initialProjectId ? db.projects.find((p) => p.id === initialProjectId) : undefined;
  const [name, setName] = useState(task?.name ?? presetName ?? '');
  const [partyId, setPartyId] = useState(task?.partyId ?? presetPartyId ?? '');
  const [waitingOnParty, setWaitingOnParty] = useState(Boolean(task?.waitingOnParty && (task?.partyId ?? presetPartyId)));
  const [projectId, setProjectId] = useState(initialProjectId);
  const [jobId, setJobId] = useState(task?.jobId ?? initialProject?.jobId ?? presetJobId ?? '');
  const [due, setDue] = useState(task?.due ?? '');
  const [type, setType] = useState(task?.type ?? '');
  const [assignees, setAssignees] = useState<string[]>(task?.assignees ?? ([meOf(db)?.id].filter(Boolean) as string[]));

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
  const effectiveWaiting = Boolean(partyId && waitingOnParty);
  const why = whyNotTask(db, { name, projectId: projectId || undefined, jobId, partyId, waitingOnParty: effectiveWaiting });

  const onProjectChange = (nextProjectId: string) => {
    setProjectId(nextProjectId);
    if (nextProjectId) {
      const p = db.projects.find((x) => x.id === nextProjectId);
      if (p) setJobId(p.jobId);
    }
  };

  const onPartyChange = (nextPartyId: string) => {
    setPartyId(nextPartyId);
    if (!nextPartyId) setWaitingOnParty(false);
  };

  const save = () => {
    if (why) return;
    update((d) =>
      putTask(
        d,
        buildTask(
          {
            name,
            partyId,
            jobId,
            projectId,
            due,
            type,
            assignees,
            waitingOnParty: effectiveWaiting,
          },
          task,
        ),
      ),
    );
    onClose();
  };

  return (
    <Modal title={task ? 'Edit Task' : 'New Task'} onClose={onClose}>
      {extraAction && <div className="flex items-center justify-end -mt-1">{extraAction}</div>}
      <Field label="What needs doing?">
        <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <div className="field">
        <span className="field-label">With (person or account)</span>
        <PartyPicker value={partyId} onChange={onPartyChange} placeholder="Nobody in particular" allowClear />
        <label className="check mt-1">
          <input
            type="checkbox"
            checked={effectiveWaiting}
            disabled={!partyId}
            onChange={(e) => setWaitingOnParty(e.target.checked)}
          />
          <span className={!partyId ? 'text-muted-foreground' : undefined}>Waiting on this contact</span>
        </label>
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
          {jobs.map((j) => <option key={j.id} value={j.id}>{j.name}{theirs.has(j.id) ? ' ★' : ''}</option>)}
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
            {[...new Set(db.tasks.map((t) => t.type).filter(Boolean))].map((t) => <option key={t} value={t} />)}
          </datalist>
        </Field>
      </div>
      <Field label="Assigned to">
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
      </Field>
      {name.trim() && why && <p className="form-warn">{why}</p>}
      <Actions
        onClose={onClose}
        onSave={save}
        canSave={!why}
        onDelete={task ? () => { update((d) => ({ ...d, tasks: d.tasks.filter((t) => t.id !== task.id) })); onClose(); } : undefined}
      />
    </Modal>
  );
}
