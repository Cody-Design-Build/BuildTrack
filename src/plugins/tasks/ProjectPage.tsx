// Project detail page (/projects/:id): header with quick status and History, metadata & ball-in-court
// banner, inline tasks and contacts, plus plugin recordSections (About, Files, Log).
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Briefcase, Calendar, Clock, Mail, Pencil, Plus, User, X } from 'lucide-react';
import { Avatar, Page, PageHeader } from '../../components/Layout';
import { Empty, Row, Section } from '../../components/Detail';
import { PartyLink, PartyPicker, RoleBadge } from '../../components/Party';
import { RecordSections } from '../../components/RecordSections';
import { Pill } from '../../components/Status';
import { STATUS_TONE } from '../../colors';
import { JOB_ROLES } from '../../data';
import { useIsDesktop } from '../../useDesktop';
import { useLookups } from '../../lookups';
import { fmtDate } from '../../model';
import { Breadcrumb, SmartBack } from '../../navigation';
import { useStoreOf } from '../../store';
import { jobHref } from '../../urls';
import { useSlot } from '../registry';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { MailDrawer } from './MailDrawer';
import { PROJECT_STATUS_COLOR, ProjectForm } from './ProjectForm';
import { TaskForm } from './TaskForm';
import { buildProject, linkProjectParty, projectLinksFor, putProject, unlinkProjectParty, whyNotProjectLink } from './projects';
import { setTaskDone } from './tasks';
import { PROJECT_STATUSES, type Project, type ProjectStatus, type Task, type TasksDb } from './types';

function ProjectDetail({ project }: { project: Project }) {
  const { db, update } = useStoreOf<TasksDb>();
  const L = useLookups();
  const nav = useNavigate();
  const [editing, setEditing] = useState(false);
  const [addingTask, setAddingTask] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [mailOpen, setMailOpen] = useState(false);
  const [linkPartyId, setLinkPartyId] = useState('');
  const [linkRole, setLinkRole] = useState('Contact');
  const desktopApp = useIsDesktop();
  const projectSections = useSlot('projectSections');

  const job = project.jobId ? L.job.get(project.jobId) : undefined;
  const owner = project.ownerId ? L.team.get(project.ownerId) : undefined;
  const links = projectLinksFor(db, project.id);
  const projectTasks = db.tasks
    .filter((t) => t.projectId === project.id)
    .sort((a, b) => Number(a.done) - Number(b.done) || (a.due || '9999').localeCompare(b.due || '9999') || a.name.localeCompare(b.name));
  const openTaskCount = projectTasks.filter((t) => !t.done).length;

  const linkRoles = [...new Set([...JOB_ROLES, 'Contact', ...db.projectLinks.map((l) => l.role)])];
  const whyLink = whyNotProjectLink(db, project.id, linkPartyId, linkRole);

  const addLink = (e: React.FormEvent) => {
    e.preventDefault();
    if (whyLink) return;
    update((d) => linkProjectParty(d, project.id, linkPartyId, linkRole));
    setLinkPartyId('');
    setLinkRole('Contact');
  };

  const clearWaitingOn = () => {
    update((d) => putProject(d, buildProject({ name: project.name, waitingOn: undefined }, project)));
  };

  const crumbItems = job
    ? [
        { label: job.name, to: jobHref(job.id) },
        { label: project.name },
      ]
    : [
        { label: 'Projects', to: '/projects' },
        { label: project.name },
      ];

  const waitingParty = project.waitingOn?.partyId ? L.party.get(project.waitingOn.partyId) : undefined;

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
              {PROJECT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            {desktopApp && (
              <Button variant="outline" onClick={() => setMailOpen(true)}>
                <Mail /> Mail
              </Button>
            )}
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
        <SmartBack fallback={{ to: '/projects', label: 'Projects' }} />
        <Pill label={project.status} color={PROJECT_STATUS_COLOR[project.status]} />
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
                <div className="text-xs text-muted-foreground">Target date</div>
                <div className="text-sm font-medium text-foreground">
                  {project.targetDate ? fmtDate(project.targetDate) : <span className="font-normal text-muted-foreground">Not set</span>}
                </div>
              </div>
            </div>
          </div>
        </Card>

        {project.waitingOn && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 px-4 py-3">
            <Clock className="size-4 shrink-0 text-muted-foreground" />
            <Pill
              label={project.waitingOn.side === 'us' ? 'Waiting on us' : waitingParty ? `Waiting on ${waitingParty.name}` : 'Waiting on contact'}
              color={project.waitingOn.side === 'party' ? STATUS_TONE.pending : STATUS_TONE.info}
            />
            {project.waitingOn.side === 'party' && waitingParty && (
              <Link to={waitingParty.href} className="text-sm font-medium text-primary hover:underline">
                {waitingParty.name}
              </Link>
            )}
            <span className="text-sm text-muted-foreground">since {fmtDate(project.waitingOn.since)}</span>
            {project.waitingOn.note && <span className="text-sm text-foreground">· {project.waitingOn.note}</span>}
            <div className="ml-auto flex items-center gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
                Edit
              </Button>
              <Button size="sm" variant="outline" onClick={clearWaitingOn}>
                Clear
              </Button>
            </div>
          </div>
        )}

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
              const who = t.partyId ? L.party.get(t.partyId) : undefined;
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
                      'min-w-0 flex-1 text-left text-sm hover:text-primary ' +
                      (t.done ? 'text-muted-foreground line-through' : 'font-medium text-foreground')
                    }
                    onClick={() => setEditingTask(t)}
                  >
                    {t.name}
                  </button>
                  {t.waitingOnParty && <Pill label={who ? `Waiting · ${who.name}` : 'Waiting'} color={STATUS_TONE.pending} />}
                  {t.due && <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">{fmtDate(t.due)}</span>}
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

      {editing && <ProjectForm project={project} onClose={() => setEditing(false)} onDeleted={() => nav('/projects')} />}
      {addingTask && <TaskForm presetProjectId={project.id} presetJobId={project.jobId || undefined} onClose={() => setAddingTask(false)} />}
      {editingTask && <TaskForm task={editingTask} onClose={() => setEditingTask(null)} />}
      {desktopApp && <MailDrawer open={mailOpen} onOpenChange={setMailOpen} projectId={project.id} title={project.name} />}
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
          <Link to="/projects" className="text-primary hover:underline">
            See all projects
          </Link>
        </p>
      </Page>
    );
  }
  return <ProjectDetail key={project.id} project={project} />;
}
