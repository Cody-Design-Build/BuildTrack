// Interactive Gantt bar:
// - Drag body to move dates; drag inner left/right edges to resize start/finish; click to edit.
// - Hover reveals circular Finish-to-Start link handles just outside both ends for drag-to-link.
// - Labels always render cleanly to the right of the bar (never clipped inside) with space for connectors.
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { Check } from 'lucide-react';
import type { Slot } from '../../colors';
import { fmtDate } from '../../model';
import type { ScheduleItem } from './items';
import { applyBarDrag, DAY_MS, parseYmd, type BarDragMode } from './rules';

export type BarLinkVisualState = 'source-start' | 'source-end' | 'valid-target' | 'hover-valid' | 'hover-invalid';

export interface GanttBarProps {
  entry: ScheduleItem;
  from: number;
  zoom: number;
  className: string;
  colorSlot: Slot;
  label: string;
  title: string;
  editable?: boolean;
  overrideDates?: { start: string; end: string };
  isCascading?: boolean;
  isLinkedHighlight?: boolean;
  linkState?: BarLinkVisualState | null;
  onClick: () => void;
  onDragPreview?: (entryId: string, mode: BarDragMode, deltaDays: number) => void;
  onDragCommit?: (entryId: string, mode: BarDragMode, deltaDays: number) => void;
  onDragEnd?: () => void;
  onLinkStart?: (entryId: string, side: 'start' | 'end', e: ReactPointerEvent) => void;
  onHoverChange?: (entryId: string | null) => void;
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
  colorSlot,
  label,
  title,
  editable = false,
  overrideDates,
  isCascading = false,
  isLinkedHighlight = false,
  linkState = null,
  onClick,
  onDragPreview,
  onDragCommit,
  onDragEnd,
  onLinkStart,
  onHoverChange,
}: GanttBarProps) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const skipClickRef = useRef(false);
  const latestProps = useRef({ entry, zoom, onDragPreview, onDragCommit, onDragEnd, onClick });
  latestProps.current = { entry, zoom, onDragPreview, onDragCommit, onDragEnd, onClick };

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
      if (moved) {
        latestProps.current.onDragPreview?.(latestProps.current.entry.id, next.mode, next.deltaDays);
      }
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
        if (commit && cur.deltaDays !== 0) {
          latestProps.current.onDragCommit?.(latestProps.current.entry.id, cur.mode, cur.deltaDays);
        }
      }
      latestProps.current.onDragEnd?.();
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

  const canDrag = editable && Boolean(onDragCommit);
  const canLink = editable && Boolean(onLinkStart);

  const beginLink = (side: 'start' | 'end') => (e: ReactPointerEvent) => {
    if (!canLink || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    skipClickRef.current = true;
    const clearSkip = () => {
      window.setTimeout(() => {
        skipClickRef.current = false;
      }, 0);
    };
    window.addEventListener('pointerup', clearSkip, { once: true });
    window.addEventListener('pointercancel', clearSkip, { once: true });
    onLinkStart!(entry.id, side, e);
  };

  const startDrag = (mode: BarDragMode) => (e: ReactPointerEvent) => {
    if (!canDrag || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const next: DragState = { mode, startClientX: e.clientX, deltaDays: 0, moved: false };
    dragRef.current = next;
    setDrag(next);
  };

  const preview =
    overrideDates ??
    (drag && drag.moved ? applyBarDrag(entry, drag.mode, drag.deltaDays) : { start: entry.start, end: entry.end });
  const left = ((parseYmd(preview.start) - from) / DAY_MS) * zoom;
  const width = Math.max(zoom, ((parseYmd(preview.end) - parseYmd(preview.start)) / DAY_MS + 1) * zoom);
  const isDragging = Boolean(drag?.moved);
  const isComplete = entry.progress === 100;

  const rangeBadge =
    preview.start === preview.end ? fmtDate(preview.start) : `${fmtDate(preview.start)} – ${fmtDate(preview.end)}`;

  const barStyle = {
    left,
    width,
    '--bar-c': `var(--c-${colorSlot})`,
  } as CSSProperties;

  return (
    <div
      role="button"
      tabIndex={0}
      data-entry-id={entry.id}
      data-editable={editable ? 'true' : 'false'}
      data-color-slot={colorSlot}
      data-label-pos="outside"
      className={[
        className,
        canDrag ? 'is-draggable' : '',
        canLink ? 'is-linkable' : '',
        isDragging ? 'is-dragging' : '',
        isCascading && !isDragging ? 'is-cascading' : '',
        isLinkedHighlight ? 'is-linked' : '',
        isComplete ? 'is-complete' : '',
        linkState ? `is-link-${linkState}` : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={barStyle}
      title={canDrag ? `${title} · Drag bar to move, drag edges to resize, drag outer dots to link, click to edit` : title}
      aria-label={title}
      onPointerDown={startDrag('move')}
      onPointerEnter={() => onHoverChange?.(entry.id)}
      onPointerLeave={() => onHoverChange?.(null)}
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
      <span className="g-bar-pill">
        <span className="g-prog" style={{ width: `${entry.progress}%` }} />
      </span>
      <span className="g-bar-label is-outside">
        {isComplete && <Check size={12} className="g-bar-check" aria-hidden="true" />}
        <span>{label}</span>
      </span>
      {canDrag && (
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
      {canLink && (
        <>
          <span
            className={`g-link-handle g-link-start${linkState === 'source-start' ? ' is-active' : ''}`}
            data-link-handle="start"
            data-entry-id={entry.id}
            role="button"
            tabIndex={-1}
            aria-label={`Link predecessor before ${entry.name}`}
            title={`Drag to link a predecessor before ${entry.name}`}
            onPointerDown={beginLink('start')}
            onClick={(e) => e.stopPropagation()}
          />
          <span
            className={`g-link-handle g-link-end${linkState === 'source-end' ? ' is-active' : ''}`}
            data-link-handle="end"
            data-entry-id={entry.id}
            role="button"
            tabIndex={-1}
            aria-label={`Link successor after ${entry.name}`}
            title={`Drag to link work that follows ${entry.name}`}
            onPointerDown={beginLink('end')}
            onClick={(e) => e.stopPropagation()}
          />
        </>
      )}
      {isDragging && <span className="g-drag-tip">{rangeBadge}</span>}
    </div>
  );
}
