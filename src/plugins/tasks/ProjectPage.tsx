// Project detail page (/projects/:id): inline-editable project details (name, status, job,
// owner, start & finish dates), inline tasks and contacts, plus plugin projectSections and
// RecordSections (About / Notes / Log).
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowUpRight, Calendar, Plus, Trash2, X } from 'lucide-react';
import { TextCell } from '../../components/Cells';
import { Empty, Row, Section } from '../../components/Detail';
import { JobPicker } from '../../components/JobPicker';
import { Avatar, Page, PageHeader } from '../../components/Layout';
import { PartyLink, PartyPicker, RoleBadge } from '../../components/Party';
import { RecordSections } from '../../components/RecordSections';
import { Pill } from '../../components/Status';
import { JOB_ROLES } from '../../data';
import { useLookups } from '../../lookups';
import { fmtDate, meOf } from '../../model';
import { Breadcrumb, SmartBack } from '../../navigation';
import { useStoreOf } from '../../store';
import { jobHref } from '../../urls';
import { useSlot } from '../registry';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { projectStatusColor } from './ProjectForm';
import { PrivateTaskLock, TaskForm } from './TaskForm';
import {
  buildProject,
  deleteProject,
  linkProjectParty,
  projectEndDate,
  projectLinksFor,
  putProject,
  unlinkProjectParty,
  whyNotProject,
  whyNotProjectLink,
} from './projects';
import { setTaskDone, visibleTasks } from './tasks';
import { PROJECT_STATUSES, type Project, type ProjectStatus, type Task, type TasksDb } from './types';

