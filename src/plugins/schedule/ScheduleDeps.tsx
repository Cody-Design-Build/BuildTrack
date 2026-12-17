// Shared UI helpers for Gantt Finish-to-Start dependencies:
// - Labeled 3-way global drag mode switch (Free / Push / Shift), remembered per browser
// - Drag-to-link pointer state machine (`useChartLinkDrag`) with live validation & snap preview
// - Selectable & deletable SVG orthogonal connector arrows + floating Remove link popover
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { ArrowRightToLine, Link2, Trash2, Unlink } from 'lucide-react';
import { useRememberedChoice } from '../../components/DocLayout';
import type { BarLinkVisualState } from './GanttBar';
import {
  canLinkScheduleEntries,
  type DragDependencyMode,
  type LinkValidation,
} from './rules';
import type { ScheduleEntry } from './types';

const DRAG_MODES = ['free', 'push', 'shift'] as const;

export function useDragDependencyMode() {
  return useRememberedChoice('bt-schedule-drag-mode', DRAG_MODES, 'push');
}

export function DragDependencySwitch({
  mode,
  onChange,
}: {
  mode: DragDependencyMode;
  onChange: (next: DragDependencyMode) => void;
}) {
  return (
    <div className="sched-ctrl-group">
      <span className="sched-ctrl-label" id="sched-dep-mode-label">
        Linked dates
      </span>
      <div className="sched-seg g-dep-switch" role="group" aria-labelledby="sched-dep-mode-label">
        <button
          type="button"
          className={`sched-seg-btn${mode === 'free' ? ' is-on' : ''}`}
          aria-pressed={mode === 'free'}
          title="Free — Drag any bar independently without moving linked work (links paused)"
          onClick={() => onChange('free')}
        >
          <Unlink size={12} /> Free
        </button>
        <button
          type="button"
          className={`sched-seg-btn${mode === 'push' ? ' is-on' : ''}`}
          aria-pressed={mode === 'push'}
          title="Push — Delays push overlapping linked work forward; pulling earlier leaves booked work in place"
          onClick={() => onChange('push')}
        >
          <ArrowRightToLine size={12} /> Push
        </button>
        <button
          type="button"
          className={`sched-seg-btn${mode === 'shift' ? ' is-on' : ''}`}
          aria-pressed={mode === 'shift'}
          title="Shift — Move or resize the entire linked chain together in lockstep"
          onClick={() => onChange('shift')}
        >
          <Link2 size={12} /> Shift
        </button>
      </div>
    </div>
  );
}

export interface BarGeometry {
  id: string;
  left: number;
  right: number;
  centerY: number;
}

export interface DependencyEdge {
  fromId: string;
  toId: string;
}

export function sameEdge(a: DependencyEdge | null | undefined, b: DependencyEdge | null | undefined): boolean {
  return Boolean(a && b && a.fromId === b.fromId && a.toId === b.toId);
}

export interface LinkDragState {
  sourceId: string;
  sourceSide: 'start' | 'end';
  pointerX: number;
  pointerY: number;
  clientX: number;
  clientY: number;
  hoverTargetId: string | null;
  verdict: LinkValidation | null;
}

function linkPairOf(sourceId: string, sourceSide: 'start' | 'end', targetId: string): [string, string] {
  return sourceSide === 'end' ? [sourceId, targetId] : [targetId, sourceId];
}

function hitEntryIdAt(clientX: number, clientY: number): string | null {
  const els = document.elementsFromPoint(clientX, clientY);
  for (const el of els) {
    const bar = el.closest?.('[data-entry-id]');
    if (bar) {
      const id = bar.getAttribute('data-entry-id');
      if (id) return id;
    }
  }
  return null;
}

