// The Schedule tab on a job: interactive Gantt chart (default) and List view,
// with draggable/resizable Gantt bars and drag-and-drop / arrow line-item reordering.
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  ChartNoAxesGantt,
  Check,
  FolderKanban,
  GripVertical,
  List,
  Lock,
  Plus,
  SquareCheck,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useRememberedChoice } from '../../components/DocLayout';
import type { Job } from '../../data';
import { useLookups } from '../../lookups';
import { meOf, todayYmd } from '../../model';
import { useStoreOf } from '../../store';
import { GanttBar } from './GanttBar';
import {
  DAY_MS,
  hasScheduleDates,
  isEditableEntry,
  moveScheduleEntryBy,
  parseYmd,
  reorderScheduleEntries,
  sortScheduleItems,
  timelineBounds,
} from './rules';
import {
  ScheduleEntryForm,
  ScheduleLayerToggles,
  ScheduleTable,
  crewNames,
  itemGanttClass,
  itemLabel,
  itemTitle,
  scheduledProjectItems,
  scheduledTaskItems,
  useScheduleLayerToggles,
  type ScheduleItem,
} from './Schedule';
import type { ScheduleDb, ScheduleEntry } from './types';

const VIEWS = ['gantt', 'list'] as const;

function JobGantt({
  jobName,
  entries,
  zoom,
  onEdit,
  onDatesChange,
  onToggleDone,
  onReorder,
  onMove,
}: {
  jobName: string;
  entries: ScheduleItem[];
  zoom: number;
  onEdit: (entry: ScheduleEntry) => void;
  onDatesChange: (entryId: string, start: string, end: string) => void;
  onToggleDone: (entry: ScheduleEntry) => void;
  onReorder: (fromId: string, toId: string) => void;
  onMove: (entryId: string, delta: -1 | 1) => void;
}) {
  const L = useLookups();
  const go = useNavigate();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const editableIds = entries.filter(isEditableEntry).map((e) => e.id);
  const reorderable = editableIds.length > 1;

  const bounds = timelineBounds(entries, todayYmd(), 45);
  const { from, days, months } = bounds;
  const x = (date: string) => ((parseYmd(date) - from) / DAY_MS) * zoom;
  const w = (a: string, b: string) => Math.max(zoom, ((parseYmd(b) - parseYmd(a)) / DAY_MS + 1) * zoom);
  const todayX = x(todayYmd());

  const dated = entries.filter(hasScheduleDates);
  const overallStart = dated.reduce((min, t) => (!min || t.start < min ? t.start : min), '');
  const overallEnd = dated.reduce((max, t) => (!max || t.end > max ? t.end : max), '');
  const overallPct = entries.length ? Math.round(entries.reduce((s, t) => s + t.progress, 0) / entries.length) : 0;

  if (entries.length === 0) {
    return (
      <div className="table-wrap">
        <div className="wt-empty">No schedule entries yet. Use “+ Schedule Entry” to start this job’s Gantt chart.</div>
      </div>
    );
  }

  return (
    <div className="gantt g-job-gantt" ref={scrollerRef}>
      <div className="g-left">
        <div className="g-row g-headrow">
          <span className="g-grip-col" aria-hidden="true">
            <GripVertical size={12} />
          </span>
          <span className="g-name">SCHEDULED WORK</span>
          <span className="g-pct">%</span>
          <span className="g-done">
            <Check size={12} />
          </span>
        </div>
        <div className="g-row g-overall">
          <span className="g-grip-col" />
          <span className="g-name bold">Overall</span>
          <span className="g-pct">{overallPct}%</span>
          <span className="g-done" />
        </div>
        {entries.map((t) => {
          const editable = isEditableEntry(t);
          const editIdx = editable ? editableIds.indexOf(t.id) : -1;
          const isDragging = dragId === t.id;
          const isOver = overId === t.id && dragId !== null && dragId !== t.id;
          return (
            <div
              key={t.id}
              draggable={editable && reorderable}
              onDragStart={(e) => {
                if (!editable || !reorderable) return;
                setDragId(t.id);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', t.id);
              }}
              onDragOver={(e) => {
                if (!editable || !reorderable || !dragId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (overId !== t.id) setOverId(t.id);
              }}
              onDrop={(e) => {
                if (!editable || !reorderable) return;
                e.preventDefault();
                const fromId = dragId || e.dataTransfer.getData('text/plain');
                setDragId(null);
                setOverId(null);
                if (fromId && fromId !== t.id) onReorder(fromId, t.id);
              }}
              onDragEnd={() => {
                setDragId(null);
                setOverId(null);
              }}
              className={`g-row g-task g-job-row${isDragging ? ' is-row-dragging' : ''}${isOver ? ' g-drop-row' : ''}`}
            >
              <span className="g-grip-col">
                {editable && reorderable ? (
                  <span className="g-grip" title="Drag to reorder" aria-hidden="true">
                    <GripVertical size={13} />
                  </span>
                ) : null}
              </span>
              <button
                type="button"
                className="g-name g-job-name text-left"
                onClick={() => (t.href ? go(t.href) : onEdit(t))}
                title={
                  t.itemKind === 'project'
                    ? `Project · ${crewNames(t, L.team) || 'Unassigned'}`
                    : t.itemKind === 'task'
                      ? `Task${t.privateFor ? ' (Private)' : ''} · ${crewNames(t, L.team) || 'Unassigned'}`
                      : `${t.name} · ${crewNames(t, L.team) || 'Unassigned'}`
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
                  <span className="truncate">{t.name}</span>
                )}
              </button>
              {editable && reorderable && (
                <span className="g-reorder-btns">
                  <button
                    type="button"
                    disabled={editIdx <= 0}
                    onClick={() => onMove(t.id, -1)}
                    aria-label={`Move ${t.name} up`}
                    title="Move up"
                  >
                    <ArrowUp size={12} />
                  </button>
                  <button
                    type="button"
                    disabled={editIdx < 0 || editIdx >= editableIds.length - 1}
                    onClick={() => onMove(t.id, 1)}
                    aria-label={`Move ${t.name} down`}
                    title="Move down"
                  >
                    <ArrowDown size={12} />
                  </button>
                </span>
              )}
              <span className="g-pct">{t.progress}%</span>
              <span className="g-done">
                {editable ? (
                  <input
                    type="checkbox"
                    aria-label={`Mark ${t.name} complete`}
                    checked={t.progress === 100}
                    onChange={() => onToggleDone(t)}
                  />
                ) : t.progress === 100 ? (
                  <Check size={12} />
                ) : null}
              </span>
            </div>
          );
        })}
      </div>

      <div className="g-right">
        <div className="g-canvas" style={{ width: days.length * zoom }}>
          <div className="g-months">
            {months.map((m) => (
              <span key={m.label} style={{ width: m.count * zoom }}>
                {m.label}
              </span>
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

          <div className="g-brow g-overall-b">
            {overallStart && (
              <span
                className="g-jobbar"
                style={{ left: x(overallStart), width: w(overallStart, overallEnd) }}
                title={`${jobName}: ${overallStart} to ${overallEnd}`}
              />
            )}
          </div>

          {entries.map((t) => (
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
                  onClick={() => (t.href ? go(t.href) : onEdit(t))}
                  onDatesChange={onDatesChange}
                />
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function JobSchedule({ job }: { job: Job }) {
  const { db, update } = useStoreOf<ScheduleDb>();
  const [editing, setEditing] = useState<ScheduleEntry | 'new' | null>(null);
  const [view, setView] = useRememberedChoice('bt-job-schedule-view', VIEWS, 'gantt');
  const [zoom, setZoom] = useState(28);
  const layers = useScheduleLayerToggles();
  const me = meOf(db);

  const entries = sortScheduleItems<ScheduleItem>([
    ...db.scheduleEntries.filter((t) => t.jobId === job.id),
    ...(layers.showProjects ? scheduledProjectItems(db, job.id) : []),
    ...(layers.showTasks ? scheduledTaskItems(db, me?.id, job.id) : []),
  ]);

  const updateEntryDates = (entryId: string, start: string, end: string) => {
    update((d) => ({
      ...d,
      scheduleEntries: d.scheduleEntries.map((e) => (e.id === entryId ? { ...e, start, end } : e)),
    }));
  };

  const toggleDone = (entry: ScheduleEntry) => {
    const progress = entry.progress === 100 ? 0 : 100;
    update((d) => ({
      ...d,
      scheduleEntries: d.scheduleEntries.map((e) => (e.id === entry.id ? { ...e, progress } : e)),
    }));
  };

  const handleReorder = (fromId: string, toId: string) => {
    update((d) => ({
      ...d,
      scheduleEntries: reorderScheduleEntries(d.scheduleEntries, job.id, fromId, toId),
    }));
  };

  const handleMove = (entryId: string, delta: -1 | 1) => {
    update((d) => ({
      ...d,
      scheduleEntries: moveScheduleEntryBy(d.scheduleEntries, job.id, entryId, delta),
    }));
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="toolbar j-tab-bar !pb-0">
        <button type="button" className="btn" onClick={() => setEditing('new')}>
          <Plus size={14} /> Schedule Entry
        </button>
        <div className="btn-group" role="group" aria-label="Schedule view">
          <button
            type="button"
            className={`btn${view === 'gantt' ? ' is-on' : ''}`}
            aria-pressed={view === 'gantt'}
            onClick={() => setView('gantt')}
          >
            <ChartNoAxesGantt size={14} /> Gantt
          </button>
          <button
            type="button"
            className={`btn${view === 'list' ? ' is-on' : ''}`}
            aria-pressed={view === 'list'}
            onClick={() => setView('list')}
          >
            <List size={14} /> List
          </button>
        </div>
        <ScheduleLayerToggles {...layers} />
        {view === 'gantt' && (
          <div className="btn-group">
            <button
              type="button"
              className="btn icon-only"
              aria-label="Zoom out"
              title="Zoom out"
              onClick={() => setZoom((z) => Math.max(12, z - 6))}
            >
              <ZoomOut size={14} />
            </button>
            <button
              type="button"
              className="btn icon-only"
              aria-label="Zoom in"
              title="Zoom in"
              onClick={() => setZoom((z) => Math.min(60, z + 6))}
            >
              <ZoomIn size={14} />
            </button>
          </div>
        )}
        <span className="grow" />
        <Link to="/schedule" className="btn">
          See all jobs on the schedule
        </Link>
      </div>

      {view === 'gantt' ? (
        <JobGantt
          jobName={job.name}
          entries={entries}
          zoom={zoom}
          onEdit={setEditing}
          onDatesChange={updateEntryDates}
          onToggleDone={toggleDone}
          onReorder={handleReorder}
          onMove={handleMove}
        />
      ) : (
        <ScheduleTable
          entries={entries}
          onEdit={setEditing}
          onReorder={handleReorder}
          onMove={handleMove}
        />
      )}

      {editing && (
        <ScheduleEntryForm
          entry={editing === 'new' ? undefined : editing}
          presetJobId={job.id}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
