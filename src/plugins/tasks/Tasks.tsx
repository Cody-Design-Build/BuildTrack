import { PageEvidence, useViewSearch } from '@/components/PageEvidence';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Eye, ChevronDown, Search, Maximize, Upload, Circle, CircleCheck, Settings, List, FolderKanban } from 'lucide-react';
import { EditTools } from '../../components/EditTools';
import { Modal, Avatar } from '../../components/Layout';
import { Field } from '../../components/Forms';
import { PrivateTaskLock, TaskForm, TaskLabel } from './TaskForm';
import { setTaskDone, visibleTasks } from './tasks';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { fmtDate, isVisibleToMe, meOf } from '../../model';
import { jobHref, projectHref } from '../../urls';
import type { Task, TasksDb } from './types';
import { downloadCsv, downloadIcs } from '../../lib/downloads';
import { tint, tone } from '../../colors';
import { cn } from '@/lib/utils';

const VIEWS = {
  mine: 'My Incomplete Tasks',
  open: 'All Incomplete Tasks',
  done: 'Completed Tasks',
  all: 'All Tasks',
} as const;
type View = keyof typeof VIEWS;

// Mapped onto the theme's palette by tone() / tint() when shown.
const TYPE_COLORS = ['#dc2626', '#2563eb', '#16a34a', '#9333ea', '#ea580c', '#0d9488', '#ca8a04', '#c026d3'];

function typeColor(types: string[], t: string) {
  const i = types.indexOf(t);
  return TYPE_COLORS[(i < 0 ? 0 : i) % TYPE_COLORS.length];
}

function TypesModal({ onClose }: { onClose: () => void }) {
  const { db, update } = useStoreOf<TasksDb>();
  const me = meOf(db)?.id;
  const types = [...new Set(visibleTasks(db.tasks, me).map((t) => t.type).filter(Boolean))];
  const [draft, setDraft] = useState<Record<string, string>>(Object.fromEntries(types.map((t) => [t, t])));
  return (
    <Modal title="Task Types" onClose={onClose}>
      <p className="form-note">Rename a type to update every task that uses it.</p>
      {types.map((t) => (
        <Field key={t} label="">
          <div className="type-edit">
            <span className="type-pill" style={{ background: tone(typeColor(types, t)) }}>&nbsp;</span>
            <input value={draft[t] ?? ''} onChange={(e) => setDraft((d) => ({ ...d, [t]: e.target.value }))} />
          </div>
        </Field>
      ))}
      <div className="row-end">
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button
          type="button"
          className="btn primary"
          onClick={() => {
            update((d) => ({
              ...d,
              tasks: d.tasks.map((x) =>
                isVisibleToMe(x, me) && x.type && draft[x.type] !== undefined ? { ...x, type: draft[x.type].trim() } : x,
              ),
            }));
            onClose();
          }}
        >
          Save
        </button>
      </div>
    </Modal>
  );
}

