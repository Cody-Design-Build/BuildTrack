// Modal form for creating or editing a project, shared by TasksPage, ProjectPage, JobTasks,
// Contact pages and Home's QuickAdd menu.
import { useState } from 'react';
import { Actions, Field } from '../../components/Forms';
import { Modal } from '../../components/Page';
import { STATUS_TONE, tone } from '../../colors';
import { useLookups } from '../../lookups';
import { fmtDate, meOf } from '../../model';
import { useStoreOf } from '../../store';
import { cn } from '@/lib/utils';
import { buildProject, deleteProject, linkProjectParty, projectEndDate, putProject, whyNotProject } from './projects';
import { PROJECT_STATUSES, type Project, type ProjectStatus, type TasksDb } from './types';

export const PROJECT_STATUS_COLOR: Record<ProjectStatus, string> = {
  Planned: STATUS_TONE.draft,
  Active: STATUS_TONE.open,
  Blocked: STATUS_TONE.alert,
  Done: STATUS_TONE.done,
  Archived: STATUS_TONE.void,
};

/** Theme-aware color for any project status, tolerating legacy statuses such as "Waiting". */
export function projectStatusColor(status: string): string {
  if (status in PROJECT_STATUS_COLOR) return PROJECT_STATUS_COLOR[status as ProjectStatus];
  if (status === 'Waiting') return STATUS_TONE.pending;
  return STATUS_TONE.draft;
}

export const isClosedProject = (status: string) => status === 'Done' || status === 'Archived';

/** Readable date range for a project's start/end dates (falling back to legacy targetDate). */
export function formatProjectDates(project: Pick<Project, 'startDate' | 'endDate' | 'targetDate'>): string {
  const start = project.startDate?.trim() ?? '';
  const end = projectEndDate(project);
  if (start && end) return `${fmtDate(start)} – ${fmtDate(end)}`;
  if (start) return `Starts ${fmtDate(start)}`;
  if (end) return `Ends ${fmtDate(end)}`;
  return '';
}

/** A project's status as a theme-aware coloured dot. */
export function ProjectStatusDot({ status, className }: { status: string; className?: string }) {
  return <span className={cn('size-2 shrink-0 rounded-full', className)} style={{ background: tone(projectStatusColor(status)) }} />;
}

export function ProjectForm({
  onClose,
  project,
  presetName,
  presetJobId,
  presetPartyId,
  presentation,
  onSaved,
  onDeleted,
}: {
  onClose: () => void;
  project?: Project;
  presetName?: string;
  presetJobId?: string;
  presetPartyId?: string;
  presentation?: 'modal' | 'sheet';
  onSaved?: (id: string) => void;
  onDeleted?: () => void;
}) {
  const { db, update } = useStoreOf<TasksDb>();
  const L = useLookups();
  const initialStatus: ProjectStatus =
    project && PROJECT_STATUSES.includes(project.status) ? project.status : 'Active';
  const [name, setName] = useState(project?.name ?? presetName ?? '');
  const [jobId, setJobId] = useState(project?.jobId ?? presetJobId ?? '');
  const [status, setStatus] = useState<ProjectStatus>(initialStatus);
  const [ownerId, setOwnerId] = useState(project?.ownerId ?? (project ? '' : meOf(db)?.id ?? ''));
  const [startDate, setStartDate] = useState(project?.startDate ?? '');
  const [endDate, setEndDate] = useState(project ? projectEndDate(project) : '');

  const partyJobs = new Set(presetPartyId ? (L.linksByParty.get(presetPartyId) ?? []).map((l) => l.jobId) : []);
  const jobs = [...db.jobs].sort(
    (a, b) => Number(partyJobs.has(b.id)) - Number(partyJobs.has(a.id)) || a.name.localeCompare(b.name),
  );

  const why = whyNotProject(db, { name, jobId, status, ownerId, startDate, endDate });

  const save = () => {
    if (why) return;
    const next = buildProject({ name, jobId, status, ownerId, startDate, endDate }, project);
    update((d) => {
      let out = putProject(d, next);
      if (!project && presetPartyId) {
        const party = L.party.get(presetPartyId);
        const isCustomer =
          party?.account?.types.includes('Customer') ||
          (L.linksByParty.get(presetPartyId) ?? []).some((l) => l.role === 'Customer');
        out = linkProjectParty(out, next.id, presetPartyId, isCustomer ? 'Customer' : 'Contact');
      }
      return out;
    });
    onSaved?.(next.id);
    onClose();
  };

  const remove = () => {
    if (!project) return;
    if (!confirm(`Delete project "${project.name}"? Its tasks will remain without a project.`)) return;
    update((d) => deleteProject(d, project.id));
    onDeleted?.();
    onClose();
  };

  return (
    <Modal title={project ? 'Edit Project' : 'New Project'} onClose={onClose} presentation={presentation}>
      <Field label="Project name">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Replace Siding and Windows" autoFocus />
      </Field>
      <Field label="Job">
        <select value={jobId} onChange={(e) => setJobId(e.target.value)}>
          <option value="">None (company project)</option>
          {jobs.map((j) => (
            <option key={j.id} value={j.id}>
              {j.name}
              {partyJobs.has(j.id) ? ' ★' : ''}
            </option>
          ))}
        </select>
      </Field>
      <div className="field-row">
        <Field label="Status">
          <select value={status} onChange={(e) => setStatus(e.target.value as ProjectStatus)}>
            {PROJECT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Owner">
          <select value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
            <option value="">Unassigned</option>
            {db.team.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="field-row">
        <Field label="Start date">
          <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </Field>
        <Field label="End date">
          <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
        </Field>
      </div>
      {name.trim() && why && <p className="form-warn">{why}</p>}
      <Actions onClose={onClose} onSave={save} canSave={!why} onDelete={project ? remove : undefined} />
    </Modal>
  );
}
