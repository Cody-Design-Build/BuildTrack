// The form for adding or changing a task, opened from the Tasks page and from the buttons Tasks
// puts on other pages (Slots.tsx).
import { useState } from 'react';
import { Actions, Field } from '../../components/Forms';
import { Modal } from '../../components/Page';
import { PartyPicker } from '../../components/Party';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { meOf } from '../../model';
import { buildTask, putTask } from './tasks';
import type { Task, TasksDb } from './types';

export function TaskForm({ onClose, task, presetPartyId, presetJobId }: { onClose: () => void; task?: Task; presetPartyId?: string; presetJobId?: string }) {
  const { db, update } = useStoreOf<TasksDb>();
  const L = useLookups();
  const [name, setName] = useState(task?.name ?? '');
  const [partyId, setPartyId] = useState(task?.partyId ?? presetPartyId ?? '');
  const [jobId, setJobId] = useState(task?.jobId ?? presetJobId ?? '');
  const [due, setDue] = useState(task?.due ?? '');
  const [type, setType] = useState(task?.type ?? '');
  const [assignees, setAssignees] = useState<string[]>(task?.assignees ?? ([meOf(db)?.id].filter(Boolean) as string[]));
  // with a person or account chosen, offer their jobs first
  const theirs = new Set((L.linksByParty.get(partyId) ?? []).map((l) => l.jobId));
  const jobs = [...db.jobs].sort((a, b) => Number(theirs.has(b.id)) - Number(theirs.has(a.id)) || a.name.localeCompare(b.name));

  const save = () => {
    if (!name.trim()) return;
    update((d) => putTask(d, buildTask({ name, partyId, jobId, due, type, assignees }, task)));
    onClose();
  };

  return (
    <Modal title={task ? 'Edit Task' : 'New Task'} onClose={onClose}>
      <Field label="What needs doing?">
        <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <div className="field">
        <span className="field-label">With (person or account)</span>
        <PartyPicker value={partyId} onChange={setPartyId} placeholder="Nobody in particular" allowClear />
      </div>
      <Field label="Job">
        <select value={jobId} onChange={(e) => setJobId(e.target.value)}>
          <option value="">None</option>
          {jobs.map((j) => <option key={j.id} value={j.id}>{j.name}{theirs.has(j.id) ? ' ★' : ''}</option>)}
        </select>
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
      <Actions
        onClose={onClose}
        onSave={save}
        canSave={!!name.trim()}
        onDelete={task ? () => { update((d) => ({ ...d, tasks: d.tasks.filter((t) => t.id !== task.id) })); onClose(); } : undefined}
      />
    </Modal>
  );
}
