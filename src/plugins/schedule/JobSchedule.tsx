// The Schedule tab on a job: interactive Gantt chart (default) and List view,
// with collapsible phase groups + above-bar group progress, hover drag-to-link dependencies,
// Free/Push/Shift global drag switch, always-right bar labels, and clear purpose-grouped toolbar.
import { useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ChartNoAxesGantt,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FolderKanban,
  GripVertical,
  Link2,
  List,
  Lock,
  Plus,
  Redo2,
  SquareCheck,
  Undo2,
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
  DependencyArrowsSvg,
  DragDependencySwitch,
  LinkDragHint,
  SelectedEdgePopover,
  sameEdge,
  useChartLinkDrag,
  useDragDependencyMode,
  type BarGeometry,
  type DependencyEdge,
} from './ScheduleDeps';
import {
  DAY_MS,
  addScheduleDependency,
  applyDragCascadeToEntries,
  buildJobScheduleSections,
  cleanGroupName,
  computeDragCascade,
  hasScheduleDates,
  isEditableEntry,
  moveScheduleEntryBy,
  parseYmd,
  removeScheduleDependency,
  reorderScheduleEntries,
  scheduleBarColorSlot,
  sortScheduleItems,
  timelineBounds,
  type BarDragMode,
  type DragDependencyMode,
  type ScheduleGroupSection,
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

type RenderedRow =
  | { kind: 'group'; section: ScheduleGroupSection }
  | { kind: 'item'; item: ScheduleItem; section: ScheduleGroupSection };

function readCollapsedMap(jobId: string): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(`bt-schedule-collapsed:${jobId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeCollapsedMap(jobId: string, map: Record<string, boolean>) {
  try {
    window.localStorage.setItem(`bt-schedule-collapsed:${jobId}`, JSON.stringify(map));
  } catch {
    // ignore private browsing / quota errors
  }
}

function JobGantt({
  jobId,
  jobName,
  entries,
  allScheduleEntries,
  zoom,
  depMode,
  collapsed,
  onToggleSection,
  onEdit,
  onAddInGroup,
  onDragCommit,
  onLinkCommit,
  onRemoveEdge,
  onToggleDone,
  onReorder,
  onMove,
}: {
  jobId: string;
  jobName: string;
  entries: ScheduleItem[];
  allScheduleEntries: readonly ScheduleEntry[];
  zoom: number;
  depMode: DragDependencyMode;
  collapsed: Record<string, boolean>;
  onToggleSection: (key: string) => void;
  onEdit: (entry: ScheduleEntry) => void;
  onAddInGroup: (groupName: string) => void;
  onDragCommit: (entryId: string, mode: BarDragMode, deltaDays: number) => void;
  onLinkCommit: (predecessorId: string, successorId: string) => void;
  onRemoveEdge: (edge: DependencyEdge) => void;
  onToggleDone: (entry: ScheduleEntry) => void;
  onReorder: (fromId: string, toId: string) => void;
  onMove: (entryId: string, delta: -1 | 1) => void;
}) {
  const L = useLookups();
  const go = useNavigate();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [dragRowId, setDragRowId] = useState<string | null>(null);
  const [overRowId, setOverRowId] = useState<string | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    entryId: string;
    mode: BarDragMode;
    deltaDays: number;
  } | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<DependencyEdge | null>(null);

  const today = todayYmd();
  const editableEntries = useMemo(() => entries.filter(isEditableEntry), [entries]);
  const reorderable = editableEntries.length > 1;
  const entryNameById = useMemo(() => new Map(entries.map((e) => [e.id, e.name] as const)), [entries]);

  const { linkDrag, startLinkDrag, linkStateFor } = useChartLinkDrag({
    canvasRef,
    allEntries: allScheduleEntries,
    onLinkCommit,
  });

  const dragOverrides = useMemo(() => {
    if (!dragPreview) return undefined;
    return computeDragCascade(editableEntries, dragPreview.entryId, dragPreview.mode, dragPreview.deltaDays, depMode);
  }, [editableEntries, dragPreview, depMode]);

  const sections = useMemo(() => buildJobScheduleSections(entries, dragOverrides), [entries, dragOverrides]);

  const renderedRows = useMemo<RenderedRow[]>(() => {
    const out: RenderedRow[] = [];
    for (const section of sections) {
      if (section.grouped) {
        out.push({ kind: 'group', section });
        if (collapsed[section.key]) continue;
      }
      for (const item of section.items) {
        out.push({ kind: 'item', item, section });
      }
    }
    return out;
  }, [sections, collapsed]);

  // Keep timeline bounds steady while dragging so the viewport doesn't jitter horizontally
  const bounds = useMemo(() => timelineBounds(entries, today, 45), [entries, today]);
  const { from, days, months } = bounds;
  const x = (date: string) => ((parseYmd(date) - from) / DAY_MS) * zoom;
  const w = (a: string, b: string) => Math.max(zoom, ((parseYmd(b) - parseYmd(a)) / DAY_MS + 1) * zoom);
  const todayX = x(today);

  const dated = entries.map((t) => dragOverrides?.get(t.id) ?? t).filter(hasScheduleDates);
  const overallStart = dated.reduce((min, t) => (!min || t.start < min ? t.start : min), '');
  const overallEnd = dated.reduce((max, t) => (!max || t.end > max ? t.end : max), '');
  const overallPct = entries.length ? Math.round(entries.reduce((s, t) => s + t.progress, 0) / entries.length) : 0;

  // Map visible bars to exact canvas coordinates for SVG dependency connectors
  const { barPositions, edges, activeIds, linkedNeighborIds, canvasHeight } = useMemo(() => {
    const pos = new Map<string, BarGeometry>();
    const edgeList: DependencyEdge[] = [];
    // .g-months (32) + .g-days (32) + .g-overall-b (36) = 100px before renderedRows[0]
    const baseTop = 100;
    const rowH = 36;
    for (let i = 0; i < renderedRows.length; i++) {
      const row = renderedRows[i];
      if (row.kind !== 'item') continue;
      const dates = dragOverrides?.get(row.item.id) ?? row.item;
      if (hasScheduleDates(dates)) {
        const left = ((parseYmd(dates.start) - from) / DAY_MS) * zoom;
        const width = Math.max(zoom, ((parseYmd(dates.end) - parseYmd(dates.start)) / DAY_MS + 1) * zoom);
        pos.set(row.item.id, { id: row.item.id, left, right: left + width, centerY: baseTop + i * rowH + rowH / 2 });
      }
    }
    for (const item of editableEntries) {
      for (const pred of item.dependsOn ?? []) {
        edgeList.push({ fromId: pred, toId: item.id });
      }
    }

    const active = new Set<string>();
    const neighbors = new Set<string>();
    if (dragOverrides) {
      for (const id of dragOverrides.keys()) active.add(id);
    } else if (hoveredId && !linkDrag) {
      active.add(hoveredId);
      for (const edge of edgeList) {
        if (edge.fromId === hoveredId) neighbors.add(edge.toId);
        if (edge.toId === hoveredId) neighbors.add(edge.fromId);
      }
    }
    return {
      barPositions: pos,
      edges: edgeList,
      activeIds: active,
      linkedNeighborIds: neighbors,
      canvasHeight: baseTop + renderedRows.length * rowH,
    };
  }, [renderedRows, editableEntries, dragOverrides, from, zoom, hoveredId, linkDrag]);

  if (entries.length === 0) {
    return (
      <div className="table-wrap">
        <div className="wt-empty">No schedule entries yet. Use “+ Schedule Entry” to start this job’s Gantt chart.</div>
      </div>
    );
  }

  return (
    <div className={`gantt g-job-gantt${linkDrag ? ' is-linking' : ''}`} ref={scrollerRef}>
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
        {renderedRows.map((row) => {
          if (row.kind === 'group') {
            const { section } = row;
            const isCollapsed = Boolean(collapsed[section.key]);
            const isNamedGroup = section.key.startsWith('group:');
            return (
              <div className="g-row g-group-row" key={section.key} data-group-key={section.key}>
                <span className="g-grip-col">
                  <button
                    type="button"
                    className="g-group-toggle"
                    aria-expanded={!isCollapsed}
                    aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} ${section.name} group`}
                    onClick={() => onToggleSection(section.key)}
                  >
                    {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                  </button>
                </span>
                <button
                  type="button"
                  className="g-name g-group-name text-left"
                  onClick={() => onToggleSection(section.key)}
                >
                  <span className="g-dot shrink-0" style={{ background: `var(--c-${section.colorSlot})` }} />
                  <span className="truncate font-semibold">{section.name}</span>
                  <span className="g-group-count">{section.items.length}</span>
                </button>
                {isNamedGroup && (
                  <span className="g-group-actions">
                    <button
                      type="button"
                      className="g-group-add"
                      aria-label={`Add entry to ${section.name}`}
                      title={`Add entry to ${section.name}`}
                      onClick={() => onAddInGroup(section.name)}
                    >
                      <Plus size={12} />
                    </button>
                  </span>
                )}
                <span className="g-pct">{section.progress}%</span>
                <span className="g-done">{section.progress === 100 ? <Check size={12} /> : null}</span>
              </div>
            );
          }

          const { item: t, section } = row;
          const editable = isEditableEntry(t);
          const scopeIds = section.grouped
            ? section.items.filter(isEditableEntry).map((e) => e.id)
            : editableEntries.map((e) => e.id);
          const editIdx = editable ? scopeIds.indexOf(t.id) : -1;
          const isDragging = dragRowId === t.id;
          const isOver = overRowId === t.id && dragRowId !== null && dragRowId !== t.id;
          const colorSlot = scheduleBarColorSlot(t, today, section.grouped ? section.colorSlot : undefined);

          return (
            <div
              key={t.id}
              draggable={editable && reorderable}
              onDragStart={(e) => {
                if (!editable || !reorderable) return;
                setDragRowId(t.id);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', t.id);
              }}
              onDragOver={(e) => {
                if (!editable || !reorderable || !dragRowId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (overRowId !== t.id) setOverRowId(t.id);
              }}
              onDrop={(e) => {
                if (!editable || !reorderable) return;
                e.preventDefault();
                const fromId = dragRowId || e.dataTransfer.getData('text/plain');
                setDragRowId(null);
                setOverRowId(null);
                if (fromId && fromId !== t.id) onReorder(fromId, t.id);
              }}
              onDragEnd={() => {
                setDragRowId(null);
                setOverRowId(null);
              }}
              className={`g-row g-task g-job-row${section.grouped ? ' is-in-group' : ''}${isDragging ? ' is-row-dragging' : ''}${isOver ? ' g-drop-row' : ''}`}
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
                      : `${itemTitle(t, today)} · ${crewNames(t, L.team) || 'Unassigned'}`
                }
              >
                {t.itemKind === 'project' ? (
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <FolderKanban size={12} className="shrink-0 text-muted-foreground" />
                    <span className="truncate">{t.name}</span>
                    <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] font-medium text-muted-foreground">
                      Project
                    </span>
                  </span>
                ) : t.itemKind === 'task' ? (
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <SquareCheck size={12} className="shrink-0 text-muted-foreground" />
                    {t.privateFor && <Lock size={11} className="shrink-0 text-muted-foreground" aria-label="Private task" />}
                    <span className="truncate">{t.name}</span>
                    <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] font-medium text-muted-foreground">
                      Task
                    </span>
                  </span>
                ) : (
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <span className="g-dot shrink-0" style={{ background: `var(--c-${colorSlot})` }} />
                    <span className="truncate">{t.name}</span>
                    {t.dependsOn && t.dependsOn.length > 0 && (
                      <Link2 size={10} className="shrink-0 text-muted-foreground" aria-label="Has dependencies" />
                    )}
                  </span>
                )}
              </button>
              {editable && scopeIds.length > 1 && (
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
                    disabled={editIdx < 0 || editIdx >= scopeIds.length - 1}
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
        <div className="g-canvas" ref={canvasRef} style={{ width: days.length * zoom }}>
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
          <DependencyArrowsSvg
            edges={edges}
            positions={barPositions}
            width={days.length * zoom}
            height={canvasHeight}
            depMode={depMode}
            activeIds={activeIds}
            selectedEdge={selectedEdge}
            onSelectEdge={(edge) => setSelectedEdge((cur) => (sameEdge(cur, edge) ? null : edge))}
            entryNameById={entryNameById}
            linkDrag={linkDrag}
            markerPrefix={`job-${jobId}`}
          />
          <SelectedEdgePopover
            edge={selectedEdge && edges.some((e) => sameEdge(e, selectedEdge)) ? selectedEdge : null}
            positions={barPositions}
            entryNameById={entryNameById}
            onRemove={(edge) => {
              onRemoveEdge(edge);
              setSelectedEdge(null);
            }}
            onClear={() => setSelectedEdge(null)}
          />
          <LinkDragHint linkDrag={linkDrag} entryNameById={entryNameById} />

          <div className="g-brow g-overall-b">
            {overallStart && (
              <span
                className="g-jobbar"
                style={{ left: x(overallStart), width: w(overallStart, overallEnd) }}
                title={`${jobName}: ${overallStart} to ${overallEnd} (${overallPct}%)`}
              >
                <span className="g-jobbar-fill" style={{ width: `${overallPct}%` }} />
              </span>
            )}
          </div>

          {renderedRows.map((row) => {
            if (row.kind === 'group') {
              const { section } = row;
              const groupSummaryStyle = {
                left: section.start ? x(section.start) : 0,
                width: section.start && section.end ? w(section.start, section.end) : 0,
                '--bar-c': `var(--c-${section.colorSlot})`,
              } as CSSProperties;
              return (
                <div className="g-brow g-group-b" key={section.key} data-group-summary={section.key}>
                  {section.start && section.end && (
                    <div
                      className="g-group-summary"
                      style={groupSummaryStyle}
                      title={`${section.name}: ${section.start} to ${section.end} (${section.progress}% complete)`}
                    >
                      <span className="g-group-summary-label">
                        <span>{section.name}</span>
                        {section.progress > 0 && <span className="g-group-summary-pct">{section.progress}%</span>}
                      </span>
                      <span className="g-group-bar">
                        <span className="g-group-bar-fill" style={{ width: `${section.progress}%` }} />
                      </span>
                    </div>
                  )}
                </div>
              );
            }

            const { item: t, section } = row;
            const editable = isEditableEntry(t);
            const colorSlot = scheduleBarColorSlot(t, today, section.grouped ? section.colorSlot : undefined);
            const override = dragOverrides?.get(t.id);
            return (
              <div className="g-brow g-task-b" key={t.id}>
                {hasScheduleDates(t) && (
                  <GanttBar
                    entry={t}
                    from={from}
                    zoom={zoom}
                    className={itemGanttClass(t, today)}
                    colorSlot={colorSlot}
                    label={itemLabel(t)}
                    title={itemTitle(t, today)}
                    editable={editable}
                    overrideDates={override}
                    isCascading={Boolean(override && dragPreview?.entryId !== t.id)}
                    isLinkedHighlight={linkedNeighborIds.has(t.id)}
                    linkState={linkStateFor(t.id, editable)}
                    onClick={() => (t.href ? go(t.href) : onEdit(t))}
                    onDragPreview={(entryId, mode, deltaDays) => setDragPreview({ entryId, mode, deltaDays })}
                    onDragCommit={onDragCommit}
                    onDragEnd={() => setDragPreview(null)}
                    onLinkStart={editable ? startLinkDrag : undefined}
                    onHoverChange={setHoveredId}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function JobSchedule({ job }: { job: Job }) {
  const { db, update, undo, redo, canUndo, canRedo, undoLabel, redoLabel } = useStoreOf<ScheduleDb>();
  const [editing, setEditing] = useState<ScheduleEntry | { mode: 'new'; group?: string } | null>(null);
  const [view, setView] = useRememberedChoice('bt-job-schedule-view', VIEWS, 'gantt');
  const [depMode, setDepMode] = useDragDependencyMode();
  const [zoom, setZoom] = useState(28);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => readCollapsedMap(job.id));
  const layers = useScheduleLayerToggles();
  const me = meOf(db);

  const entries = sortScheduleItems<ScheduleItem>([
    ...db.scheduleEntries.filter((t) => t.jobId === job.id),
    ...(layers.showProjects ? scheduledProjectItems(db, job.id) : []),
    ...(layers.showTasks ? scheduledTaskItems(db, me?.id, job.id) : []),
  ]);

  const sections = useMemo(() => buildJobScheduleSections(entries), [entries]);
  const hasGroups = sections.some((s) => s.grouped);
  const allCollapsed = hasGroups && sections.every((s) => !s.grouped || Boolean(collapsed[s.key]));

  const toggleSection = (key: string) => {
    setCollapsed((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      writeCollapsedMap(job.id, next);
      return next;
    });
  };

  const toggleAllGroups = () => {
    const next: Record<string, boolean> = {};
    if (!allCollapsed) {
      for (const s of sections) {
        if (s.grouped) next[s.key] = true;
      }
    }
    setCollapsed(next);
    writeCollapsedMap(job.id, next);
  };

  const handleDragCommit = (entryId: string, mode: BarDragMode, deltaDays: number) => {
    const entry = db.scheduleEntries.find((e) => e.id === entryId);
    const jobOnly = db.scheduleEntries.filter((e) => e.jobId === job.id);
    const cascaded = computeDragCascade(jobOnly, entryId, mode, deltaDays, depMode);
    const linkedCount = Math.max(0, cascaded.size - 1);
    const verb = mode === 'move' ? 'Moved' : 'Resized';
    const deltaTag = deltaDays > 0 ? `+${deltaDays}d` : `${deltaDays}d`;
    const suffix = linkedCount > 0 ? ` (+${linkedCount} linked)` : '';
    const label = `${verb} ${entry?.name ?? 'schedule entry'} (${deltaTag})${suffix}`;
    update(
      (d) => ({
        ...d,
        scheduleEntries: applyDragCascadeToEntries(d.scheduleEntries, job.id, entryId, mode, deltaDays, depMode),
      }),
      { label, toast: true },
    );
  };

  const handleLinkCommit = (predecessorId: string, successorId: string) => {
    const pred = db.scheduleEntries.find((e) => e.id === predecessorId);
    const succ = db.scheduleEntries.find((e) => e.id === successorId);
    const label = `Linked ${succ?.name ?? 'entry'} after ${pred?.name ?? 'entry'}`;
    update(
      (d) => ({
        ...d,
        scheduleEntries: addScheduleDependency(d.scheduleEntries, predecessorId, successorId),
      }),
      { label, toast: true },
    );
  };

  const handleRemoveEdge = (edge: DependencyEdge) => {
    const pred = db.scheduleEntries.find((e) => e.id === edge.fromId);
    const succ = db.scheduleEntries.find((e) => e.id === edge.toId);
    const label = `Removed link: ${succ?.name ?? 'entry'} after ${pred?.name ?? 'entry'}`;
    update(
      (d) => ({
        ...d,
        scheduleEntries: removeScheduleDependency(d.scheduleEntries, edge.fromId, edge.toId),
      }),
      { label, toast: true },
    );
  };

  const toggleDone = (entry: ScheduleEntry) => {
    const progress = entry.progress === 100 ? 0 : 100;
    update(
      (d) => ({
        ...d,
        scheduleEntries: d.scheduleEntries.map((e) => (e.id === entry.id ? { ...e, progress } : e)),
      }),
      { label: progress === 100 ? `Marked ${entry.name} complete` : `Reopened ${entry.name}`, toast: true },
    );
  };

  const handleReorder = (fromId: string, toId: string) => {
    const moved = db.scheduleEntries.find((e) => e.id === fromId);
    update(
      (d) => ({
        ...d,
        scheduleEntries: reorderScheduleEntries(d.scheduleEntries, job.id, fromId, toId),
      }),
      { label: `Reordered ${moved?.name ?? 'schedule'}`, toast: true },
    );
  };

  const handleMove = (entryId: string, delta: -1 | 1) => {
    const moved = db.scheduleEntries.find((e) => e.id === entryId);
    update(
      (d) => ({
        ...d,
        scheduleEntries: moveScheduleEntryBy(d.scheduleEntries, job.id, entryId, delta),
      }),
      { label: `Reordered ${moved?.name ?? 'schedule'}`, toast: true },
    );
  };

  const hasAnyGroupedName = entries.some((e) => isEditableEntry(e) && cleanGroupName(e.group) !== '');
  const undoTitle = undoLabel ? `Undo: ${undoLabel} (Ctrl+Z)` : 'Undo (Ctrl+Z)';
  const redoTitle = redoLabel ? `Redo: ${redoLabel} (Ctrl+Shift+Z)` : 'Redo (Ctrl+Shift+Z)';

  return (
    <div className="flex flex-col gap-3">
      <div className="sched-toolbar-bar j-tab-bar" role="toolbar" aria-label="Job schedule controls">
        <button type="button" className="btn primary" onClick={() => setEditing({ mode: 'new' })}>
          <Plus size={14} /> Schedule Entry
        </button>

        <span className="sched-bar-sep" aria-hidden="true" />

        <div className="sched-ctrl-group">
          <span className="sched-ctrl-label" id="job-sched-view-label">
            View
          </span>
          <div className="sched-seg" role="group" aria-labelledby="job-sched-view-label">
            <button
              type="button"
              className={`sched-seg-btn${view === 'gantt' ? ' is-on' : ''}`}
              aria-pressed={view === 'gantt'}
              onClick={() => setView('gantt')}
            >
              <ChartNoAxesGantt size={13} /> Gantt
            </button>
            <button
              type="button"
              className={`sched-seg-btn${view === 'list' ? ' is-on' : ''}`}
              aria-pressed={view === 'list'}
              onClick={() => setView('list')}
            >
              <List size={13} /> List
            </button>
          </div>
        </div>

        {view === 'gantt' && <DragDependencySwitch mode={depMode} onChange={setDepMode} />}

        {(layers.hasProjects || layers.hasTasks) && (
          <>
            <span className="sched-bar-sep" aria-hidden="true" />
            <ScheduleLayerToggles {...layers} />
          </>
        )}

        <div className="sched-utils">
          <div className="btn-group sched-undo-group" role="group" aria-label="Undo and redo">
            <button
              type="button"
              className="btn icon-only"
              aria-label="Undo"
              title={undoTitle}
              disabled={!canUndo}
              onClick={undo}
            >
              <Undo2 size={14} />
            </button>
            <button
              type="button"
              className="btn icon-only"
              aria-label="Redo"
              title={redoTitle}
              disabled={!canRedo}
              onClick={redo}
            >
              <Redo2 size={14} />
            </button>
          </div>
          {view === 'gantt' && hasAnyGroupedName && (
            <button
              type="button"
              className="btn sched-util-btn"
              onClick={toggleAllGroups}
              title={allCollapsed ? 'Expand all groups' : 'Collapse all groups'}
            >
              {allCollapsed ? <ChevronsUpDown size={13} /> : <ChevronsDownUp size={13} />}
              {allCollapsed ? 'Expand groups' : 'Collapse groups'}
            </button>
          )}
          {view === 'gantt' && (
            <div className="btn-group sched-zoom-group" role="group" aria-label="Timeline zoom">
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
          <Link to="/schedule" className="sched-all-link" title="Open the company-wide schedule across all jobs">
            All jobs <ArrowUpRight size={13} />
          </Link>
        </div>
      </div>

      {view === 'gantt' ? (
        <JobGantt
          jobId={job.id}
          jobName={job.name}
          entries={entries}
          allScheduleEntries={db.scheduleEntries}
          zoom={zoom}
          depMode={depMode}
          collapsed={collapsed}
          onToggleSection={toggleSection}
          onEdit={(entry) => setEditing(entry)}
          onAddInGroup={(groupName) => setEditing({ mode: 'new', group: groupName })}
          onDragCommit={handleDragCommit}
          onLinkCommit={handleLinkCommit}
          onRemoveEdge={handleRemoveEdge}
          onToggleDone={toggleDone}
          onReorder={handleReorder}
          onMove={handleMove}
        />
      ) : (
        <ScheduleTable entries={entries} onEdit={(entry) => setEditing(entry)} onReorder={handleReorder} onMove={handleMove} />
      )}

      {editing && (
        <ScheduleEntryForm
          entry={'mode' in editing ? undefined : editing}
          presetJobId={job.id}
          presetGroup={'mode' in editing ? editing.group : undefined}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