export function useChartLinkDrag({
  canvasRef,
  allEntries,
  onLinkCommit,
}: {
  canvasRef: RefObject<HTMLDivElement | null>;
  allEntries: readonly ScheduleEntry[];
  onLinkCommit: (predecessorId: string, successorId: string) => void;
}) {
  const [linkDrag, setLinkDrag] = useState<LinkDragState | null>(null);
  const dragRef = useRef<LinkDragState | null>(null);
  const latestRef = useRef({ allEntries, onLinkCommit });
  latestRef.current = { allEntries, onLinkCommit };

  useEffect(() => {
    if (!linkDrag) return;
    const toCanvasPoint = (clientX: number, clientY: number) => {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return { x: clientX - rect.left, y: clientY - rect.top };
    };
    const onMove = (e: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur) return;
      const pt = toCanvasPoint(e.clientX, e.clientY);
      const hitId = hitEntryIdAt(e.clientX, e.clientY);
      let verdict: LinkValidation | null = null;
      if (hitId) {
        if (hitId === cur.sourceId) {
          verdict = { ok: false, reason: 'self' };
        } else {
          const [predId, succId] = linkPairOf(cur.sourceId, cur.sourceSide, hitId);
          verdict = canLinkScheduleEntries(latestRef.current.allEntries, predId, succId);
        }
      }
      const next: LinkDragState = {
        ...cur,
        pointerX: pt.x,
        pointerY: pt.y,
        clientX: e.clientX,
        clientY: e.clientY,
        hoverTargetId: hitId,
        verdict,
      };
      dragRef.current = next;
      setLinkDrag(next);
    };
    const finish = (commit: boolean) => {
      const cur = dragRef.current;
      dragRef.current = null;
      setLinkDrag(null);
      if (!commit || !cur || !cur.hoverTargetId || !cur.verdict?.ok) return;
      const [predId, succId] = linkPairOf(cur.sourceId, cur.sourceSide, cur.hoverTargetId);
      latestRef.current.onLinkCommit(predId, succId);
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [Boolean(linkDrag), canvasRef]);

  const startLinkDrag = (sourceId: string, sourceSide: 'start' | 'end', e: ReactPointerEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    const pointerX = rect ? e.clientX - rect.left : 0;
    const pointerY = rect ? e.clientY - rect.top : 0;
    const initial: LinkDragState = {
      sourceId,
      sourceSide,
      pointerX,
      pointerY,
      clientX: e.clientX,
      clientY: e.clientY,
      hoverTargetId: null,
      verdict: null,
    };
    dragRef.current = initial;
    setLinkDrag(initial);
  };

  const linkStateFor = (entryId: string, editable: boolean): BarLinkVisualState | null => {
    if (!linkDrag) return null;
    if (entryId === linkDrag.sourceId) {
      return linkDrag.sourceSide === 'end' ? 'source-end' : 'source-start';
    }
    if (!editable) {
      return linkDrag.hoverTargetId === entryId ? 'hover-invalid' : null;
    }
    const [predId, succId] = linkPairOf(linkDrag.sourceId, linkDrag.sourceSide, entryId);
    const verdict = canLinkScheduleEntries(allEntries, predId, succId);
    if (linkDrag.hoverTargetId === entryId) {
      return verdict.ok ? 'hover-valid' : 'hover-invalid';
    }
    return verdict.ok ? 'valid-target' : null;
  };

  return { linkDrag, startLinkDrag, linkStateFor };
}

function buildConnectorGeometry(from: BarGeometry, to: BarGeometry): { d: string; midX: number; midY: number } {
  const x1 = from.right;
  const y1 = from.centerY;
  const x2 = to.left - 3;
  const y2 = to.centerY;
  const stub = 8;

  if (x2 >= x1 + stub + 4) {
    const midX = x1 + Math.min(10, (x2 - x1) / 2);
    return {
      d: `M ${x1} ${y1} H ${midX} V ${y2} H ${x2}`,
      midX: (midX + x2) / 2,
      midY: y2,
    };
  }

  const exitX = x1 + stub;
  const entryX = x2 - stub;
  const midY = y1 === y2 ? y1 + 14 : (y1 + y2) / 2;
  return {
    d: `M ${x1} ${y1} H ${exitX} V ${midY} H ${entryX} V ${y2} H ${x2}`,
    midX: (exitX + entryX) / 2,
    midY,
  };
}

export function LinkDragHint({
  linkDrag,
  entryNameById,
}: {
  linkDrag: LinkDragState | null;
  entryNameById: ReadonlyMap<string, string>;
}) {
  if (!linkDrag) return null;
  let text =
    linkDrag.sourceSide === 'end'
      ? 'Drop onto a bar that follows this one'
      : 'Drop onto a bar this one follows';
  let tone: 'neutral' | 'ok' | 'bad' = 'neutral';

  if (linkDrag.hoverTargetId && linkDrag.hoverTargetId !== linkDrag.sourceId && linkDrag.verdict) {
    if (linkDrag.verdict.ok) {
      const [predId, succId] = linkPairOf(linkDrag.sourceId, linkDrag.sourceSide, linkDrag.hoverTargetId);
      const predName = entryNameById.get(predId) ?? 'entry';
      const succName = entryNameById.get(succId) ?? 'entry';
      text = `Link: ${succName} follows ${predName}`;
      tone = 'ok';
    } else if (linkDrag.verdict.reason === 'cycle') {
      text = 'Cannot link: would create a loop';
      tone = 'bad';
    } else if (linkDrag.verdict.reason === 'duplicate') {
      text = 'Already linked';
      tone = 'bad';
    } else if (linkDrag.verdict.reason === 'cross-job') {
      text = 'Links stay within the same job';
      tone = 'bad';
    } else if (linkDrag.verdict.reason === 'missing') {
      text = 'Only schedule entries can be linked';
      tone = 'bad';
    }
  }

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const approxWidth = Math.min(340, text.length * 6.5 + 24);
  const clampedLeft = Math.max(12, Math.min(vw - approxWidth - 12, linkDrag.clientX - approxWidth / 2));
  const clampedTop = Math.max(12, linkDrag.clientY - 36);

  return (
    <div
      className={`g-link-hint is-${tone}`}
      style={{ left: clampedLeft, top: clampedTop }}
      role="status"
      aria-live="polite"
    >
      {text}
    </div>
  );
}

/** Floating action pill for a selected dependency arrow, with click-to-remove and Delete/Backspace/Escape keys. */
export function SelectedEdgePopover({
  edge,
  positions,
  entryNameById,
  onRemove,
  onClear,
}: {
  edge: DependencyEdge | null;
  positions: ReadonlyMap<string, BarGeometry>;
  entryNameById: ReadonlyMap<string, string>;
  onRemove: (edge: DependencyEdge) => void;
  onClear: () => void;
}) {
  useEffect(() => {
    if (!edge) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [role="dialog"]')) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        onRemove(edge);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onClear();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (target?.closest?.('.g-edge-pop') || target?.closest?.('.g-dep-hit')) return;
      onClear();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [edge, onRemove, onClear]);

  if (!edge) return null;
  const from = positions.get(edge.fromId);
  const to = positions.get(edge.toId);
  if (!from || !to) return null;

  const { midX, midY } = buildConnectorGeometry(from, to);
  const fromName = entryNameById.get(edge.fromId) ?? 'Predecessor';
  const toName = entryNameById.get(edge.toId) ?? 'Successor';

  return (
    <div
      className="g-edge-pop"
      style={{ left: Math.max(80, midX), top: Math.max(68, midY - 34) }}
      role="toolbar"
      aria-label={`Selected link: ${toName} follows ${fromName}`}
      onClick={(e) => e.stopPropagation()}
    >
      <span className="g-edge-pop-label" title={`${toName} follows ${fromName}`}>
        {fromName} → {toName}
      </span>
      <button
        type="button"
        className="g-edge-pop-del"
        title="Remove link (Delete or Backspace)"
        aria-label={`Remove link from ${fromName} to ${toName}`}
        onClick={() => onRemove(edge)}
      >
        <Trash2 size={12} /> Remove
      </button>
    </div>
  );
}

export function DependencyArrowsSvg({
  edges,
  positions,
  width,
  height,
  depMode,
  activeIds,
  selectedEdge,
  onSelectEdge,
  entryNameById,
  linkDrag,
  markerPrefix,
}: {
  edges: readonly DependencyEdge[];
  positions: ReadonlyMap<string, BarGeometry>;
  width: number;
  height: number;
  depMode: DragDependencyMode;
  activeIds?: ReadonlySet<string>;
  selectedEdge?: DependencyEdge | null;
  onSelectEdge?: (edge: DependencyEdge) => void;
  entryNameById?: ReadonlyMap<string, string>;
  linkDrag?: LinkDragState | null;
  markerPrefix: string;
}) {
  const visibleEdges = edges.filter((e) => positions.has(e.fromId) && positions.has(e.toId));
  const sourceGeom = linkDrag ? positions.get(linkDrag.sourceId) : undefined;
  if (visibleEdges.length === 0 && !sourceGeom) return null;
  if (height <= 0 || width <= 0) return null;

  const normalMarkerId = `${markerPrefix}-arrow`;
  const activeMarkerId = `${markerPrefix}-arrow-active`;
  const freeMarkerId = `${markerPrefix}-arrow-free`;
  const badMarkerId = `${markerPrefix}-arrow-bad`;

  // Live rubber-band preview when dragging a connector handle
  let previewPath: string | null = null;
  let previewInvalid = false;
  if (linkDrag && sourceGeom) {
    const startX = linkDrag.sourceSide === 'end' ? sourceGeom.right + 6 : sourceGeom.left - 6;
    const startY = sourceGeom.centerY;
    const targetGeom = linkDrag.hoverTargetId ? positions.get(linkDrag.hoverTargetId) : undefined;

    if (targetGeom && linkDrag.verdict?.ok) {
      const [fromGeom, toGeom] =
        linkDrag.sourceSide === 'end' ? [sourceGeom, targetGeom] : [targetGeom, sourceGeom];
      previewPath = buildConnectorGeometry(fromGeom, toGeom).d;
    } else {
      const endX = linkDrag.pointerX;
      const endY = linkDrag.pointerY;
      const midX = (startX + endX) / 2;
      previewPath = `M ${startX} ${startY} C ${midX} ${startY}, ${midX} ${endY}, ${endX} ${endY}`;
      previewInvalid = Boolean(
        linkDrag.hoverTargetId && linkDrag.hoverTargetId !== linkDrag.sourceId && linkDrag.verdict && !linkDrag.verdict.ok,
      );
    }
  }

  return (
    <svg
      className={`g-deps${depMode === 'free' ? ' is-free' : ''}`}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
    >
      <defs>
        <marker
          id={normalMarkerId}
          viewBox="0 0 8 8"
          refX="6"
          refY="4"
          markerWidth="6"
          markerHeight="6"
          orient="auto"
        >
          <path d="M 0 1 L 7 4 L 0 7 z" className="g-dep-head" />
        </marker>
        <marker
          id={freeMarkerId}
          viewBox="0 0 8 8"
          refX="6"
          refY="4"
          markerWidth="6"
          markerHeight="6"
          orient="auto"
        >
          <path d="M 0 1 L 7 4 L 0 7 z" className="g-dep-head is-free" />
        </marker>
        <marker
          id={activeMarkerId}
          viewBox="0 0 8 8"
          refX="6"
          refY="4"
          markerWidth="6"
          markerHeight="6"
          orient="auto"
        >
          <path d="M 0 1 L 7 4 L 0 7 z" className="g-dep-head is-active" />
        </marker>
        <marker
          id={badMarkerId}
          viewBox="0 0 8 8"
          refX="6"
          refY="4"
          markerWidth="6"
          markerHeight="6"
          orient="auto"
        >
          <path d="M 0 1 L 7 4 L 0 7 z" className="g-dep-head is-bad" />
        </marker>
      </defs>
      {visibleEdges.map((edge) => {
        const from = positions.get(edge.fromId)!;
        const to = positions.get(edge.toId)!;
        const { d } = buildConnectorGeometry(from, to);
        const isSelected = sameEdge(selectedEdge, edge);
        const isActive = isSelected || Boolean(activeIds && (activeIds.has(edge.fromId) || activeIds.has(edge.toId)));
        const markerUrl = isActive
          ? `url(#${activeMarkerId})`
          : depMode === 'free'
            ? `url(#${freeMarkerId})`
            : `url(#${normalMarkerId})`;
        const fromName = entryNameById?.get(edge.fromId) ?? edge.fromId;
        const toName = entryNameById?.get(edge.toId) ?? edge.toId;
        return (
          <g key={`${edge.fromId}->${edge.toId}`} className={`g-dep-group${isSelected ? ' is-selected' : ''}`}>
            {onSelectEdge && (
              <path
                d={d}
                className="g-dep-hit"
                role="button"
                tabIndex={-1}
                aria-label={`Select link: ${toName} follows ${fromName}`}
                data-dep-hit-from={edge.fromId}
                data-dep-hit-to={edge.toId}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectEdge(edge);
                }}
              >
                <title>{`${fromName} → ${toName} (click to select or remove)`}</title>
              </path>
            )}
            <path
              d={d}
              className={`g-dep-path${depMode === 'free' ? ' is-free' : ''}${isActive ? ' is-active' : ''}${isSelected ? ' is-selected' : ''}`}
              markerEnd={markerUrl}
              data-dep-from={edge.fromId}
              data-dep-to={edge.toId}
            />
          </g>
        );
      })}
      {previewPath && (
        <path
          d={previewPath}
          className={`g-dep-preview${previewInvalid ? ' is-invalid' : ''}`}
          markerEnd={previewInvalid ? `url(#${badMarkerId})` : `url(#${activeMarkerId})`}
        />
      )}
    </svg>
  );
}
