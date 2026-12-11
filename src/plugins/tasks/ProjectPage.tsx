// Project detail page (/projects/:id): header with status, schedule dates, owner, linked job,
// inline tasks and contacts, plus plugin projectSections and RecordSections (About / Notes / Log).
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Briefcase, Calendar, Pencil, Plus, User, X } from 'lucide-react';
import { Avatar, Page, PageHeader } from '../../components/Layout';
import { Empty, Row, Section } from '../../components/Detail';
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
import { ProjectForm, formatProjectDates, projectStatusColor } from './ProjectForm';
import { PrivateTaskLock, TaskForm } from './TaskForm';
import { buildProject, linkProjectParty, projectEndDate, projectLinksFor, putProject, unlinkProjectParty, whyNotProjectLink } from './projects';
import { setTaskDone, visibleTasks } from './tasks';
import { PROJECT_STATUSES, type Project, type ProjectStatus, type Task, type TasksDb } from './types';

function ProjectDetail({ project }: { project: Project }) {
  const { db, update } = useStoreOf<TasksDb>();
  const L = useLookups();
  const nav = useNavigate();
  const [editing, setEditing] = useState(false);
  const [addingTask, setAddingTask] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [linkPartyId, setLinkPartyId] = useState('');
  const [linkRole, setLinkRole] = useState('Contact');
  const projectSections = useSlot('projectSections');

  const me = meOf(db)?.id;
  const job = project.jobId ? L.job.get(project.jobId) : undefined;
  const owner = project.ownerId ? L.team.get(project.ownerId) : undefined;
  const links = projectLinksFor(db, project.id);
  const projectTasks = visibleTasks(db.tasks, me)
    .filter((t) => t.projectId === project.id)
    .sort((a, b) => Number(a.done) - Number(b.done) || (a.due || '9999').localeCompare(b.due || '9999') || a.name.localeCompare(b.name));
  const openTaskCount = projectTasks.filter((t) => !t.done).length;
  const dates = formatProjectDates(project);
  const onSchedule = Boolean(job && project.startDate && projectEndDate(project));

  const linkRoles = [...new Set([...JOB_ROLES, 'Contact', ...db.projectLinks.map((l) => l.role)])];
  const whyLink = whyNotProjectLink(db, project.id, linkPartyId, linkRole);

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
            <select
              aria-label="Project status"
              className="b-input h-9 rounded-md border bg-card px-2.5 text-sm"
              value={project.status}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) =>
                update((d) => putProject(d, buildProject({ name: project.name, status: e.target.value as ProjectStatus }, project)))
              }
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
            <Button variant="outline" onClick={() => setAddingTask(true)}>
              <Plus /> Task
            </Button>
            <Button onClick={() => setEditing(true)}>
              <Pencil /> Edit
            </Button>
          </>
        }
      />

      <div className="j-bar">
        <SmartBack fallback={{ to: '/tasks?tab=projects', label: 'Projects' }} />
        <Pill label={project.status} color={projectStatusColor(project.status)} />
      </div>

      <div className="detail flex flex-col gap-4">
        <Card className="gap-0 py-0">
          <div className="grid grid-cols-1 gap-4 px-5 py-4 sm:grid-cols-3">
            <div className="flex items-start gap-2.5">
              <Briefcase className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <div className="text-xs text-muted-foreground">Job</div>
                {job ? (
                  <Link to={jobHref(job.id)} className="truncate text-sm font-medium text-primary hover:underline">
                    {job.name}
                  </Link>
                ) : (
                  <div className="text-sm font-medium text-foreground">Company project</div>
                )}
              </div>
            </div>

            <div className="flex items-start gap-2.5">
              <User className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <div className="text-xs text-muted-foreground">Owner</div>
                {owner ? (
                  <div className="mt-0.5 flex items-center gap-2 text-sm font-medium text-foreground">
                    <Avatar text={owner.initials} color={owner.color} size={20} title={owner.name} />
                    <span className="truncate">{owner.name}</span>
                  </div>
                ) : (
                  <div className="text-sm text-muted-foreground">Unassigned</div>
                )}
              </div>
            </div>

            <div className="flex items-start gap-2.5">
              <Calendar className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <div className="text-xs text-muted-foreground">Schedule</div>
                <div className="text-sm font-medium text-foreground">
                  {dates ? (
                    onSchedule && job ? (
                      <Link to={jobHref(job.id, 'schedule')} className="hover:text-primary hover:underline">
                        {dates}
                      </Link>
                    ) : (
                      dates
                    )
                  ) : (
                    <span className="font-normal text-muted-foreground">Not scheduled</span>
                  )}
                </div>
              </div>
            </div>
          </div>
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
                      'inline-flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm hover:text-primary ' +
                      (t.done ? 'text-muted-foreground line-through' : 'font-medium text-foreground')
                    }
                    onClick={() => setEditingTask(t)}
                  >
                    {t.privateFor && <PrivateTaskLock />}
                    <span className="truncate">{t.name}</span>
                  </button>
                  {t.due && <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">{fmtDate(t.due)}</span>}
                  {creator && (
                    <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground" title={`Created by ${creator.name}`}>
                      by {creator.name.split(/\s+/)[0]}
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

      {editing && <ProjectForm project={project} onClose={() => setEditing(false)} onDeleted={() => nav('/tasks?tab=projects')} />}
      {addingTask && <TaskForm presetProjectId={project.id} presetJobId={project.jobId || undefined} onClose={() => setAddingTask(false)} />}
      {editingTask && <TaskForm task={editingTask} onClose={() => setEditingTask(null)} />}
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
