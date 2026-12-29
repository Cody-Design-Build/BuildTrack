// Reusable view presets, personal saved views (localStorage), and composable multi-level Group & Sort controls.
import { useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Bookmark,
  BookmarkPlus,
  ChevronsDownUp,
  ChevronsUpDown,
  Layers,
  Plus,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { ProcurementViewPreset, SavedProcurementView, SortSpec } from './grouping';

const SAVED_VIEWS_STORAGE_KEY = 'buildtrack-procurement-views-v1';

export function loadSavedProcurementViews(): SavedProcurementView[] {
  try {
    const raw = localStorage.getItem(SAVED_VIEWS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveProcurementViews(views: SavedProcurementView[]) {
  try {
    localStorage.setItem(SAVED_VIEWS_STORAGE_KEY, JSON.stringify(views));
  } catch {
    // Ignore storage quota / private-mode errors
  }
}

/** One-click built-in view presets + personal saved views strip. */
export function ViewPresetStrip({
  presets,
  savedViews,
  activePresetId,
  onSelectPreset,
  onSelectSaved,
  onSaveCurrent,
  onDeleteSaved,
}: {
  presets: ProcurementViewPreset[];
  savedViews: SavedProcurementView[];
  activePresetId: string | null;
  onSelectPreset: (preset: ProcurementViewPreset) => void;
  onSelectSaved: (view: SavedProcurementView) => void;
  onSaveCurrent: (name: string) => void;
  onDeleteSaved: (id: string) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [draftName, setDraftName] = useState('');

  const commitSave = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draftName.trim();
    if (!trimmed) return;
    onSaveCurrent(trimmed);
    setDraftName('');
    setSaving(false);
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-xs font-medium text-muted-foreground">Views:</span>
      {presets.map((p) => (
        <button
          key={p.id}
          type="button"
          title={p.description}
          onClick={() => onSelectPreset(p)}
          className={cn(
            'inline-flex h-7 items-center rounded-full border px-2.5 text-xs font-medium transition-colors',
            activePresetId === p.id
              ? 'border-primary bg-primary/10 text-primary'
              : 'border-border bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground',
          )}
        >
          {p.name}
        </button>
      ))}

      {savedViews.map((v) => (
        <span
          key={v.id}
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-full border pl-2.5 pr-1 text-xs font-medium transition-colors',
            activePresetId === v.id
              ? 'border-primary bg-primary/10 text-primary'
              : 'border-border bg-card text-foreground hover:bg-muted/60',
          )}
        >
          <button
            type="button"
            className="inline-flex items-center gap-1"
            onClick={() => onSelectSaved(v)}
            title={`Saved view: ${v.name}`}
          >
            <Bookmark className="size-3 shrink-0 opacity-70" />
            <span>{v.name}</span>
          </button>
          <button
            type="button"
            aria-label={`Delete saved view ${v.name}`}
            onClick={() => onDeleteSaved(v.id)}
            className="rounded-full p-0.5 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
          >
            <X className="size-3" />
          </button>
        </span>
      ))}

      {saving ? (
        <form onSubmit={commitSave} className="inline-flex items-center gap-1">
          <input
            autoFocus
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            placeholder="View name…"
            aria-label="New saved view name"
            className="h-7 w-36 rounded-md border bg-card px-2 text-xs text-foreground outline-none focus:border-primary"
          />
          <Button type="submit" size="sm" className="h-7 px-2 text-xs" disabled={!draftName.trim()}>
            Save
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 px-1.5 text-xs"
            onClick={() => {
              setSaving(false);
              setDraftName('');
            }}
          >
            <X className="size-3.5" />
          </Button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setSaving(true)}
          className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed border-border px-2.5 text-xs text-muted-foreground transition-colors hover:border-primary hover:text-primary"
        >
          <BookmarkPlus className="size-3.5" /> Save view
        </button>
      )}
    </div>
  );
}

/**
 * Composable multi-level Group By (up to 3 levels) + multi-level Sort By (up to 3 levels) bar.
 * Reused in both ProcurementView and PrintSheetDialog.
 */
export function GroupSortControls<GF extends string, SF extends string>({
  groupBy,
  onGroupByChange,
  groupFields,
  sortBy,
  onSortByChange,
  sortFields,
  maxGroupLevels = 3,
  maxSortLevels = 3,
  compact = false,
  hasGroups = false,
  allCollapsed = false,
  onToggleAllCollapsed,
}: {
  groupBy: GF[];
  onGroupByChange: (next: GF[]) => void;
  groupFields: { id: GF; label: string }[];
  sortBy: SortSpec<SF>[];
  onSortByChange: (next: SortSpec<SF>[]) => void;
  sortFields: { id: SF; label: string }[];
  maxGroupLevels?: number;
  maxSortLevels?: number;
  compact?: boolean;
  hasGroups?: boolean;
  allCollapsed?: boolean;
  onToggleAllCollapsed?: () => void;
}) {
  const availableGroupFields = groupFields.filter((f) => !groupBy.includes(f.id));
  const availableSortFields = sortFields.filter((f) => !sortBy.some((s) => s.field === f.id));

  const moveGroup = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= groupBy.length) return;
    const next = [...groupBy];
    [next[index], next[target]] = [next[target], next[index]];
    onGroupByChange(next);
  };

  const replaceGroup = (index: number, field: GF) => {
    const next = groupBy.map((f, i) => (i === index ? field : f));
    onGroupByChange(next);
  };

  const removeGroup = (index: number) => {
    onGroupByChange(groupBy.filter((_, i) => i !== index));
  };

  const addGroup = (field: GF) => {
    if (!field || groupBy.includes(field) || groupBy.length >= maxGroupLevels) return;
    onGroupByChange([...groupBy, field]);
  };

  const toggleSortDir = (index: number) => {
    onSortByChange(
      sortBy.map((s, i) => (i === index ? { ...s, dir: s.dir === 'asc' ? 'desc' : 'asc' } : s)),
    );
  };

  const replaceSortField = (index: number, field: SF) => {
    onSortByChange(sortBy.map((s, i) => (i === index ? { ...s, field } : s)));
  };

  const removeSort = (index: number) => {
    onSortByChange(sortBy.filter((_, i) => i !== index));
  };

  const addSort = (field: SF) => {
    if (!field || sortBy.some((s) => s.field === field) || sortBy.length >= maxSortLevels) return;
    onSortByChange([...sortBy, { field, dir: 'asc' }]);
  };

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border bg-muted/25 px-3 py-2',
        compact && 'px-2.5 py-1.5',
      )}
    >
      {/* Multi-level Group By */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
          <Layers className="size-3.5" /> Group:
        </span>

        {groupBy.length === 0 && <span className="text-xs text-muted-foreground">None</span>}

        {groupBy.map((field, idx) => (
          <div key={`${field}-${idx}`} className="inline-flex items-center gap-1">
            {idx > 0 && <span className="text-xs text-muted-foreground">→</span>}
            <div className="inline-flex h-7 items-center rounded-md border bg-card pl-1.5 pr-0.5 text-xs">
              <select
                aria-label={`Group level ${idx + 1}`}
                value={field}
                onChange={(e) => replaceGroup(idx, e.target.value as GF)}
                className="h-6 w-auto bg-transparent pr-1 text-xs font-medium text-foreground outline-none"
              >
                {groupFields
                  .filter((f) => f.id === field || !groupBy.includes(f.id))
                  .map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
              </select>
              {idx > 0 && (
                <button
                  type="button"
                  title="Move group level earlier"
                  aria-label={`Move group level ${idx + 1} earlier`}
                  onClick={() => moveGroup(idx, -1)}
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <ArrowLeft className="size-3" />
                </button>
              )}
              {idx < groupBy.length - 1 && (
                <button
                  type="button"
                  title="Move group level later"
                  aria-label={`Move group level ${idx + 1} later`}
                  onClick={() => moveGroup(idx, 1)}
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <ArrowRight className="size-3" />
                </button>
              )}
              <button
                type="button"
                title="Remove group level"
                aria-label={`Remove group level ${idx + 1}`}
                onClick={() => removeGroup(idx)}
                className="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              >
                <X className="size-3" />
              </button>
            </div>
          </div>
        ))}

        {groupBy.length < maxGroupLevels && availableGroupFields.length > 0 && (
          <label className="inline-flex h-7 items-center gap-1 rounded-md border border-dashed bg-card/60 px-2 text-xs text-muted-foreground hover:border-primary hover:text-primary">
            <Plus className="size-3 shrink-0" />
            <select
              aria-label="Add group level"
              value=""
              onChange={(e) => addGroup(e.target.value as GF)}
              className="h-6 w-auto cursor-pointer bg-transparent text-xs outline-none"
            >
              <option value="">{groupBy.length === 0 ? 'Add group' : 'Sub-group'}</option>
              {availableGroupFields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {/* Divider */}
      <div className="hidden h-4 w-px bg-border sm:block" />

      {/* Multi-level Sort By */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
          <ArrowUpDown className="size-3.5" /> Sort:
        </span>

        {sortBy.map((spec, idx) => (
          <div key={`${spec.field}-${idx}`} className="inline-flex items-center gap-1">
            {idx > 0 && <span className="text-xs text-muted-foreground">then</span>}
            <div className="inline-flex h-7 items-center rounded-md border bg-card pl-1.5 pr-0.5 text-xs">
              <select
                aria-label={`Sort level ${idx + 1}`}
                value={spec.field}
                onChange={(e) => replaceSortField(idx, e.target.value as SF)}
                className="h-6 w-auto bg-transparent pr-1 text-xs font-medium text-foreground outline-none"
              >
                {sortFields
                  .filter((f) => f.id === spec.field || !sortBy.some((s) => s.field === f.id))
                  .map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                title={spec.dir === 'asc' ? 'Ascending (click to reverse)' : 'Descending (click to reverse)'}
                aria-label={`Toggle sort direction for ${spec.field}`}
                onClick={() => toggleSortDir(idx)}
                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {spec.dir === 'asc' ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}
              </button>
              {sortBy.length > 1 && (
                <button
                  type="button"
                  title="Remove sort rule"
                  aria-label={`Remove sort rule ${idx + 1}`}
                  onClick={() => removeSort(idx)}
                  className="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                >
                  <X className="size-3" />
                </button>
              )}
            </div>
          </div>
        ))}

        {sortBy.length < maxSortLevels && availableSortFields.length > 0 && (
          <label className="inline-flex h-7 items-center gap-1 rounded-md border border-dashed bg-card/60 px-2 text-xs text-muted-foreground hover:border-primary hover:text-primary">
            <Plus className="size-3 shrink-0" />
            <select
              aria-label="Add sort rule"
              value=""
              onChange={(e) => addSort(e.target.value as SF)}
              className="h-6 w-auto cursor-pointer bg-transparent text-xs outline-none"
            >
              <option value="">Then by</option>
              {availableSortFields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {/* Expand / Collapse all button when grouped */}
      {hasGroups && onToggleAllCollapsed && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="ml-auto h-7 px-2 text-xs text-muted-foreground"
          onClick={onToggleAllCollapsed}
        >
          {allCollapsed ? (
            <>
              <ChevronsUpDown className="size-3.5" /> Expand all
            </>
          ) : (
            <>
              <ChevronsDownUp className="size-3.5" /> Collapse all
            </>
          )}
        </Button>
      )}
    </div>
  );
}
