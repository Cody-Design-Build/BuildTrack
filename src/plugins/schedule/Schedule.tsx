import { useViewSearch } from '@/components/PageEvidence';
import { useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Plus,
  Calendar,
  SquarePen,
  Eye,
  ChevronDown,
  ChevronRight,
  Search,
  Maximize,
  ZoomIn,
  ZoomOut,
  Upload,
  Check,
  Square,
  ChartNoAxesGantt,
  Link2,
  List,
  Maximize2,
  Minimize2,
  FolderKanban,
  SquareCheck,
  Lock,
  GripVertical,
  ArrowUp,
  ArrowDown,
  ChevronsUpDown,
  Trash2,
} from 'lucide-react';
import type { Slot } from '../../colors';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { EditTools } from '../../components/EditTools';
import { JobPicker } from '../../components/JobPicker';
import { useRememberedChoice } from '../../components/DocLayout';
import { PageHeader, Modal } from '../../components/Layout';
import { Field } from '../../components/Forms';
import { useStoreOf } from '../../store';
import { useLookups, type Lookups } from '../../lookups';
import { isJobActive, isJobOpen } from '../../jobs';
import { fmtDate, meOf, todayYmd, uid } from '../../model';
import { jobHref } from '../../urls';
import { usePlugins, useSlot } from '../registry';
import type { ScheduleEntry, ScheduleDb } from './types';
import { downloadCsv, downloadIcs } from '../../lib/downloads';
import { scheduledProjectItems, scheduledTaskItems, type ScheduleItem } from './items';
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
  jobScheduleGroupNames,
  nextScheduleSort,
  parseYmd,
  removeScheduleDependency,
  removeScheduleEntry,
  sanitizeDependencies,
  scheduleBarColorSlot,
  scheduleBarState,
  shiftYmd,
  sortScheduleItems,
  timelineBounds,
  wouldCreateDependencyCycle,
  type BarDragMode,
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
    <div className="sched-ctrl-group">
      <span className="sched-ctrl-label" id="sched-show-layers-label">
        Show
      </span>
      <div className="sched-layers" role="group" aria-labelledby="sched-show-layers-label">
        {hasProjects && (
          <button
            type="button"
            className={`sched-layer-chip${showProjects ? ' is-on' : ''}`}
            aria-pressed={showProjects}
            title="Show or hide dated Projects on the timeline"
            onClick={toggleProjects}
          >
            <span className="sched-layer-check" aria-hidden="true">
              {showProjects && <Check size={10} strokeWidth={3} />}
            </span>
            <FolderKanban size={12} /> Projects
          </button>
        )}
        {hasTasks && (
          <button
            type="button"
            className={`sched-layer-chip${showTasks ? ' is-on' : ''}`}
            aria-pressed={showTasks}
            title="Show or hide dated Tasks on the timeline"
            onClick={toggleTasks}
          >
            <span className="sched-layer-check" aria-hidden="true">
              {showTasks && <Check size={10} strokeWidth={3} />}
            </span>
            <SquareCheck size={12} /> Tasks
          </button>
        )}
      </div>
    </div>
  );
}

export function itemBarColor(entry: ScheduleItem, today = todayYmd(), groupSlot?: Slot): string {
  return `var(--c-${scheduleBarColorSlot(entry, today, groupSlot)})`;
}

export function itemGanttClass(entry: ScheduleItem, today = todayYmd()): string {
  const state = scheduleBarState(entry, today);
  if (state === 'project') return 'g-bar is-project';
  if (state === 'task-done') return 'g-bar is-task is-done';
  if (state === 'task-open') return 'g-bar is-task';
  if (state === 'done') return 'g-bar is-done';
  if (state === 'late') return 'g-bar is-late';
  return 'g-bar';
}

export function itemLabel(entry: ScheduleItem): string {
  if (entry.itemKind === 'project') return `Project · ${entry.name}`;
  if (entry.itemKind === 'task') return `Task · ${entry.name}`;
  return entry.name;
}

