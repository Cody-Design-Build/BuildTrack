import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Plus, Calendar, SquarePen, Eye, ChevronDown, ChevronRight, Search, Maximize, ZoomIn, ZoomOut, Upload, Check, Square, Settings, ChartNoAxesGantt, Link2, Maximize2, Minimize2, FolderKanban, SquareCheck, Lock, GripVertical, ArrowUp, ArrowDown } from 'lucide-react';
import { EditTools } from '../../components/EditTools';
import { useRememberedChoice } from '../../components/DocLayout';
import { PageHeader, Modal } from '../../components/Layout';
import { Field } from '../../components/Forms';
import { useStoreOf } from '../../store';
import { useLookups, type Lookups } from '../../lookups';
import { meOf, todayYmd, uid } from '../../model';
import { jobHref } from '../../urls';
import { usePlugins } from '../registry';
import type { ScheduleEntry, ScheduleDb } from './types';
import { downloadCsv, downloadIcs } from '../../lib/downloads';
import { scheduledProjectItems, scheduledTaskItems, type ScheduleItem } from './items';
import { GanttBar } from './GanttBar';
import {
  DAY_MS,
  hasScheduleDates,
  isEditableEntry,
  nextScheduleSort,
  parseYmd,
  sortScheduleItems,
  timelineBounds,
} from './rules';

export { scheduledProjectItems, scheduledTaskItems, type ScheduleItem } from './items';

const ON_OFF = ['on', 'off'] as const;
const STANDALONE_GROUP_ID = '__standalone__';

export function useScheduleLayerToggles() {
  const plugins = usePlugins();
  const hasProjects = plugins.some((p) => Boolean(p.projectRefs));
  const hasTasks = plugins.some((p) => Boolean(p.taskRefs));
  const [projectsPref, setProjectsPref] = useRememberedChoice('bt-schedule-show-projects', ON_OFF, 'on');
  const [tasksPref, setTasksPref] = useRememberedChoice('bt-schedule-show-tasks', ON_OFF, 'off');
  return {
    hasProjects,
    hasTasks,
    showProjects: hasProjects && projectsPref === 'on',
    showTasks: hasTasks && tasksPref === 'on',
    toggleProjects: () => setProjectsPref(projectsPref === 'on' ? 'off' : 'on'),
    toggleTasks: () => setTasksPref(tasksPref === 'on' ? 'off' : 'on'),
  };
}

export function ScheduleLayerToggles({
  hasProjects,
  hasTasks,
  showProjects,
  showTasks,
  toggleProjects,
  toggleTasks,
}: ReturnType<typeof useScheduleLayerToggles>) {
  if (!hasProjects && !hasTasks) return null;
  return (
    <div className="btn-group" role="group" aria-label="Show on schedule">
      {hasProjects && (
        <button
          type="button"
          className={`btn${showProjects ? ' is-on' : ''}`}
          aria-pressed={showProjects}
          onClick={toggleProjects}
        >
          <FolderKanban size={14} /> Projects
        </button>
      )}
      {hasTasks && (
        <button
          type="button"
          className={`btn${showTasks ? ' is-on' : ''}`}
          aria-pressed={showTasks}
          onClick={toggleTasks}
        >
          <SquareCheck size={14} /> Tasks
        </button>
      )}
    </div>
  );
}

export function itemBarColor(entry: ScheduleItem): string {
  if (entry.itemKind === 'project') return 'var(--c-purple)';
  if (entry.itemKind === 'task') return entry.progress === 100 ? 'var(--c-green)' : 'var(--c-amber)';
  return 'var(--info)';
}

export function itemGanttClass(entry: ScheduleItem): string {
  if (entry.itemKind === 'project') return 'g-bar is-project';
  if (entry.itemKind === 'task') return entry.progress === 100 ? 'g-bar is-task is-done' : 'g-bar is-task';
  return 'g-bar';
}

export function itemLabel(entry: ScheduleItem): string {
  if (entry.itemKind === 'project') return `Project · ${entry.name}`;
  if (entry.itemKind === 'task') return `Task · ${entry.name}`;
  return entry.name;
}

