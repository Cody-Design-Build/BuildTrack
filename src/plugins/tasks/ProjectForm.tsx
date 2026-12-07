// Modal form for creating or editing a project, shared by ProjectsPage, ProjectPage, JobTasks,
// Contact pages and Home's QuickAdd menu.
import { useState } from 'react';
import { Actions, Field } from '../../components/Forms';
import { Modal } from '../../components/Page';
import { PartyPicker } from '../../components/Party';
import { STATUS_TONE, tone } from '../../colors';
import { useLookups } from '../../lookups';
import { meOf, todayYmd } from '../../model';
import { useStoreOf } from '../../store';
import { cn } from '@/lib/utils';
import { buildProject, linkProjectParty, putProject, whyNotProject } from './projects';
import { PROJECT_STATUSES, type Project, type ProjectStatus, type TasksDb, type WaitingOn } from './types';

export const PROJECT_STATUS_COLOR: Record<ProjectStatus, string> = {
  Planned: STATUS_TONE.draft,
  Active: STATUS_TONE.open,
  Waiting: STATUS_TONE.pending,
  Blocked: STATUS_TONE.alert,
  Done: STATUS_TONE.done,
  Archived: STATUS_TONE.void,
};

export const isClosedProject = (status: ProjectStatus) => status === 'Done' || status === 'Archived';

/** A project's status as a theme-aware coloured dot. */
export function ProjectStatusDot({ status, className }: { status: ProjectStatus; className?: string }) {
  return <span className={cn('size-2 shrink-0 rounded-full', className)} style={{ background: tone(PROJECT_STATUS_COLOR[status]) }} />;
}

type WaitingMode = 'none' | 'us' | 'party';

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
  const [name, setName] = useState(project?.name ?? presetName ?? '');
  const [jobId, setJobId] = useState(project?.jobId ?? presetJobId ?? '');
  const [status, setStatus] = useState<ProjectStatus>(project?.status ?? 'Active');
  const [ownerId, setOwnerId] = useState(project?.ownerId ?? (project ? '' : meOf(db)?.id ?? ''));
  const [targetDate, setTargetDate] = useState(project?.targetDate ?? '');
  const [waitingMode, setWaitingMode] = useState<WaitingMode>(project?.waitingOn?.side ?? 'none');
  const [waitingPartyId, setWaitingPartyId] = useState(project?.waitingOn?.partyId ?? '');
  const [waitingSince, setWaitingSince] = useState(project?.waitingOn?.since ?? todayYmd());
  const [waitingNote, setWaitingNote] = useState(project?.waitingOn?.note ?? '');

  const partyJobs = new Set(presetPartyId ? (L.linksByParty.get(presetPartyId) ?? []).map((l) => l.jobId) : []);
  const jobs = [...db.jobs].sort(
    (a, b) => Number(partyJobs.has(b.id)) - Number(partyJobs.has(a.id)) || a.name.localeCompare(b.name),
  );

  const waitingOn: WaitingOn | undefined =
    waitingMode === 'none'
      ? undefined
      : {
          side: waitingMode,
          ...(waitingMode === 'party' ? { partyId: waitingPartyId } : {}),
          since: waitingSince,
          ...(waitingNote.trim() ? { note: waitingNote.trim() } : {}),
        };

  const why = whyNotProject(db, { name, jobId, status, ownerId, waitingOn, targetDate });

  const save = () => {
    if (why) return;
    const next = buildProject({ name, jobId, status, ownerId, waitingOn, targetDate }, project);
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
    update((d) => ({
      ...d,
      projects: d.projects.filter((p) => p.id !== project.id),
      projectLinks: d.projectLinks.filter((l) => l.projectId !== project.id),
      tasks: d.tasks.map((t) => {
        if (t.projectId !== project.id) return t;
        const { projectId: _, ...rest } = t;
        return rest;
      }),
    }));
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
          <option value="">None (internal / company project)</option>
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
      <Field label="Target date">
        <input type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} />
      </Field>
      <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3">
        <Field label="Waiting on">
          <select
            value={waitingMode}
            onChange={(e) => {
              const mode = e.target.value as WaitingMode;
              setWaitingMode(mode);
              if (mode !== 'none' && !waitingSince) setWaitingSince(todayYmd());
            }}
          >
            <option value="none">None</option>
            <option value="us">Waiting on us</option>
            <option value="party">Waiting on contact</option>
          </select>
        </Field>
        {waitingMode === 'party' && (
          <div className="field">
            <span className="field-label">Contact</span>
            <PartyPicker value={waitingPartyId} onChange={setWaitingPartyId} placeholder="Who are we waiting on?" allowClear />
          </div>
        )}
        {waitingMode !== 'none' && (
          <div className="field-row">
            <Field label="Since">
              <input type="date" value={waitingSince} onChange={(e) => setWaitingSince(e.target.value)} />
            </Field>
            <Field label="Note (optional)">
              <input value={waitingNote} onChange={(e) => setWaitingNote(e.target.value)} placeholder="e.g. Window flashing lead time" />
            </Field>
          </div>
        )}
      </div>
      {(name.trim() || waitingMode !== 'none') && why && <p className="form-warn">{why}</p>}
      <Actions onClose={onClose} onSave={save} canSave={!why} onDelete={project ? remove : undefined} />
    </Modal>
  );
}