/** Embeddable tasks toolbar, table and modals (used by TasksPage's Tasks tab). */
export function TasksView({ showTypesModal, onCloseTypesModal }: { showTypesModal?: boolean; onCloseTypesModal?: () => void } = {}) {
  const { db, update } = useStoreOf<TasksDb>();
  const L = useLookups();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<View>('mine');
  const [menu, setMenu] = useState(false);
  const [sortMenu, setSortMenu] = useState(false);
  const [sort, setSort] = useState<'list' | 'due'>('list');
  const [scope, setScope] = useState('all');
  const [q, setQ] = useState('');
  useViewSearch(q, setQ, setView);
  const [editing, setEditing] = useState<Task | null>(null);
  const [types, setTypes] = useState(false);
  const me = meOf(db)?.id;
  const tasks = visibleTasks(db.tasks, me);

  useEffect(() => {
    const id = params.get('id');
    const showTypes = params.has('types');
    if (!id && !showTypes) return;
    if (id) {
      const t = visibleTasks(db.tasks, me).find((x) => x.id === id);
      if (t) setEditing(t);
    }
    if (showTypes) setTypes(true);
    const next = new URLSearchParams(params);
    next.delete('id');
    next.delete('types');
    setParams(next, { replace: true });
  }, [params, setParams, db.tasks, me]);

  const projectById = new Map(db.projects.map((p) => [p.id, p]));
  const allTypes = [...new Set(tasks.map((t) => t.type).filter(Boolean))];
  const needle = q.trim().toLowerCase();
  const rows = tasks.filter((t) => {
    if (view === 'mine' && (t.done || !me || !t.assignees.includes(me))) return false;
    if (view === 'open' && t.done) return false;
    if (view === 'done' && !t.done) return false;
    if (scope !== 'all' && scope !== (t.jobId ? 'job' : 'org')) return false;
    if (!needle) return true;
    const project = t.projectId ? projectById.get(t.projectId) : undefined;
    const creator = t.createdBy ? L.team.get(t.createdBy) : undefined;
    return [t.name, t.description, L.party.get(t.partyId)?.name, L.job.get(t.jobId)?.name, project?.name, t.type, creator?.name].join(' ').toLowerCase().includes(needle);
  });
  if (sort === 'due') rows.sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
  const icsDownload = () => downloadIcs('tasks.ics', tasks.filter((t) => t.due && !t.done).map((t) => ({ title: t.name, date: t.due })));

  const setField = (id: string, patch: Partial<Task>) => update((d) => ({ ...d, tasks: d.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
  const typesOpen = types || !!showTypesModal;
  const closeTypes = () => {
    setTypes(false);
    onCloseTypesModal?.();
  };

  return (
    <>
      <PageEvidence label="Surface · Tasks" scope={{ view, sort, query: q }} rows={[]} />
      <div className="toolbar task-toolbar">
        <div className="menu-wrap">
          <button type="button" className="btn view-btn" onClick={() => setMenu((m) => !m)}>
            <Eye size={14} /> {VIEWS[view]} <ChevronDown size={14} />
          </button>
          {menu && (
            <div className="dropdown">
              {(Object.keys(VIEWS) as View[]).map((v) => (
                <button key={v} type="button" className={v === view ? 'on' : ''} onClick={() => { setView(v); setMenu(false); }}>{VIEWS[v]}</button>
              ))}
            </div>
          )}
        </div>
        <button type="button" className="btn icon-only" title="Edit task types" aria-label="Edit task types" onClick={() => setTypes(true)}>
          <Settings size={14} />
        </button>
        <div className="menu-wrap tb-mid">
          <button type="button" className="btn view-btn list-btn" onClick={() => setSortMenu((m) => !m)}>
            <List size={14} /> {sort === 'list' ? 'List' : 'By Due'} <ChevronDown size={14} />
          </button>
          {sortMenu && (
            <div className="dropdown">
              <button type="button" className={sort === 'list' ? 'on' : ''} onClick={() => { setSort('list'); setSortMenu(false); }}>List</button>
              <button type="button" className={sort === 'due' ? 'on' : ''} onClick={() => { setSort('due'); setSortMenu(false); }}>By Due Date</button>
            </div>
          )}
        </div>
        <select className="btn w-auto" aria-label="Task scope" value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="all">All scopes</option>
          <option value="org">Org tasks</option>
          <option value="job">Job tasks</option>
        </select>
        <label className="search-box tb-wide">
          <Search size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" />
        </label>
        <button type="button" className="btn icon-only tb-wide" title="Full screen" aria-label="Full screen" onClick={() => document.documentElement.requestFullscreen?.().catch(() => {})}>
          <Maximize size={14} />
        </button>
        <button
          type="button"
          className="btn icon-only tb-wide"
          title="Export to spreadsheet"
          aria-label="Export"
          onClick={() =>
            downloadCsv('tasks.csv', [
              ['Name', 'Description', 'With', 'Job', 'Project', 'Due', 'Type', 'Created by', 'Done'],
              ...rows.map((t) => [
                t.name,
                t.description ?? '',
                L.party.get(t.partyId)?.name ?? '',
                L.job.get(t.jobId)?.name ?? '',
                (t.projectId ? projectById.get(t.projectId)?.name : '') ?? '',
                t.due,
                t.type,
                (t.createdBy ? L.team.get(t.createdBy)?.name : '') ?? '',
                t.done ? 'yes' : 'no',
              ]),
            ])
          }
        >
          <Upload size={14} />
        </button>
        <EditTools onDownload={icsDownload} />
      </div>
      <div className="table-wrap">
        <table className="grid-table task-table">
          <thead>
            <tr>
              <th className="center w-11">✓</th>
              <th className="min-w-[260px]">Task</th>
              <th className="w-[170px]">Job</th>
              <th className="w-[140px]">With</th>
              <th className="w-[134px]">Due</th>
              <th className="w-[144px]">Type</th>
              <th className="hidden w-[112px] xl:table-cell">Created by</th>
              <th className="center w-[92px]">Assignees</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => {
              const who = L.party.get(t.partyId);
              const job = L.job.get(t.jobId);
              const project = t.projectId ? projectById.get(t.projectId) : undefined;
              const creator = t.createdBy ? L.team.get(t.createdBy) : undefined;
              const mobileMeta = [who?.name, t.jobId ? job?.name : 'Org', t.due ? fmtDate(t.due) : ''].filter(Boolean).join(' · ');
              return (
                <tr key={t.id} className={cn('clickable', t.done && 'done')} onClick={() => setEditing(t)}>
                  <td className="center">
                    <button
                      type="button"
                      className="check-btn"
                      aria-label={t.done ? 'Mark not done' : 'Mark done'}
                      onClick={(e) => {
                        e.stopPropagation();
                        update((d) => setTaskDone(d, t.id, !t.done));
                      }}
                    >
                      {t.done ? <CircleCheck size={15} /> : <Circle size={15} />}
                    </button>
                  </td>
                  <td className="name-cell">
                    <div className="task-meta">
                      {mobileMeta || t.type || 'Task'}
                    </div>
                    <button
                      type="button"
                      className="task-name-btn inline-flex w-full items-start gap-1.5 text-left text-sm font-medium leading-snug text-foreground whitespace-normal break-words transition-colors hover:text-primary"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditing(t);
                      }}
                    >
                      {t.privateFor && <span className="mt-0.5 shrink-0"><PrivateTaskLock /></span>}
                      <TaskLabel task={t} />
                    </button>
                    {project && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <Link
                          to={projectHref(project.id)}
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex max-w-full items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground hover:bg-primary/10 hover:text-primary"
                        >
                          <FolderKanban className="size-3 shrink-0 text-muted-foreground" />
                          <span className="truncate">{project.name}</span>
                        </Link>
                      </div>
                    )}
                  </td>
                  <td className="whitespace-normal break-words">
                    {!t.jobId ? (
                      <span className="rounded-full bg-muted px-2 py-1 text-xs font-medium">Org</span>
                    ) : job ? (
                      <Link className="cyan" to={jobHref(job.id)} onClick={(e) => e.stopPropagation()}>
                        {job.name}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="whitespace-normal break-words">
                    {who ? (
                      <Link className="cyan" to={who.href} onClick={(e) => e.stopPropagation()}>
                        {who.name}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <input
                      className="cell-input"
                      type="date"
                      value={t.due}
                      onChange={(e) => setField(t.id, { due: e.target.value })}
                      aria-label="Due date"
                    />
                  </td>
                  <td>
                    {t.type && <span className="type-pill tint" style={tint(typeColor(allTypes, t.type))}>{t.type}</span>}
                  </td>
                  <td className="hidden xl:table-cell">
                    {creator && (
                      <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" title={`Created by ${creator.name}`}>
                        <Avatar text={creator.initials} color={creator.color} size={20} title={creator.name} />
                        <span className="truncate">{creator.name.split(/\s+/)[0]}</span>
                      </span>
                    )}
                  </td>
                  <td className="center">
                    <span className="assignees">
                      {t.assignees.map((a) => {
                        const m = L.team.get(a);
                        return m ? <Avatar key={a} text={m.initials} color={m.color} size={24} title={m.name} /> : null;
                      })}
                    </span>
                  </td>
                </tr>
              );
            })}
            <tr className="filler">
              <td colSpan={8} />
            </tr>
          </tbody>
        </table>
        {rows.length === 0 && <div className="wt-empty">No tasks here. Use “+ Task” to add one.</div>}
      </div>
      {editing && <TaskForm task={editing} presentation="sheet" onClose={() => setEditing(null)} />}
      {typesOpen && <TypesModal onClose={closeTypes} />}
    </>
  );
}