function ProjectDetail({ project }: { project: Project }) {
  const { db, update } = useStoreOf<TasksDb>();
  const L = useLookups();
  const nav = useNavigate();
  const [addingTask, setAddingTask] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [linkPartyId, setLinkPartyId] = useState('');
  const [linkRole, setLinkRole] = useState('Contact');
  const savedStart = project.startDate ?? '';
  const savedFinish = projectEndDate(project);
  const [startDraft, setStartDraft] = useState(savedStart);
  const [finishDraft, setFinishDraft] = useState(savedFinish);
  const [dateError, setDateError] = useState('');
  const projectSections = useSlot('projectSections');

  useEffect(() => {
    setStartDraft(savedStart);
    setFinishDraft(savedFinish);
    setDateError('');
  }, [savedStart, savedFinish]);

  const me = meOf(db)?.id;
  const job = project.jobId ? L.job.get(project.jobId) : undefined;
  const links = projectLinksFor(db, project.id);
  const projectTasks = visibleTasks(db.tasks, me)
    .filter((t) => t.projectId === project.id)
    .sort((a, b) => Number(a.done) - Number(b.done) || (a.due || '9999').localeCompare(b.due || '9999') || a.name.localeCompare(b.name));
  const openTaskCount = projectTasks.filter((t) => !t.done).length;
  const hasSchedule = Boolean(savedStart || savedFinish);

  const linkRoles = [...new Set([...JOB_ROLES, 'Contact', ...db.projectLinks.map((l) => l.role)])];
  const whyLink = whyNotProjectLink(db, project.id, linkPartyId, linkRole);

  const savePatch = (patch: Partial<Pick<Project, 'name' | 'jobId' | 'status' | 'ownerId' | 'startDate' | 'endDate'>>) => {
    const next = buildProject({ name: patch.name ?? project.name, ...patch }, project);
    const why = whyNotProject(db, next);
    if (why) return why;
    update((d) => putProject(d, next));
    return '';
  };

  const handleDatesChange = (nextStart: string, nextFinish: string) => {
    setStartDraft(nextStart);
    setFinishDraft(nextFinish);
    const err = savePatch({ startDate: nextStart, endDate: nextFinish });
    setDateError(err);
  };

  const remove = () => {
    if (!confirm(`Delete project "${project.name}"? Its tasks will remain without a project.`)) return;
    update((d) => deleteProject(d, project.id));
    nav('/tasks?tab=projects', { replace: true });
  };

  const addLink = (e: React.FormEvent) => {
    e.preventDefault();
    if (whyLink) return;
    update((d) => linkProjectParty(d, project.id, linkPartyId, linkRole));
    setLinkPartyId('');
    setLinkRole('Contact');
  };

  const crumbItems = job
    ? [
        { label: job.name, to: jobHref(job.id) },
        { label: project.name },
      ]
    : [
        { label: 'Projects', to: '/tasks?tab=projects' },
        { label: project.name },
      ];

  const isKnownStatus = PROJECT_STATUSES.includes(project.status);

  return (
    <div className="page scroll job-page">
      <PageHeader
        crumb={<Breadcrumb items={crumbItems} />}
        title={project.name}
        record={{ collection: 'projects', id: project.id }}
        actions={
          <>
            <Button onClick={() => setAddingTask(true)}>
              <Plus /> Task
            </Button>
            <Button variant="outline" onClick={remove}>
              <Trash2 /> Delete
            </Button>
          </>
        }
      />

      <div className="j-bar">
        <SmartBack fallback={{ to: '/tasks?tab=projects', label: 'Projects' }} />
        <Pill label={project.status} color={projectStatusColor(project.status)} />
        {hasSchedule && (
          <Link
            to={job ? jobHref(job.id, 'schedule') : '/schedule'}
            className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
          >
            <Calendar className="size-3.5" />
            View on Schedule
            <ArrowUpRight className="size-3.5" />
          </Link>
        )}
      </div>

      <div className="detail flex flex-col gap-4">
        <Card className="gap-0 py-0">
          <div className="grid grid-cols-1 gap-4 px-5 py-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="flex flex-col gap-1 sm:col-span-2 lg:col-span-2">
              <span className="text-xs font-medium text-muted-foreground">Project name</span>
              <TextCell
                value={project.name}
                label="Project name"
                placeholder="Project name"
                className="font-medium"
                onSave={(v) => {
                  const trimmed = v.trim();
                  if (trimmed && trimmed !== project.name) savePatch({ name: trimmed });
                }}
              />
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">Status</span>
              <select
                aria-label="Project status"
                className="b-input h-9 rounded-md border bg-card px-2.5 text-sm"
                value={project.status}
                onChange={(e) => savePatch({ status: e.target.value as ProjectStatus })}
              >
                {!isKnownStatus && (
                  <option value={project.status} disabled>
                    {project.status}
                  </option>
                )}
                {PROJECT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="project-detail-job" className="text-xs font-medium text-muted-foreground">
                  Job
                </label>
                {job && (
                  <Link to={jobHref(job.id)} className="inline-flex items-center gap-0.5 text-xs text-primary hover:underline">
                    Open job <ArrowUpRight className="size-3" />
                  </Link>
                )}
              </div>
              <JobPicker
                id="project-detail-job"
                value={project.jobId}
                onChange={(nextJobId) => savePatch({ jobId: nextJobId })}
                allowClear
                placeholder="None (company project)"
              />
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">Owner</span>
              <select
                aria-label="Project owner"
                className="b-input h-9 rounded-md border bg-card px-2.5 text-sm"
                value={project.ownerId}
                onChange={(e) => savePatch({ ownerId: e.target.value })}
              >
                <option value="">Unassigned</option>
                {db.team.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>

            <div className="grid grid-cols-2 gap-2">
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="project-start-date" className="text-xs font-medium text-muted-foreground">Start date</label>
                <div className="flex items-center gap-1">
                  <input
                    id="project-start-date"
                    type="date"
                    className="b-input h-9 min-w-0 flex-1 rounded-md border bg-card px-2 text-sm"
                    value={startDraft}
                    onChange={(e) => handleDatesChange(e.target.value, finishDraft)}
                  />
                  {startDraft && (
                    <button
                      type="button"
                      className="icon-btn shrink-0"
                      aria-label="Clear start date"
                      title="Clear start date"
                      onClick={() => handleDatesChange('', finishDraft)}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="project-finish-date" className="text-xs font-medium text-muted-foreground">Finish date</label>
                <div className="flex items-center gap-1">
                  <input
                    id="project-finish-date"
                    type="date"
                    className="b-input h-9 min-w-0 flex-1 rounded-md border bg-card px-2 text-sm"
                    value={finishDraft}
                    onChange={(e) => handleDatesChange(startDraft, e.target.value)}
                  />
                  {finishDraft && (
                    <button
                      type="button"
                      className="icon-btn shrink-0"
                      aria-label="Clear finish date"
                      title="Clear finish date"
                      onClick={() => handleDatesChange(startDraft, '')}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
          {dateError && <p className="border-t px-5 py-2 text-xs text-destructive">{dateError}</p>}
        </Card>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <Section
            title="Tasks"
            count={openTaskCount}
            action={
              <Button size="sm" variant="ghost" onClick={() => setAddingTask(true)}>
                <Plus /> Task
              </Button>
            }
          >
            {projectTasks.length === 0 && <Empty>No tasks on this project yet.</Empty>}
            {projectTasks.map((t) => {
              const creator = t.createdBy ? L.team.get(t.createdBy) : undefined;
              return (
                <Row key={t.id} className="flex-wrap gap-y-1">
                  <input
                    type="checkbox"
                    checked={t.done}
                    aria-label={t.done ? `Mark ${t.name} not done` : `Mark ${t.name} done`}
                    onChange={() => update((d) => setTaskDone(d, t.id, !t.done))}
                  />
                  <button
                    type="button"
                    className={
                      'inline-flex min-w-0 flex-1 items-start gap-1.5 text-left text-sm leading-snug hover:text-primary ' +
                      (t.done ? 'text-muted-foreground line-through' : 'font-medium text-foreground')
                    }
                    onClick={() => setEditingTask(t)}
                  >
                    {t.privateFor && <span className="mt-0.5 shrink-0"><PrivateTaskLock /></span>}
                    <span className="whitespace-normal break-words">{t.name}</span>
                  </button>
                  {t.type && <span className="hidden text-xs text-muted-foreground sm:inline">{t.type}</span>}
                  {t.due && <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">{fmtDate(t.due)}</span>}
                  {creator && (
                    <span className="hidden shrink-0 whitespace-nowrap text-xs text-muted-foreground sm:inline" title={`Created by ${creator.name}`}>
                      by {creator.name.split(' ')[0]}
                    </span>
                  )}
                  {t.assignees.length > 0 && (
                    <span className="inline-flex shrink-0 items-center -space-x-1">
                      {t.assignees.map((a) => {
                        const m = L.team.get(a);
                        return m ? <Avatar key={a} text={m.initials} color={m.color} size={22} title={m.name} /> : null;
                      })}
                    </span>
                  )}
                </Row>
              );
            })}
          </Section>

          <Section title="Contacts" count={links.length}>
            {links.length === 0 && <Empty>No contacts linked yet.</Empty>}
            {links.map((l) => {
              const party = L.party.get(l.partyId);
              return (
                <Row key={l.id}>
                  <PartyLink id={l.partyId} size={26} />
                  <RoleBadge role={l.role} className="ml-auto shrink-0" />
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-8 shrink-0 text-muted-foreground hover:text-destructive"
                    aria-label={`Remove ${party?.name ?? 'contact'}`}
                    onClick={() => update((d) => unlinkProjectParty(d, l.id))}
                  >
                    <X className="size-4" />
                  </Button>
                </Row>
              );
            })}
            <form onSubmit={addLink} className="mt-2 flex flex-col gap-2 border-t px-3 pb-2 pt-3">
              <div className="text-xs font-medium text-muted-foreground">Link contact</div>
              <PartyPicker value={linkPartyId} onChange={setLinkPartyId} placeholder="Pick a person or company" allowClear />
              <div className="flex items-center gap-2">
                <input
                  className="b-input h-9 min-w-0 flex-1 rounded-md border bg-card px-2.5 text-sm"
                  value={linkRole}
                  onChange={(e) => setLinkRole(e.target.value)}
                  placeholder="Role (e.g. Customer, Supplier)"
                  aria-label="Contact role"
                  list="project-link-roles"
                />
                <datalist id="project-link-roles">
                  {linkRoles.map((r) => (
                    <option key={r} value={r} />
                  ))}
                </datalist>
                <Button type="submit" size="sm" disabled={!!whyLink}>
                  <Plus /> Add
                </Button>
              </div>
              {linkPartyId && linkRole.trim() && whyLink && <p className="text-xs text-destructive">{whyLink}</p>}
            </form>
          </Section>
        </div>

        {projectSections.map((s) => (
          <s.component key={s.id} projectId={project.id} projectName={project.name} jobId={project.jobId || undefined} />
        ))}

        <div>
          <RecordSections collection="projects" id={project.id} />
        </div>
      </div>

      {addingTask && <TaskForm presetProjectId={project.id} presetJobId={project.jobId || undefined} onClose={() => setAddingTask(false)} />}
      {editingTask && <TaskForm task={editingTask} presentation="sheet" onClose={() => setEditingTask(null)} />}
    </div>
  );
}

/** Route wrapper for /projects/:id. */
export function ProjectPage() {
  const { id = '' } = useParams();
  const { db } = useStoreOf<TasksDb>();
  const project = db.projects.find((p) => p.id === id);
  if (!project) {
    return (
      <Page title="Project not found" plain>
        <p className="muted">
          This project doesn't exist. It may have been deleted.{' '}
          <Link to="/tasks?tab=projects" className="text-primary hover:underline">
            See all projects
          </Link>
        </p>
      </Page>
    );
  }
  return <ProjectDetail key={project.id} project={project} />;
}
