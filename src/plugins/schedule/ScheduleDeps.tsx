// Shared UI helpers for Gantt Finish-to-Start dependencies:
// - 3-way global drag mode switch (Free / Push / Shift), remembered per browser
// - SVG orthogonal connector arrows between currently visible linked bars
import { ArrowRightToLine, Link2, Unlink } from 'lucide-react';
import { useRememberedChoice } from '../../components/DocLayout';
import type { DragDependencyMode } from './rules';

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
    <div className="btn-group g-dep-switch" role="group" aria-label="Dependency drag mode">
      <button
        type="button"
        className={`btn${mode === 'free' ? ' is-on' : ''}`}
        aria-pressed={mode === 'free'}
        title="Free — Drag any bar independently without moving linked work (links paused)"
        onClick={() => onChange('free')}
      >
        <Unlink size={13} /> Free
      </button>
      <button
        type="button"
        className={`btn${mode === 'push' ? ' is-on' : ''}`}
        aria-pressed={mode === 'push'}
        title="Push — Delays push overlapping linked work forward; pulling earlier leaves booked work in place"
        onClick={() => onChange('push')}
      >
        <ArrowRightToLine size={13} /> Push
      </button>
      <button
        type="button"
        className={`btn${mode === 'shift' ? ' is-on' : ''}`}
        aria-pressed={mode === 'shift'}
        title="Shift — Move or resize the entire linked chain together in lockstep"
        onClick={() => onChange('shift')}
      >
        <Link2 size={13} /> Shift
      </button>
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

function buildConnectorPath(from: BarGeometry, to: BarGeometry): string {
  const x1 = from.right;
  const y1 = from.centerY;
  const x2 = to.left - 3; // leave space for arrowhead tip
  const y2 = to.centerY;
  const stub = 8;

  if (x2 >= x1 + stub + 4) {
    const midX = x1 + Math.min(10, (x2 - x1) / 2);
    return `M ${x1} ${y1} H ${midX} V ${y2} H ${x2}`;
  }

  // Overlap or tight finish-to-start: route neatly around the middle gap so the arrow enters cleanly from the left
  const exitX = x1 + stub;
  const entryX = x2 - stub;
  const midY = y1 === y2 ? y1 + 14 : (y1 + y2) / 2;
  return `M ${x1} ${y1} H ${exitX} V ${midY} H ${entryX} V ${y2} H ${x2}`;
}

export function DependencyArrowsSvg({
  edges,
  positions,
  width,
  height,
  depMode,
  activeIds,
  markerPrefix,
}: {
  edges: readonly DependencyEdge[];
  positions: ReadonlyMap<string, BarGeometry>;
  width: number;
  height: number;
  depMode: DragDependencyMode;
  activeIds?: ReadonlySet<string>;
  markerPrefix: string;
}) {
  const visibleEdges = edges.filter((e) => positions.has(e.fromId) && positions.has(e.toId));
  if (visibleEdges.length === 0 || height <= 0 || width <= 0) return null;

  const normalMarkerId = `${markerPrefix}-arrow`;
  const activeMarkerId = `${markerPrefix}-arrow-active`;
  const freeMarkerId = `${markerPrefix}-arrow-free`;

  return (
    <svg
      className={`g-deps${depMode === 'free' ? ' is-free' : ''}`}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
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
      </defs>
      {visibleEdges.map((edge) => {
        const from = positions.get(edge.fromId)!;
        const to = positions.get(edge.toId)!;
        const isActive = Boolean(activeIds && (activeIds.has(edge.fromId) || activeIds.has(edge.toId)));
        const markerUrl = isActive
          ? `url(#${activeMarkerId})`
          : depMode === 'free'
            ? `url(#${freeMarkerId})`
            : `url(#${normalMarkerId})`;
        return (
          <path
            key={`${edge.fromId}->${edge.toId}`}
            d={buildConnectorPath(from, to)}
            className={`g-dep-path${depMode === 'free' ? ' is-free' : ''}${isActive ? ' is-active' : ''}`}
            markerEnd={markerUrl}
            data-dep-from={edge.fromId}
            data-dep-to={edge.toId}
          />
        );
      })}
    </svg>
  );
}
