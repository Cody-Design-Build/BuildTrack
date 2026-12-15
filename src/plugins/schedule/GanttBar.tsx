// Interactive Gantt bar: drag body to move dates, drag left/right edges to resize start/finish,
// or click without dragging to open the editor.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { fmtDate } from '../../model';
import type { ScheduleItem } from './items';
import { applyBarDrag, DAY_MS, parseYmd, type BarDragMode } from './rules';

export interface GanttBarProps {
  entry: ScheduleItem;
  from: number;
  zoom: number;
  className: string;
  label: string;
  title: string;
  editable?: boolean;
  onClick: () => void;
  onDatesChange?: (entryId: string, start: string, end: string) => void;
}

interface DragState {
  mode: BarDragMode;
  startClientX: number;
  deltaDays: number;
  moved: boolean;
}

export function GanttBar({
  entry,
  from,
  zoom,
  className,
  label,
  title,
  editable = false,
  onClick,
  onDatesChange,
}: GanttBarProps) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const skipClickRef = useRef(false);
  const latestProps = useRef({ entry, zoom, onDatesChange, onClick });
  latestProps.current = { entry, zoom, onDatesChange, onClick };

  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur) return;
      const dx = e.clientX - cur.startClientX;
      const moved = cur.moved || Math.abs(dx) >= 4;
      const deltaDays = moved ? Math.round(dx / latestProps.current.zoom) : 0;
      if (moved === cur.moved && deltaDays === cur.deltaDays) return;
      const next: DragState = { ...cur, moved, deltaDays };
      dragRef.current = next;
      setDrag(next);
    };
    const finish = (commit: boolean) => {
      const cur = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!cur) return;
      if (cur.moved) {
        skipClickRef.current = true;
        window.setTimeout(() => {
          skipClickRef.current = false;
        }, 0);
        if (commit && cur.deltaDays !== 0 && latestProps.current.onDatesChange) {
          const updated = applyBarDrag(latestProps.current.entry, cur.mode, cur.deltaDays);
          if (updated.start !== latestProps.current.entry.start || updated.end !== latestProps.current.entry.end) {
            latestProps.current.onDatesChange(latestProps.current.entry.id, updated.start, updated.end);
          }
        }
      }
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
  }, [Boolean(drag)]);

  const startDrag = (mode: BarDragMode) => (e: ReactPointerEvent) => {
    if (!editable || !onDatesChange || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const next: DragState = { mode, startClientX: e.clientX, deltaDays: 0, moved: false };
    dragRef.current = next;
    setDrag(next);
  };

  const preview = drag && drag.moved ? applyBarDrag(entry, drag.mode, drag.deltaDays) : { start: entry.start, end: entry.end };
  const left = ((parseYmd(preview.start) - from) / DAY_MS) * zoom;
  const width = Math.max(zoom, ((parseYmd(preview.end) - parseYmd(preview.start)) / DAY_MS + 1) * zoom);
  const isDragging = Boolean(drag?.moved);

  const rangeBadge =
    preview.start === preview.end ? fmtDate(preview.start) : `${fmtDate(preview.start)} – ${fmtDate(preview.end)}`;

  return (
    <div
      role="button"
      tabIndex={0}
      className={`${className}${editable ? ' is-draggable' : ''}${isDragging ? ' is-dragging' : ''}`}
      style={{ left, width }}
      title={editable ? `${title} · Drag to move, drag edges to resize, click to edit` : title}
      aria-label={title}
      onPointerDown={startDrag('move')}
      onClick={() => {
        if (skipClickRef.current) return;
        onClick();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
    >
      <span className="g-prog" style={{ width: `${entry.progress}%` }} />
      <span className="g-bar-label">{label}</span>
      {editable && onDatesChange && (
        <>
          <span
            className="g-handle g-handle-start"
            data-handle="start"
            aria-label={`Resize start of ${entry.name}`}
            onPointerDown={startDrag('resize-start')}
            onClick={(e) => e.stopPropagation()}
          />
          <span
            className="g-handle g-handle-end"
            data-handle="end"
            aria-label={`Resize finish of ${entry.name}`}
            onPointerDown={startDrag('resize-end')}
            onClick={(e) => e.stopPropagation()}
          />
        </>
      )}
      {isDragging && <span className="g-drag-tip">{rangeBadge}</span>}
    </div>
  );
}