export function itemTitle(entry: ScheduleItem, today = todayYmd()): string {
  if (entry.itemKind === 'project') return `Project: ${entry.name} (${entry.progress}%)`;
  if (entry.itemKind === 'task') {
    const priv = entry.privateFor ? ' (Private)' : '';
    return `Task${priv}: ${entry.name} (${entry.progress === 100 ? 'Done' : 'Open'})`;
  }
  const state = scheduleBarState(entry, today);
  const tag = state === 'done' ? 'Done' : state === 'late' ? 'Late' : `${entry.progress}%`;
  const groupTag = cleanGroupName(entry.group) ? ` · ${cleanGroupName(entry.group)}` : '';
  return `${entry.name}${groupTag} (${tag})`;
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
  const today = todayYmd();

  const entryById = useMemo(() => new Map(entries.map((e) => [e.id, e] as const)), [entries]);
  const groupColorByKey = useMemo(() => {
    const map = new Map<string, Slot>();
    const byJob = new Map<string, ScheduleItem[]>();
    for (const item of entries) {
      const list = byJob.get(item.jobId || '__none__') ?? [];
      list.push(item);
      byJob.set(item.jobId || '__none__', list);
    }
    for (const [jid, list] of byJob.entries()) {
      for (const sec of buildJobScheduleSections(list)) {
        if (sec.grouped && sec.key.startsWith('group:')) {
          map.set(`${jid}:${sec.name}`, sec.colorSlot);
        }
      }
    }
    return map;
  }, [entries]);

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
            const groupName = cleanGroupName(entry.group);
            const groupSlot = groupName ? groupColorByKey.get(`${entry.jobId || '__none__'}:${groupName}`) : undefined;
            const state = scheduleBarState(entry, today);
            const depNames = (entry.dependsOn ?? [])
              .map((id) => entryById.get(id)?.name)
              .filter((n): n is string => Boolean(n));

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
                    <div className="inline-flex flex-wrap items-center gap-1.5">
                      <button type="button" className="text-left hover:underline" onClick={() => onEdit(entry)}>
                        {entry.name}
                      </button>
                      {groupName && (
                        <span className="g-pill-badge">
                          <span className="g-dot" style={{ background: `var(--c-${groupSlot ?? 'blue'})` }} />
                          {groupName}
                        </span>
                      )}
                      {depNames.length > 0 && (
                        <span className="g-pill-badge is-dep" title={`Follows: ${depNames.join(', ')}`}>
                          <Link2 size={10} /> {depNames.length === 1 ? `After ${depNames[0]}` : `${depNames.length} links`}
                        </span>
                      )}
                      {state === 'late' && <span className="g-pill-badge is-late">Late</span>}
                    </div>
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
                  <span className="bar-track j-mini">
                    <span
                      className="bar-fill"
                      style={{ width: `${entry.progress}%`, background: itemBarColor(entry, today, groupSlot) }}
                    />
                  </span>{' '}
                  {entry.progress}%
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

function ScheduleLinkPicker({
  choices,
  onPick,
}: {
  choices: readonly ScheduleEntry[];
  onPick: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch('');
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label="Add schedule dependency link"
          disabled={choices.length === 0}
          className="h-9 w-full justify-between bg-card px-3 font-normal"
        >
          <span className="truncate text-muted-foreground">
            {choices.length > 0 ? 'Add link — select entry this follows…' : 'No other schedule entries on this job to link'}
          </span>
          <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-72 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search schedule entries…" value={search} onValueChange={setSearch} />
          <CommandList>
            <CommandEmpty>No matching schedule entries.</CommandEmpty>
            <CommandGroup>
              {choices.map((cand) => {
                const groupTag = cleanGroupName(cand.group);
                const dateSpan =
                  cand.start && cand.end
                    ? cand.start === cand.end
                      ? fmtDate(cand.start)
                      : `${fmtDate(cand.start)} – ${fmtDate(cand.end)}`
                    : '';
                return (
                  <CommandItem
                    key={cand.id}
                    value={`${cand.name} ${groupTag}`}
                    onSelect={() => {
                      onPick(cand.id);
                      setOpen(false);
                      setSearch('');
                    }}
                  >
                    <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                      <span className="truncate font-medium">{cand.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {[groupTag, dateSpan].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function ScheduleEntryForm({
  entry,
  onClose,
  presetJobId,
  presetGroup,
}: {
  entry?: ScheduleEntry;
  onClose: () => void;
  presetJobId?: string;
  presetGroup?: string;
}) {
  const { db, update } = useStoreOf<ScheduleDb>();
  const groupListId = useId();
  const defaultStart = todayYmd();
  const [jobId, setJobId] = useState(entry?.jobId ?? presetJobId ?? db.jobs.find(isJobActive)?.id ?? db.jobs[0]?.id ?? '');
  const [name, setName] = useState(entry?.name ?? '');
  const [group, setGroup] = useState(entry?.group ?? presetGroup ?? '');
  const [start, setStart] = useState(entry?.start ?? defaultStart);
  const [end, setEnd] = useState(entry?.end ?? shiftYmd(defaultStart, 4));
  const [progress, setProgress] = useState(String(entry?.progress ?? 0));
  const [crewIds, setCrewIds] = useState(entry?.crewIds ?? []);
  const [dependsOn, setDependsOn] = useState<string[]>(entry?.dependsOn ?? []);

  const jobEntries = useMemo(
    () => sortScheduleItems(db.scheduleEntries.filter((e) => e.jobId === jobId)),
    [db.scheduleEntries, jobId],
  );
  const jobEntryById = useMemo(() => new Map(jobEntries.map((e) => [e.id, e] as const)), [jobEntries]);
  const existingGroups = useMemo(() => jobScheduleGroupNames(db.scheduleEntries, jobId), [db.scheduleEntries, jobId]);
  const selfId = entry?.id ?? '__new__';

  // Valid unlinked entries on this job that can be added as Finish-to-Start predecessors
  const availablePredecessors = useMemo(() => {
    const simulated = jobEntries.map((e) => (e.id === selfId ? { ...e, dependsOn } : e));
    return jobEntries.filter((candidate) => {
      if (candidate.id === selfId || dependsOn.includes(candidate.id)) return false;
      return !wouldCreateDependencyCycle(simulated, selfId, candidate.id);
    });
  }, [jobEntries, selfId, dependsOn]);

  const linkedPredecessors = useMemo(
    () => dependsOn.map((id) => jobEntryById.get(id)).filter((item): item is ScheduleEntry => Boolean(item)),
    [dependsOn, jobEntryById],
  );

  const handleJobChange = (nextJobId: string) => {
    setJobId(nextJobId);
    if (nextJobId !== jobId) {
      setDependsOn([]);
    }
  };

  const canSave = !!(name.trim() && start && end && db.jobs.some((job) => job.id === jobId));
  const save = () => {
    if (!canSave) return;
    const trimmed = name.trim();
    update(
      (d) => {
        const id = entry?.id ?? uid('k');
        const sort = entry
          ? entry.jobId === jobId
            ? entry.sort
            : nextScheduleSort(d.scheduleEntries, jobId)
          : nextScheduleSort(d.scheduleEntries, jobId);
        const cleanedGroup = cleanGroupName(group);
        const sameJob = d.scheduleEntries.filter((e) => e.jobId === jobId);
        const validDeps = sanitizeDependencies(sameJob, id, dependsOn);
        const next: ScheduleEntry = {
          id,
          jobId,
          name: trimmed,
          start,
          end: end < start ? start : end,
          crewIds,
          progress: Math.max(0, Math.min(100, Number(progress) || 0)),
          ...(sort !== undefined ? { sort } : {}),
          ...(cleanedGroup ? { group: cleanedGroup } : {}),
          ...(validDeps.length > 0 ? { dependsOn: validDeps } : {}),
        };
        // If an existing entry moved to a different job, scrub references to it from its old job
        let list = d.scheduleEntries;
        if (entry && entry.jobId !== jobId) {
          list = list.map((item) => {
            if (!item.dependsOn?.includes(entry.id)) return item;
            const remaining = item.dependsOn.filter((dep) => dep !== entry.id);
            const updated = { ...item };
            if (remaining.length) updated.dependsOn = remaining;
            else delete updated.dependsOn;
            return updated;
          });
        }
        return {
          ...d,
          scheduleEntries: entry ? list.map((item) => (item.id === entry.id ? next : item)) : [...list, next],
        };
      },
      { label: entry ? `Updated ${trimmed}` : `Added ${trimmed}` },
    );
    onClose();
  };

  return (
    <Modal title={entry ? 'Edit Schedule Entry' : 'New Schedule Entry'} onClose={onClose}>
      <Field label="Scheduled work">
        <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <div className="field-row">
        <Field label="Job">
          <JobPicker value={jobId} onChange={handleJobChange} allowClear={false} placeholder="Select a job…" />
        </Field>
        <Field label="Group / Phase (optional)">
          <input
            list={groupListId}
            value={group}
            onChange={(e) => setGroup(e.target.value)}
            placeholder="e.g. Pre-Construction, Rough-In"
          />
          <datalist id={groupListId}>
            {existingGroups.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
        </Field>
      </div>
      <div className="field-row">
        <Field label="Start">
          <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Field label="Finish">
          <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
        </Field>
        <Field label="% done">
          <input
            inputMode="numeric"
            value={progress}
            onChange={(e) => setProgress(e.target.value.replace(/\D/g, ''))}
          />
        </Field>
      </div>
      <fieldset className="field">
        <legend className="field-label">Links</legend>
        <div className="sched-links-editor">
          {linkedPredecessors.map((pred) => {
            const dateSpan =
              pred.start && pred.end
                ? pred.start === pred.end
                  ? fmtDate(pred.start)
                  : `${fmtDate(pred.start)} – ${fmtDate(pred.end)}`
                : '';
            return (
              <div key={pred.id} className="sched-link-row">
                <span className="sched-link-tag">Follows</span>
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">{pred.name}</span>
                {dateSpan && <span className="shrink-0 text-xs text-muted-foreground">{dateSpan}</span>}
                <button
                  type="button"
                  className="sched-link-remove"
                  aria-label={`Remove link to ${pred.name}`}
                  title={`Remove link to ${pred.name}`}
                  onClick={() => setDependsOn((ids) => ids.filter((id) => id !== pred.id))}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            );
          })}
          <ScheduleLinkPicker
            choices={availablePredecessors}
            onPick={(id) => setDependsOn((ids) => (ids.includes(id) ? ids : [...ids, id]))}
          />
        </div>
      </fieldset>
      <fieldset className="field">
        <legend className="field-label">Crew</legend>
        <div className="chips">
          {db.team.map((member) => (
            <button
              key={member.id}
              type="button"
              className={`chip${crewIds.includes(member.id) ? ' on' : ''}`}
              aria-pressed={crewIds.includes(member.id)}
              onClick={() =>
                setCrewIds((ids) =>
                  ids.includes(member.id) ? ids.filter((id) => id !== member.id) : [...ids, member.id],
                )
              }
            >
              {member.name}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="row-end">
        {entry && (
          <button
            type="button"
            className="btn danger"
            onClick={() => {
              update(
                (d) => ({ ...d, scheduleEntries: removeScheduleEntry(d.scheduleEntries, entry.id) }),
                { label: `Deleted ${entry.name}`, toast: true },
              );
              onClose();
            }}
          >
            Delete
          </button>
        )}
        <span style={{ flex: 1 }} />
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary" onClick={save} disabled={!canSave}>
          Save
        </button>
      </div>
    </Modal>
  );
}

export default function Schedule() {
  const scheduleActions = useSlot('scheduleActions');
  const { db, update } = useStoreOf<ScheduleDb>();
  const L = useLookups();
  const canvasRef = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState('');
  useViewSearch(q, setQ);
  const [crewId, setCrewId] = useState('');
  const [mode, setMode] = useState<'timelines' | 'entries'>('timelines');
  const [menu, setMenu] = useState(false);
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const go = useNavigate();
  // Opens on the Gantt chart; remembers Gantt or List per browser.
  const [view, setView] = useRememberedChoice('bt-schedule-view', ['gantt', 'list'] as const, 'gantt');
  const [depMode, setDepMode] = useDragDependencyMode();
  const list = view === 'list';
  const [zoom, setZoom] = useState(25);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<ScheduleEntry | null>(null);
  const [creating, setCreating] = useState(false);
  const [dragPreview, setDragPreview] = useState<{
    jobId: string;
    entryId: string;
    mode: BarDragMode;
    deltaDays: number;
  } | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<DependencyEdge | null>(null);
  const layers = useScheduleLayerToggles();

  const me = meOf(db);
  const today = todayYmd();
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
      if (
        needle &&
        ![job.name, L.customerName(job.id), entry.name, entry.group ?? '', crewNames(entry, L.team), kindWord].some((value) =>
          value.toLowerCase().includes(needle),
        )
      )
        continue;
      const entries = entriesByGroup.get(job.id) ?? [];
      entries.push(entry);
      entriesByGroup.set(job.id, entries);
    } else {
      if (
        needle &&
        !['general', 'standalone', entry.name, crewNames(entry, L.team), kindWord].some((value) =>
          value.toLowerCase().includes(needle),
        )
      )
        continue;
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
    groupSlots: Map<string, Slot>;
  }
  const buildGroupSlots = (items: ScheduleItem[]) => {
    const map = new Map<string, Slot>();
    for (const sec of buildJobScheduleSections(items)) {
      if (sec.grouped && sec.key.startsWith('group:')) {
        map.set(sec.name, sec.colorSlot);
      }
    }
    return map;
  };

  const groups: ScheduleGroup[] = db.jobs
    .filter((job) => isJobOpen(job) && entriesByGroup.has(job.id))
    .map((job) => {
      const entries = entriesByGroup.get(job.id)!;
      return {
        id: job.id,
        name: job.name,
        sub: [L.customerName(job.id), job.address].filter(Boolean).join(' / '),
        jobId: job.id,
        entries,
        groupSlots: buildGroupSlots(entries),
      };
    });
  const standaloneEntries = entriesByGroup.get(STANDALONE_GROUP_ID);
  if (standaloneEntries?.length) {
    groups.push({
      id: STANDALONE_GROUP_ID,
      name: 'General / Standalone',
      sub: 'Not linked to a job',
      entries: standaloneEntries,
      groupSlots: new Map(),
    });
  }

  const dragOverrides = useMemo(() => {
    if (!dragPreview) return undefined;
    const jobEntries = db.scheduleEntries.filter((e) => e.jobId === dragPreview.jobId);
    return computeDragCascade(jobEntries, dragPreview.entryId, dragPreview.mode, dragPreview.deltaDays, depMode);
  }, [db.scheduleEntries, dragPreview, depMode]);

  const handleLinkCommit = (predecessorId: string, successorId: string) => {
    const pred = db.scheduleEntries.find((e) => e.id === predecessorId);
    const succ = db.scheduleEntries.find((e) => e.id === successorId);
    update(
      (d) => ({
        ...d,
        scheduleEntries: addScheduleDependency(d.scheduleEntries, predecessorId, successorId),
      }),
      { label: `Linked ${succ?.name ?? 'entry'} after ${pred?.name ?? 'entry'}`, toast: true },
    );
  };

  const handleRemoveEdge = (edge: DependencyEdge) => {
    const pred = db.scheduleEntries.find((e) => e.id === edge.fromId);
    const succ = db.scheduleEntries.find((e) => e.id === edge.toId);
    update(
      (d) => ({
        ...d,
        scheduleEntries: removeScheduleDependency(d.scheduleEntries, edge.fromId, edge.toId),
      }),
      { label: `Removed link: ${succ?.name ?? 'entry'} after ${pred?.name ?? 'entry'}`, toast: true },
    );
  };

  const { linkDrag, startLinkDrag, linkStateFor } = useChartLinkDrag({
    canvasRef,
    allEntries: db.scheduleEntries,
    onLinkCommit: handleLinkCommit,
  });

  const allEntries = groups.flatMap((group) => group.entries);
  const entryNameById = useMemo(() => new Map(allEntries.map((e) => [e.id, e.name] as const)), [allEntries]);
  const bounds = timelineBounds(allEntries, today, 60);
  const from = bounds.from;
  const days = list ? [] : bounds.days;
  const months = list ? [] : bounds.months;
  const x = (date: string) => ((parseYmd(date) - from) / DAY_MS) * zoom;
  const w = (a: string, b: string) => Math.max(zoom, ((parseYmd(b) - parseYmd(a)) / DAY_MS + 1) * zoom);
  const pct = (ts: ScheduleEntry[]) => (ts.length ? Math.round(ts.reduce((s, t) => s + t.progress, 0) / ts.length) : 0);
  const todayX = x(today);
  const isOpen = (groupId: string) => open[groupId] ?? mode === 'entries';

  const commitDrag = (jobId: string) => (entryId: string, dragMode: BarDragMode, deltaDays: number) => {
    const entry = db.scheduleEntries.find((e) => e.id === entryId);
    const jobOnly = db.scheduleEntries.filter((e) => e.jobId === jobId);
    const cascaded = computeDragCascade(jobOnly, entryId, dragMode, deltaDays, depMode);
    const linkedCount = Math.max(0, cascaded.size - 1);
    const verb = dragMode === 'move' ? 'Moved' : 'Resized';
    const deltaTag = deltaDays > 0 ? `+${deltaDays}d` : `${deltaDays}d`;
    const suffix = linkedCount > 0 ? ` (+${linkedCount} linked)` : '';
    update(
      (d) => ({
        ...d,
        scheduleEntries: applyDragCascadeToEntries(d.scheduleEntries, jobId, entryId, dragMode, deltaDays, depMode),
      }),
      { label: `${verb} ${entry?.name ?? 'schedule entry'} (${deltaTag})${suffix}`, toast: true },
    );
  };

  // Compute SVG arrow positions & edges for currently expanded rows on the company-wide Gantt
  const { barPositions, edges, canvasHeight, activeIds } = useMemo(() => {
    const pos = new Map<string, BarGeometry>();
    const edgeList: DependencyEdge[] = [];
    let yCursor = 64; // .g-months (32) + .g-days (32)
    for (const g of groups) {
      yCursor += 70; // .g-job-b
      if (isOpen(g.id)) {
        for (const t of g.entries) {
          const dates = dragOverrides?.get(t.id) ?? t;
          if (hasScheduleDates(dates)) {
            const left = ((parseYmd(dates.start) - from) / DAY_MS) * zoom;
            const width = Math.max(zoom, ((parseYmd(dates.end) - parseYmd(dates.start)) / DAY_MS + 1) * zoom);
            pos.set(t.id, { id: t.id, left, right: left + width, centerY: yCursor + 16 });
          }
          for (const pred of t.dependsOn ?? []) {
            edgeList.push({ fromId: pred, toId: t.id });
          }
          yCursor += 32; // .g-task-b
        }
      }
    }
    const active = new Set<string>();
    if (dragOverrides) {
      for (const id of dragOverrides.keys()) active.add(id);
    } else if (hoveredId && !linkDrag) {
      active.add(hoveredId);
    }
    return { barPositions: pos, edges: edgeList, canvasHeight: yCursor, activeIds: active };
  }, [groups, open, mode, dragOverrides, from, zoom, hoveredId, linkDrag]);

  const setExpansion = (next: typeof mode) => {
    setMode(next);
    setOpen({});
    setMenu(false);
  };
  const calendarDownload = () =>
    downloadIcs(
      'schedule.ics',
      combined.filter(hasScheduleDates).map((entry) => ({
        title: [entry.jobId ? L.job.get(entry.jobId)?.name : '', entry.name].filter(Boolean).join(': '),
        date: entry.start,
        end: entry.end,
      })),
    );
  const exportSchedule = () => {
    const selectedGroups = new Set(groups.filter((group) => sel[group.id]).map((group) => group.id));
    const entries = allEntries.filter(
      (entry) => list || !selectedGroups.size || selectedGroups.has(entry.jobId || STANDALONE_GROUP_ID),
    );
    downloadCsv('schedule.csv', [
      ['Job', 'Group', 'Scheduled work', 'Start', 'Finish', 'Crew', 'Progress (%)'],
      ...entries.map((entry) => [
        entry.jobId ? (L.job.get(entry.jobId)?.name ?? '') : 'Standalone',
        cleanGroupName(entry.group),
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
            <button type="button" className="btn primary" onClick={() => setCreating(true)}>
              <Plus size={14} /> Schedule Entry
            </button>
            {scheduleActions.map(({ id, component: Action }) => <Action key={id} />)}
            <button type="button" className="btn" onClick={calendarDownload}>
              <Calendar size={14} /> Calendar URL
            </button>
          </>
        }
      />
      <div className="toolbar sched-toolbar sched-toolbar-bar" role="toolbar" aria-label="Schedule controls">
        <div className="sched-ctrl-group">
          <span className="sched-ctrl-label" id="company-sched-view-label">
            View
          </span>
          <div className="sched-seg" role="group" aria-labelledby="company-sched-view-label">
            <button
              type="button"
              className={`sched-seg-btn${!list ? ' is-on' : ''}`}
              aria-pressed={!list}
              onClick={() => setView('gantt')}
            >
              <ChartNoAxesGantt size={13} /> Gantt
            </button>
            <button
              type="button"
              className={`sched-seg-btn${list ? ' is-on' : ''}`}
              aria-pressed={list}
              onClick={() => setView('list')}
            >
              <List size={13} /> List
            </button>
          </div>
        </div>

        {!list && (
          <div className="menu-wrap">
            <button type="button" className="btn view-btn" onClick={() => setMenu((m) => !m)}>
              <Eye size={13} /> <span>{mode === 'timelines' ? 'Project Timelines' : 'Expanded Schedule'}</span>{' '}
              <ChevronDown size={13} />
            </button>
            {menu && (
              <div className="dropdown">
                <button type="button" className={mode === 'timelines' ? 'on' : ''} onClick={() => setExpansion('timelines')}>
                  Project Timelines
                </button>
                <button type="button" className={mode === 'entries' ? 'on' : ''} onClick={() => setExpansion('entries')}>
                  Expanded Schedule
                </button>
              </div>
            )}
          </div>
        )}

        {!list && (
          <>
            <span className="sched-bar-sep" aria-hidden="true" />
            <DragDependencySwitch mode={depMode} onChange={setDepMode} />
          </>
        )}

        {(layers.hasProjects || layers.hasTasks) && (
          <>
            <span className="sched-bar-sep" aria-hidden="true" />
            <ScheduleLayerToggles {...layers} />
          </>
        )}

        <span className="sched-bar-sep tb-wide" aria-hidden="true" />

        <label className="search-box tb-wide">
          <Search size={15} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search schedule" />
        </label>
        <select
          className="btn min-w-0 max-w-40"
          aria-label="Filter by crew member"
          value={crewId}
          onChange={(e) => setCrewId(e.target.value)}
        >
          <option value="">All crew</option>
          {db.team.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
        </select>

        <div className="sched-utils">
          <button
            type="button"
            className="btn icon-only tb-wide"
            aria-label="Full screen"
            title="Full screen"
            onClick={() => document.documentElement.requestFullscreen?.().catch(() => {})}
          >
            <Maximize size={14} />
          </button>
          {!list && (
            <div className="btn-group tb-wide" role="group" aria-label="Timeline zoom">
              <button
                type="button"
                className="btn icon-only"
                aria-label="Zoom out"
                title="Zoom out"
                onClick={() => setZoom((z) => Math.max(8, z - 6))}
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
            extra={
              list
                ? undefined
                : [
                    { label: 'Zoom in', run: () => setZoom((z) => Math.min(60, z + 6)) },
                    { label: 'Zoom out', run: () => setZoom((z) => Math.max(8, z - 6)) },
                  ]
            }
          />
        </div>
      </div>

      {list ? (
        <ScheduleTable entries={allEntries} showJob onEdit={setEditing} />
      ) : groups.length === 0 ? (
        <div className="wt-empty">No schedule entries found.</div>
      ) : (
        <div className={`gantt${linkDrag ? ' is-linking' : ''}`}>
          <div className="g-left">
            <div className="g-row g-headrow">
              <span className="g-cb">
                <SquarePen size={12} />
              </span>
              <span className="g-name">NAME</span>
              <span className="g-pct">%</span>
              <span className="g-done">
                <Check size={12} />
              </span>
            </div>
            <div className="g-row g-overall">
              <span className="g-cb">
                <input
                  type="checkbox"
                  aria-label="Select all jobs"
                  checked={groups.length > 0 && groups.every((g) => sel[g.id])}
                  onChange={(e) => setSel(Object.fromEntries(groups.map((g) => [g.id, e.target.checked])))}
                />
              </span>
              <span className="g-name bold">Overall</span>
              <span className="g-pct">{pct(allEntries)}%</span>
              <span className="g-done">
                <Square size={12} />
              </span>
            </div>
            {groups.map((g) => {
              const ts = g.entries;
              const editable = ts.filter((entry) => !entry.itemKind || entry.itemKind === 'entry');
              const expanded = isOpen(g.id);
              return (
                <div key={g.id}>
                  <div className="g-row g-job">
                    <span className="g-cb">
                      <input
                        type="checkbox"
                        aria-label={`Select ${g.name}`}
                        checked={!!sel[g.id]}
                        onChange={(e) => setSel((x) => ({ ...x, [g.id]: e.target.checked }))}
                      />
                    </span>
                    <button
                      type="button"
                      className="g-exp"
                      aria-label="Schedule entries"
                      aria-expanded={expanded}
                      onClick={() => setOpen((o) => ({ ...o, [g.id]: !expanded }))}
                    >
                      {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </button>
                    <span className="g-name">
                      <b>{g.name}</b>
                      {g.sub && <span className="g-sub">{g.sub}</span>}
                    </span>
                    <span className="g-tools">
                      {g.jobId && (
                        <button type="button" title="Open job" aria-label="Open job" onClick={() => go(jobHref(g.jobId!))}>
                          <Link2 size={12} />
                        </button>
                      )}
                      <button
                        type="button"
                        title="Show schedule entries"
                        aria-label="Show schedule entries"
                        onClick={() => setOpen((o) => ({ ...o, [g.id]: true }))}
                      >
                        <Maximize2 size={12} />
                      </button>
                      <button
                        type="button"
                        title="Hide schedule entries"
                        aria-label="Hide schedule entries"
                        onClick={() => setOpen((o) => ({ ...o, [g.id]: false }))}
                      >
                        <Minimize2 size={12} />
                      </button>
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
                          update((d) => ({
                            ...d,
                            scheduleEntries: d.scheduleEntries.map((entry) => (ids.has(entry.id) ? { ...entry, progress } : entry)),
                          }));
                        }}
                      />
                    </span>
                  </div>
                  {expanded &&
                    ts.map((t) => {
                      const groupSlot = g.groupSlots.get(cleanGroupName(t.group));
                      const colorSlot = scheduleBarColorSlot(t, today, groupSlot);
                      return (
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
                          <span className="g-pct">{t.progress}%</span>
                          <span className="g-done">{t.progress === 100 ? <Check size={12} /> : null}</span>
                        </div>
                      );
                    })}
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
                markerPrefix="sched"
              />
              <SelectedEdgePopover
                edge={selectedEdge && edges.some((e) => sameEdge(e, selectedEdge)) ? selectedEdge : null}
                positions={barPositions}
                entryNameById={entryNameById}
                onRemove={(edge) => {
                  handleRemoveEdge(edge);
                  setSelectedEdge(null);
                }}
                onClear={() => setSelectedEdge(null)}
              />
              <LinkDragHint linkDrag={linkDrag} entryNameById={entryNameById} />
              {groups.map((g) => {
                const ts = g.entries;
                const scheduled = ts
                  .map((t) => dragOverrides?.get(t.id) ?? t)
                  .filter(hasScheduleDates);
                const s = scheduled.reduce((min, t) => (!min || t.start < min ? t.start : min), '');
                const e = scheduled.reduce((max, t) => (!max || t.end > max ? t.end : max), '');
                const groupPct = pct(ts);
                return (
                  <div key={g.id}>
                    <div className="g-brow g-job-b">
                      {s && (
                        <div
                          className="g-job-summary"
                          style={{ left: x(s), width: w(s, e) }}
                          title={`${g.name}: ${s} to ${e} (${groupPct}% complete)`}
                        >
                          <span className="g-group-summary-label">
                            <span>{g.name}</span>
                            {groupPct > 0 && <span className="g-group-summary-pct">{groupPct}%</span>}
                          </span>
                          <span className="g-group-bar">
                            <span className="g-group-bar-fill" style={{ width: `${groupPct}%` }} />
                          </span>
                        </div>
                      )}
                    </div>
                    {isOpen(g.id) &&
                      ts.map((t) => {
                        const editable = isEditableEntry(t) && Boolean(g.jobId);
                        const groupSlot = g.groupSlots.get(cleanGroupName(t.group));
                        const colorSlot = scheduleBarColorSlot(t, today, groupSlot);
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
                                isLinkedHighlight={Boolean(hoveredId && hoveredId !== t.id && activeIds.has(t.id))}
                                linkState={linkStateFor(t.id, editable)}
                                onClick={() => (t.href ? go(t.href) : setEditing(t))}
                                onDragPreview={
                                  g.jobId
                                    ? (entryId, dragMode, deltaDays) =>
                                        setDragPreview({ jobId: g.jobId!, entryId, mode: dragMode, deltaDays })
                                    : undefined
                                }
                                onDragCommit={g.jobId ? commitDrag(g.jobId) : undefined}
                                onDragEnd={() => setDragPreview(null)}
                                onLinkStart={editable ? startLinkDrag : undefined}
                                onHoverChange={setHoveredId}
                              />
                            )}
                          </div>
                        );
                      })}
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
