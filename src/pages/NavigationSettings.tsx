// Settings → Navigation: per-user customization of the left sidebar menu.
// Reorder items, turn items on or off, and add, move, or remove dividing lines.
import { useMemo, useState, type DragEvent } from 'react';
import { ArrowDown, ArrowUp, GripVertical, Minus, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { useSidebarPreferences } from '../components/useSidebarNav';
import {
  addSidebarDivider,
  moveSidebarEntry,
  removeSidebarDivider,
  resolveRenderedSidebar,
  toggleSidebarItem,
  type SidebarPreferences,
} from '../sidebarNav';
import { SettingsCard } from './SettingsCard';

/** Picks a sensible default insertion spot between two visible items so a newly added divider shows up right away. */
function pickDividerInsertIndex(prefs: SidebarPreferences): number {
  const { entries } = prefs;
  const hidden = new Set(prefs.hidden);
  const isVisibleItem = (idx: number) => {
    const e = entries[idx];
    return e?.kind === 'item' && !hidden.has(e.to);
  };
  for (let i = entries.length - 1; i >= 1; i -= 1) {
    if (isVisibleItem(i) && isVisibleItem(i - 1)) {
      return i;
    }
  }
  return entries.length;
}

export function NavigationSettings() {
  const { available, preferences, isDefault, setPreferences, resetPreferences } = useSidebarPreferences();
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  const byPath = useMemo(() => new Map(available.map((item) => [item.to, item] as const)), [available]);
  const hiddenSet = useMemo(() => new Set(preferences.hidden), [preferences.hidden]);

  // Track which dividers actually render in the sidebar (non-leading, non-trailing, non-adjacent).
  const activeDividerIds = useMemo(() => {
    const rendered = resolveRenderedSidebar(preferences, available);
    return new Set(
      rendered
        .filter((e): e is { kind: 'divider'; id: string } => e.kind === 'divider')
        .map((e) => e.id),
    );
  }, [preferences, available]);

  const handleMove = (fromIndex: number, toIndex: number) => {
    setPreferences(moveSidebarEntry(preferences, fromIndex, toIndex));
  };

  const handleToggle = (to: string, visible: boolean) => {
    setPreferences(toggleSidebarItem(preferences, to, visible));
  };

  const handleAddDivider = () => {
    const insertAt = pickDividerInsertIndex(preferences);
    const { prefs } = addSidebarDivider(preferences, insertAt);
    setPreferences(prefs);
  };

  const handleRemoveDivider = (id: string) => {
    setPreferences(removeSidebarDivider(preferences, id));
  };

  const handleDragStart = (index: number) => (e: DragEvent<HTMLDivElement>) => {
    setDragIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(index));
  };

  const handleDragOver = (index: number) => (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (overIndex !== index) setOverIndex(index);
  };

  const handleDrop = (targetIndex: number) => (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const from = dragIndex ?? Number(e.dataTransfer.getData('text/plain'));
    setDragIndex(null);
    setOverIndex(null);
    if (Number.isInteger(from) && from !== targetIndex) {
      handleMove(from, targetIndex);
    }
  };

  const handleDragEnd = () => {
    setDragIndex(null);
    setOverIndex(null);
  };

  const visibleCount = available.filter((i) => !hiddenSet.has(i.to)).length;

  return (
    <SettingsCard
      title="Left menu"
      note="Personal to your account on this device. Drag or use the arrows to reorder items, switch off items you don’t use, or add dividing lines to group your sidebar. Hiding an item only removes it from your menu — its page and links still work."
      action={
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={handleAddDivider}>
            <Plus className="size-3.5" /> Add divider
          </Button>
          {!isDefault && (
            <Button type="button" variant="outline" size="sm" onClick={resetPreferences}>
              <RotateCcw className="size-3.5" /> Reset to defaults
            </Button>
          )}
        </div>
      }
    >
      <div className="flex flex-col gap-1.5" role="list" aria-label="Left menu items">
        {preferences.entries.map((entry, idx) => {
          const isFirst = idx === 0;
          const isLast = idx === preferences.entries.length - 1;
          const isDragging = dragIndex === idx;
          const isDropTarget = overIndex === idx && dragIndex !== null && dragIndex !== idx;

          if (entry.kind === 'divider') {
            const showsInSidebar = activeDividerIds.has(entry.id);
            return (
              <div
                key={entry.id}
                role="listitem"
                draggable
                onDragStart={handleDragStart(idx)}
                onDragOver={handleDragOver(idx)}
                onDrop={handleDrop(idx)}
                onDragEnd={handleDragEnd}
                className={cn(
                  'flex items-center gap-2 rounded-lg border border-dashed border-border bg-muted/40 px-2.5 py-2 transition-colors',
                  isDragging && 'opacity-50',
                  isDropTarget && 'border-primary bg-primary/5',
                )}
              >
                <span className="cursor-grab text-muted-foreground active:cursor-grabbing" aria-hidden="true">
                  <GripVertical className="size-4" />
                </span>
                <Minus className="size-4 shrink-0 text-muted-foreground" />
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span className="text-xs font-medium text-muted-foreground">Dividing line</span>
                  <div className="h-px flex-1 bg-border" />
                  {!showsInSidebar && (
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      Move between visible items to show
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 text-muted-foreground"
                    disabled={isFirst}
                    onClick={() => handleMove(idx, idx - 1)}
                    aria-label="Move dividing line up"
                  >
                    <ArrowUp className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 text-muted-foreground"
                    disabled={isLast}
                    onClick={() => handleMove(idx, idx + 1)}
                    aria-label="Move dividing line down"
                  >
                    <ArrowDown className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 text-muted-foreground hover:text-destructive"
                    onClick={() => handleRemoveDivider(entry.id)}
                    aria-label="Remove dividing line"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
            );
          }

          const item = byPath.get(entry.to);
          if (!item) return null;
          const Icon = item.icon;
          const visible = !hiddenSet.has(item.to);

          return (
            <div
              key={item.to}
              role="listitem"
              draggable
              onDragStart={handleDragStart(idx)}
              onDragOver={handleDragOver(idx)}
              onDrop={handleDrop(idx)}
              onDragEnd={handleDragEnd}
              className={cn(
                'flex items-center gap-2.5 rounded-lg border border-border bg-card px-2.5 py-2 transition-colors',
                !visible && 'bg-muted/30 opacity-70',
                isDragging && 'opacity-50',
                isDropTarget && 'border-primary bg-primary/5',
              )}
            >
              <span className="cursor-grab text-muted-foreground active:cursor-grabbing" aria-hidden="true">
                <GripVertical className="size-4" />
              </span>
              <Icon className={cn('size-[18px] shrink-0', visible ? 'text-foreground' : 'text-muted-foreground')} strokeWidth={1.9} />
              <div className="min-w-0 flex-1">
                <span className={cn('text-sm font-medium', visible ? 'text-foreground' : 'text-muted-foreground line-through')}>
                  {item.label}
                </span>
                {!visible && <span className="ml-2 text-xs text-muted-foreground">Hidden</span>}
              </div>
              <div className="flex items-center gap-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground"
                  disabled={isFirst}
                  onClick={() => handleMove(idx, idx - 1)}
                  aria-label={`Move ${item.label} up`}
                >
                  <ArrowUp className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground"
                  disabled={isLast}
                  onClick={() => handleMove(idx, idx + 1)}
                  aria-label={`Move ${item.label} down`}
                >
                  <ArrowDown className="size-3.5" />
                </Button>
              </div>
              <Switch
                checked={visible}
                onCheckedChange={(checked) => handleToggle(item.to, checked)}
                aria-label={`Show ${item.label} in left menu`}
              />
            </div>
          );
        })}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          Showing {visibleCount} of {available.length} menu items.
        </span>
        <span>Settings always stays pinned at the bottom of the sidebar.</span>
      </div>
    </SettingsCard>
  );
}