export function itemTitle(entry: ScheduleItem): string {
  if (entry.itemKind === 'project') return `Project: ${entry.name} (${entry.progress}%)`;
  if (entry.itemKind === 'task') {
    const priv = entry.privateFor ? ' (Private)' : '';
    return `Task${priv}: ${entry.name} (${entry.progress === 100 ? 'Done' : 'Open'})`;
  }
  return `${entry.name} (${entry.progress}%)`;
}

export const crewNames = (entry: ScheduleEntry, team: Lookups['team']) =>
  entry.crewIds.map((id) => team.get(id)?.name).filter(Boolean).join(', ');

export function ScheduleTable({
  entries,
  showJob = false,
  onEdit,
  onReorder,
  onMove,
}: {
  entries: ScheduleItem[];
  showJob?: boolean;
  onEdit: (entry: ScheduleEntry) => void;
  onReorder?: (fromId: string, toId: string) => void;
  onMove?: (entryId: string, delta: -1 | 1) => void;
}) {
  const { job, team } = useLookups();
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const editableIds = entries.filter(isEditableEntry).map((e) => e.id);
  const reorderable = Boolean(onReorder || onMove) && editableIds.length > 1;

  return (
    <div className="table-wrap">
      <table className="grid-table j-table" aria-label={showJob ? 'Job and crew schedule' : 'Job schedule'}>
        <thead>
          <tr>
            {reorderable && <th className="w-16" aria-label="Order" />}
            <th>Scheduled work</th>
            {showJob && <th>Job</th>}
            <th>Start</th>
            <th>Finish</th>
            <th>Crew</th>
            <th className="num">Progress</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => {
            const canReorder = reorderable && isEditableEntry(entry);
            const editIdx = canReorder ? editableIds.indexOf(entry.id) : -1;
            const isDragging = dragId === entry.id;
            const isOver = overId === entry.id && dragId !== null && dragId !== entry.id;
            return (
              <tr
                key={entry.id}
                draggable={canReorder && Boolean(onReorder)}
                onDragStart={(e) => {
                  if (!canReorder || !onReorder) return;
                  setDragId(entry.id);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', entry.id);
                }}
                onDragOver={(e) => {
                  if (!canReorder || !onReorder || !dragId) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (overId !== entry.id) setOverId(entry.id);
                }}
                onDrop={(e) => {
                  if (!canReorder || !onReorder) return;
                  e.preventDefault();
                  const from = dragId || e.dataTransfer.getData('text/plain');
                  setDragId(null);
                  setOverId(null);
                  if (from && from !== entry.id) onReorder(from, entry.id);
                }}
                onDragEnd={() => {
                  setDragId(null);
                  setOverId(null);
                }}
                className={isDragging ? 'opacity-50' : isOver ? 'g-drop-row' : undefined}
              >
                {reorderable && (
                  <td className="whitespace-nowrap">
                    {canReorder ? (
                      <div className="inline-flex items-center gap-0.5 text-muted-foreground">
                        {onReorder && (
                          <span className="cursor-grab p-0.5 active:cursor-grabbing" title="Drag to reorder" aria-hidden="true">
                            <GripVertical size={13} />
                          </span>
                        )}
                        {onMove && (
                          <>
                            <button
                              type="button"
                              className="inline-flex size-5 items-center justify-center rounded hover:bg-muted hover:text-foreground disabled:opacity-30"
                              disabled={editIdx <= 0}
                              onClick={() => onMove(entry.id, -1)}
                              aria-label={`Move ${entry.name} up`}
                            >
                              <ArrowUp size={12} />
                            </button>
                            <button
                              type="button"
                              className="inline-flex size-5 items-center justify-center rounded hover:bg-muted hover:text-foreground disabled:opacity-30"
                              disabled={editIdx < 0 || editIdx >= editableIds.length - 1}
                              onClick={() => onMove(entry.id, 1)}
                              aria-label={`Move ${entry.name} down`}
                            >
                              <ArrowDown size={12} />
                            </button>
                          </>
                        )}
                      </div>
                    ) : null}
                  </td>
                )}
                <td>
                  {entry.itemKind === 'project' && entry.href ? (
                    <Link to={entry.href} className="inline-flex items-center gap-1.5 text-left hover:underline">
                      <FolderKanban size={13} className="shrink-0 text-muted-foreground" />
                      <span>{entry.name}</span>
                      <span className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">Project</span>
                    </Link>
                  ) : entry.itemKind === 'task' && entry.href ? (
                    <Link to={entry.href} className="inline-flex items-center gap-1.5 text-left hover:underline">
                      <SquareCheck size={13} className="shrink-0 text-muted-foreground" />
                      {entry.privateFor && <Lock size={12} className="shrink-0 text-muted-foreground" aria-label="Private task" />}
                      <span>{entry.name}</span>
                      <span className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">Task</span>
                    </Link>
                  ) : (
                    <button type="button" className="text-left hover:underline" onClick={() => onEdit(entry)}>{entry.name}</button>
                  )}
                </td>
                {showJob && (
                  <td>
                    {entry.jobId ? (
                      <Link to={jobHref(entry.jobId, 'schedule')}>{job.get(entry.jobId)?.name}</Link>
                    ) : (
                      <span className="text-muted-foreground">Standalone</span>
                    )}
                  </td>
                )}
                <td className="whitespace-nowrap">{entry.start || '—'}</td>
                <td className="whitespace-nowrap">{entry.end || '—'}</td>
                <td>{crewNames(entry, team) || 'Unassigned'}</td>
                <td className="num">
                  <span className="bar-track j-mini"><span className="bar-fill" style={{ width: `${entry.progress}%`, background: itemBarColor(entry) }} /></span> {entry.progress}%
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {entries.length === 0 && <div className="wt-empty">No schedule entries found.</div>}
    </div>
  );
}

export function ScheduleEntryForm({ entry, onClose, presetJobId }: { entry?: ScheduleEntry; onClose: () => void; presetJobId?: string }) {
  const { db, update } = useStoreOf<ScheduleDb>();
  const [jobId, setJobId] = useState(entry?.jobId ?? presetJobId ?? db.jobs[0]?.id ?? '');
  const [name, setName] = useState(entry?.name ?? '');
  const [start, setStart] = useState(entry?.start ?? '2026-11-30');
  const [end, setEnd] = useState(entry?.end ?? '2026-12-04');
  const [progress, setProgress] = useState(String(entry?.progress ?? 0));
  const [crewIds, setCrewIds] = useState(entry?.crewIds ?? []);
  const canSave = !!(name.trim() && start && end && db.jobs.some((job) => job.id === jobId));
  const save = () => {
    if (!canSave) return;
    update((d) => {
      const sort = entry
        ? entry.jobId === jobId
          ? entry.sort
          : nextScheduleSort(d.scheduleEntries, jobId)
        : nextScheduleSort(d.scheduleEntries, jobId);
      const next: ScheduleEntry = {
        id: entry?.id ?? uid('k'),
        jobId,
        name: name.trim(),
        start,
        end: end < start ? start : end,
        crewIds,
        progress: Math.max(0, Math.min(100, Number(progress) || 0)),
        ...(sort !== undefined ? { sort } : {}),
      };
      return {
        ...d,
        scheduleEntries: entry ? d.scheduleEntries.map((item) => (item.id === entry.id ? next : item)) : [...d.scheduleEntries, next],
      };
    });
    onClose();
  };
  return (
    <Modal title={entry ? 'Edit Schedule Entry' : 'New Schedule Entry'} onClose={onClose}>
      <Field label="Scheduled work"><input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
      <Field label="Job">
        <select value={jobId} onChange={(e) => setJobId(e.target.value)}>
          {db.jobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
        </select>
      </Field>
      <div className="field-row">
        <Field label="Start"><input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="Finish"><input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        <Field label="% done"><input inputMode="numeric" value={progress} onChange={(e) => setProgress(e.target.value.replace(/\D/g, ''))} /></Field>
      </div>
      <fieldset className="field">
        <legend className="field-label">Crew</legend>
        <div className="chips">
          {db.team.map((member) => (
            <button
              key={member.id}
              type="button"
              className={`chip${crewIds.includes(member.id) ? ' on' : ''}`}
              aria-pressed={crewIds.includes(member.id)}
              onClick={() => setCrewIds((ids) => ids.includes(member.id) ? ids.filter((id) => id !== member.id) : [...ids, member.id])}
            >
              {member.name}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="row-end">
        {entry && <button type="button" className="btn danger" onClick={() => { update((d) => ({ ...d, scheduleEntries: d.scheduleEntries.filter((t) => t.id !== entry.id) })); onClose(); }}>Delete</button>}
        <span style={{ flex: 1 }} />
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" onClick={save} disabled={!canSave}>Save</button>
      </div>
    </Modal>
  );
}

export default function Schedule() {
  const { db, update } = useStoreOf<ScheduleDb>();
  const L = useLookups();
  const [q, setQ] = useState('');
  const [crewId, setCrewId] = useState('');
  const [mode, setMode] = useState<'timelines' | 'entries'>('timelines');
  const [menu, setMenu] = useState(false);
  const [kindMenu, setKindMenu] = useState(false);
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const go = useNavigate();
  // Opens on the Gantt chart; remembers Gantt or List per browser.
  const [view, setView] = useRememberedChoice('bt-schedule-view', ['gantt', 'list'] as const, 'gantt');
  const list = view === 'list';
  const setList = (on: boolean) => setView(on ? 'list' : 'gantt');
  const [zoom, setZoom] = useState(25);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<ScheduleEntry | null>(null);
  const [creating, setCreating] = useState(false);
  const layers = useScheduleLayerToggles();

  const me = meOf(db);
  const needle = q.trim().toLowerCase();
  const combined: ScheduleItem[] = [
    ...db.scheduleEntries,
    ...(layers.showProjects ? scheduledProjectItems(db) : []),
    ...(layers.showTasks ? scheduledTaskItems(db, me?.id) : []),
  ];
  const entriesByGroup = new Map<string, ScheduleItem[]>();
  for (const entry of combined) {
    if (crewId && !entry.crewIds.includes(crewId)) continue;
    const kindWord = entry.itemKind === 'project' ? 'project' : entry.itemKind === 'task' ? 'task' : '';
    if (entry.jobId) {
      const job = L.job.get(entry.jobId);
      if (!job) continue;
      if (needle && ![job.name, L.customerName(job.id), entry.name, crewNames(entry, L.team), kindWord].some((value) => value.toLowerCase().includes(needle))) continue;
      const entries = entriesByGroup.get(job.id) ?? [];
      entries.push(entry);
      entriesByGroup.set(job.id, entries);
    } else {
      if (needle && !['general', 'standalone', entry.name, crewNames(entry, L.team), kindWord].some((value) => value.toLowerCase().includes(needle))) continue;
      const entries = entriesByGroup.get(STANDALONE_GROUP_ID) ?? [];
      entries.push(entry);
      entriesByGroup.set(STANDALONE_GROUP_ID, entries);
    }
  }
  for (const [gid, entries] of entriesByGroup.entries()) {
    entriesByGroup.set(gid, sortScheduleItems(entries));
  }

  interface ScheduleGroup {
    id: string;
    name: string;
    sub: string;
    jobId?: string;
    entries: ScheduleItem[];
  }
  const groups: ScheduleGroup[] = db.jobs
    .filter((job) => entriesByGroup.has(job.id))
    .map((job) => ({
      id: job.id,
      name: job.name,
      sub: [L.customerName(job.id), job.address].filter(Boolean).join(' / '),
      jobId: job.id,
      entries: entriesByGroup.get(job.id)!,
    }));
  const standaloneEntries = entriesByGroup.get(STANDALONE_GROUP_ID);
  if (standaloneEntries?.length) {
    groups.push({
      id: STANDALONE_GROUP_ID,
      name: 'General / Standalone',
      sub: 'Not linked to a job',
      entries: standaloneEntries,
    });
  }

  const allEntries = groups.flatMap((group) => group.entries);
  const bounds = timelineBounds(allEntries, todayYmd(), 60);
  const from = bounds.from;
  const days = list ? [] : bounds.days;
  const months = list ? [] : bounds.months;
  const x = (date: string) => ((parseYmd(date) - from) / DAY_MS) * zoom;
  const w = (a: string, b: string) => ((parseYmd(b) - parseYmd(a)) / DAY_MS + 1) * zoom;
  const pct = (ts: ScheduleEntry[]) => (ts.length ? Math.round(ts.reduce((s, t) => s + t.progress, 0) / ts.length) : 0);
  const todayX = x(todayYmd());
  const isOpen = (groupId: string) => open[groupId] ?? mode === 'entries';
  const updateEntryDates = (entryId: string, start: string, end: string) => {
    update((d) => ({
      ...d,
      scheduleEntries: d.scheduleEntries.map((e) => (e.id === entryId ? { ...e, start, end } : e)),
    }));
  };
  const setExpansion = (next: typeof mode) => {
    setMode(next);
    setOpen({});
    setMenu(false);
  };
  const calendarDownload = () => downloadIcs('schedule.ics', combined.filter(hasScheduleDates).map((entry) => ({
    title: [entry.jobId ? L.job.get(entry.jobId)?.name : '', entry.name].filter(Boolean).join(': '), date: entry.start, end: entry.end,
  })));
  const exportSchedule = () => {
    const selectedGroups = new Set(groups.filter((group) => sel[group.id]).map((group) => group.id));
    const entries = allEntries.filter((entry) => list || !selectedGroups.size || selectedGroups.has(entry.jobId || STANDALONE_GROUP_ID));
    downloadCsv('schedule.csv', [
      ['Job', 'Scheduled work', 'Start', 'Finish', 'Crew', 'Progress (%)'],
      ...entries.map((entry) => [
        entry.jobId ? (L.job.get(entry.jobId)?.name ?? '') : 'Standalone',
        entry.name,
        entry.start,
        entry.end,
        crewNames(entry, L.team),
        String(entry.progress),
      ]),
    ]);
  };

  return (
    <div className="page fill">
      <PageHeader
        title="Schedule"
        actions={
          <>
            <button type="button" className="btn" onClick={() => setCreating(true)}><Plus size={14} /> Schedule Entry</button>
            <button type="button" className="btn" onClick={calendarDownload}>
              <Calendar size={14} /> Calendar URL
            </button>
          </>
        }
      />
      <div className="toolbar sched-toolbar">
        {!list && <div className="menu-wrap">
          <button type="button" className="btn view-btn wide" onClick={() => setMenu((m) => !m)}>
            <Eye size={14} /> <span className="grow">{mode === 'timelines' ? 'Project Timelines' : 'Expanded Schedule'}</span> <ChevronDown size={14} />
          </button>
          {menu && (
            <div className="dropdown">
              <button type="button" className={mode === 'timelines' ? 'on' : ''} onClick={() => setExpansion('timelines')}>Project Timelines</button>
              <button type="button" className={mode === 'entries' ? 'on' : ''} onClick={() => setExpansion('entries')}>Expanded Schedule</button>
            </div>
          )}
        </div>}
        {!list && <button type="button" className="btn icon-only" aria-label={mode === 'entries' ? 'Collapse all jobs' : 'Open all jobs'} onClick={() => setExpansion(mode === 'entries' ? 'timelines' : 'entries')}>
          <Settings size={14} />
        </button>}
        <div className="menu-wrap">
          <button type="button" className="btn view-btn gantt-btn" onClick={() => setKindMenu((m) => !m)}>
            <ChartNoAxesGantt size={14} /> {list ? 'List' : 'Gantt'} <ChevronDown size={14} />
          </button>
          {kindMenu && (
            <div className="dropdown">
              <button type="button" className={!list ? 'on' : ''} onClick={() => { setList(false); setKindMenu(false); }}>Gantt</button>
              <button type="button" className={list ? 'on' : ''} onClick={() => { setList(true); setKindMenu(false); }}>List</button>
            </div>
          )}
        </div>
        <ScheduleLayerToggles {...layers} />
        <label className="search-box tb-wide">
          <Search size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search schedule" />
        </label>
        <select className="btn min-w-0 max-w-40" aria-label="Filter by crew member" value={crewId} onChange={(e) => setCrewId(e.target.value)}>
          <option value="">All crew</option>
          {db.team.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select>
        <button type="button" className="btn icon-only tb-wide" aria-label="Full screen" title="Full screen" onClick={() => document.documentElement.requestFullscreen?.().catch(() => {})}><Maximize size={14} /></button>
        {!list && <div className="btn-group tb-wide">
          <button type="button" className="btn icon-only" aria-label="Zoom out" title="Zoom out" onClick={() => setZoom((z) => Math.max(8, z - 6))}><ZoomOut size={14} /></button>
          <button type="button" className="btn icon-only" aria-label="Zoom in" title="Zoom in" onClick={() => setZoom((z) => Math.min(60, z + 6))}><ZoomIn size={14} /></button>
        </div>}
        <button
          type="button"
          className="btn icon-only tb-wide"
          aria-label="Export"
          title="Export to spreadsheet"
          onClick={exportSchedule}
        >
          <Upload size={14} />
        </button>
        <EditTools
          onDownload={calendarDownload}
          extra={list ? undefined : [{ label: 'Zoom in', run: () => setZoom((z) => Math.min(60, z + 6)) }, { label: 'Zoom out', run: () => setZoom((z) => Math.max(8, z - 6)) }]}
        />
      </div>

      {list ? <ScheduleTable entries={allEntries} showJob onEdit={setEditing} /> : groups.length === 0 ? (
        <div className="wt-empty">No schedule entries found.</div>
      ) : (
      <div className="gantt">
        <div className="g-left">
          <div className="g-row g-headrow">
            <span className="g-cb"><SquarePen size={12} /></span>
            <span className="g-name">NAME</span>
            <span className="g-pct">%</span>
            <span className="g-done"><Check size={12} /></span>
          </div>
          <div className="g-row g-overall">
            <span className="g-cb">
              <input type="checkbox" aria-label="Select all jobs" checked={groups.length > 0 && groups.every((g) => sel[g.id])} onChange={(e) => setSel(Object.fromEntries(groups.map((g) => [g.id, e.target.checked])))} />
            </span>
            <span className="g-name bold">Overall</span>
            <span className="g-pct">{pct(allEntries)}%</span>
            <span className="g-done"><Square size={12} /></span>
          </div>
          {groups.map((g) => {
            const ts = g.entries;
            const editable = ts.filter((entry) => !entry.itemKind || entry.itemKind === 'entry');
            const expanded = isOpen(g.id);
            return (
              <div key={g.id}>
                <div className="g-row g-job">
                  <span className="g-cb">
                    <input type="checkbox" aria-label={`Select ${g.name}`} checked={!!sel[g.id]} onChange={(e) => setSel((x) => ({ ...x, [g.id]: e.target.checked }))} />
                  </span>
                  <button type="button" className="g-exp" aria-label="Schedule entries" aria-expanded={expanded} onClick={() => setOpen((o) => ({ ...o, [g.id]: !expanded }))}>
                    {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                  <span className="g-name">
                    <b>{g.name}</b>
                    {g.sub && <span className="g-sub">{g.sub}</span>}
                  </span>
                  <span className="g-tools">
                    {g.jobId && <button type="button" title="Open job" aria-label="Open job" onClick={() => go(jobHref(g.jobId!))}><Link2 size={12} /></button>}
                    <button type="button" title="Show schedule entries" aria-label="Show schedule entries" onClick={() => setOpen((o) => ({ ...o, [g.id]: true }))}><Maximize2 size={12} /></button>
                    <button type="button" title="Hide schedule entries" aria-label="Hide schedule entries" onClick={() => setOpen((o) => ({ ...o, [g.id]: false }))}><Minimize2 size={12} /></button>
                  </span>
                  <span className="g-pct">{pct(ts)}%</span>
                  <span className="g-done">
                    <input
                      type="checkbox"
                      aria-label="Mark visible schedule entries complete"
                      disabled={editable.length === 0}
                      checked={editable.length > 0 && editable.every((t) => t.progress === 100)}
                      onChange={(e) => {
                        const ids = new Set(editable.map((entry) => entry.id));
                        const progress = e.target.checked ? 100 : 0;
                        update((d) => ({ ...d, scheduleEntries: d.scheduleEntries.map((entry) => ids.has(entry.id) ? { ...entry, progress } : entry) }));
                      }}
                    />
                  </span>
                </div>
                {expanded &&
                  ts.map((t) => (
                    <div className="g-row g-task" key={t.id}>
                      <span className="g-cb" />
                      <button
                        type="button"
                        className="g-name task text-left"
                        onClick={() => (t.href ? go(t.href) : setEditing(t))}
                        title={
                          t.itemKind === 'project'
                            ? `Project · ${crewNames(t, L.team) || 'Unassigned'}`
                            : t.itemKind === 'task'
                              ? `Task${t.privateFor ? ' (Private)' : ''} · ${crewNames(t, L.team) || 'Unassigned'}`
                              : crewNames(t, L.team) || 'Unassigned'
                        }
                      >
                        {t.itemKind === 'project' ? (
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            <FolderKanban size={12} className="shrink-0 text-muted-foreground" />
                            <span className="truncate">{t.name}</span>
                            <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] font-medium text-muted-foreground">Project</span>
                          </span>
                        ) : t.itemKind === 'task' ? (
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            <SquareCheck size={12} className="shrink-0 text-muted-foreground" />
                            {t.privateFor && <Lock size={11} className="shrink-0 text-muted-foreground" aria-label="Private task" />}
                            <span className="truncate">{t.name}</span>
                            <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] font-medium text-muted-foreground">Task</span>
                          </span>
                        ) : (
                          t.name
                        )}
                      </button>
                      <span className="g-pct">{t.progress}%</span>
                      <span className="g-done">{t.progress === 100 ? <Check size={12} /> : null}</span>
                    </div>
                  ))}
              </div>
            );
          })}
        </div>
        <div className="g-right">
          <div className="g-canvas" style={{ width: days.length * zoom }}>
            <div className="g-months">
              {months.map((m) => (
                <span key={m.label} style={{ width: m.count * zoom }}>{m.label}</span>
              ))}
            </div>
            <div className="g-days">
              {days.map((d) => (
                <span key={d.getTime()} style={{ width: zoom }} className={d.getUTCDay() === 0 ? 'week' : ''}>
                  <b>{zoom >= 18 ? d.getUTCDate() : ''}</b>
                  {zoom >= 18 ? 'SMTWTFS'[d.getUTCDay()] : ''}
                </span>
              ))}
            </div>
            <div className="g-lines">
              {days.map((d, i) => (
                <span key={i} style={{ left: i * zoom }} className={d.getUTCDay() === 0 ? 'week' : ''} />
              ))}
              {todayX >= 0 && todayX < days.length * zoom && <span className="g-today" style={{ left: todayX }} />}
            </div>
            {groups.map((g) => {
              const ts = g.entries;
              const scheduled = ts.filter(hasScheduleDates);
              const s = scheduled.reduce((min, t) => (!min || t.start < min ? t.start : min), '');
              const e = scheduled.reduce((max, t) => (!max || t.end > max ? t.end : max), '');
              return (
                <div key={g.id}>
                  <div className="g-brow g-job-b">
                    {s && <span className="g-jobbar" style={{ left: x(s), width: w(s, e) }} title={g.name} />}
                  </div>
                  {isOpen(g.id) &&
                    ts.map((t) => (
                      <div className="g-brow g-task-b" key={t.id}>
                        {hasScheduleDates(t) && (
                          <GanttBar
                            entry={t}
                            from={from}
                            zoom={zoom}
                            className={itemGanttClass(t)}
                            label={itemLabel(t)}
                            title={itemTitle(t)}
                            editable={isEditableEntry(t)}
                            onClick={() => (t.href ? go(t.href) : setEditing(t))}
                            onDatesChange={updateEntryDates}
                          />
                        )}
                      </div>
                    ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      )}
      {creating && <ScheduleEntryForm onClose={() => setCreating(false)} />}
      {editing && <ScheduleEntryForm entry={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
