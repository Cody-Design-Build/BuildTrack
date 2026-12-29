// A bid package's Scope view: package details, scope of work, optional items to price, and files for bidders.
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, FileText, Import, Plus, Trash2 } from 'lucide-react';
import { changeAttachments } from '../../components/attach';
import { Field } from '../../components/Forms';
import { Attachments } from '../../components/Attachments';
import { Button } from '@/components/ui/button';
import { useStoreOf } from '../../store';
import { uid, fmtDate } from '../../model';
import { sortCostCodes } from '../../core/money-in/cost-codes';
import type { BidItem, BidPackage, BidsDb } from './types';
import { editPackage, isPackageOpen } from './bids';
import { ImportDialog } from './ImportDialog';

const COMMON_UNITS = ['lump', 'ea', 'sf', 'lf', 'hr', 'day', 'allow'];

export function ScopeView({
  pkg,
  bidCount,
  onGoBids,
  onGoDocument,
}: {
  pkg: BidPackage;
  bidCount?: number;
  onGoBids?: () => void;
  onGoDocument?: () => void;
}) {
  const { db, update } = useStoreOf<BidsDb>();
  const editable = isPackageOpen(pkg);
  const [importing, setImporting] = useState(false);
  const [focusItemId, setFocusItemId] = useState<string | null>(null);
  const edit = (fn: (p: BidPackage) => Partial<BidPackage>) => update((d) => editPackage(d, pkg.id, fn));
  const setItem = (id: string, patch: Partial<BidItem>) =>
    edit((p) => ({ items: p.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) }));
  const costCodes = sortCostCodes(db.costCodes);
  const code = db.costCodes.find((c) => c.id === pkg.costCodeId);

  const addItem = () => {
    const id = uid('bi');
    edit((p) => ({ items: [...p.items, { id, description: '', quantity: 1, unit: 'lump' }] }));
    setFocusItemId(id);
  };

  return (
    <div className="b-wrap">
      <section className="card mb-4">
        <div className="card-head">
          <h2>Package details</h2>
          {!editable && <span className="ml-auto text-xs text-muted-foreground">Locked while {pkg.status.toLowerCase()}</span>}
        </div>
        <div className="card-body grid gap-4 sm:grid-cols-3">
          <Field label="Title">
            {editable ? (
              <BlurTextInput
                value={pkg.title}
                placeholder="e.g. Electrical — whole house"
                ariaLabel="Package title"
                onSave={(v) => edit(() => ({ title: v }))}
              />
            ) : (
              <div className="py-1.5 text-sm font-medium">{pkg.title || <span className="muted">Untitled</span>}</div>
            )}
          </Field>
          <Field label="Trade (cost code)">
            {editable ? (
              <select
                className="b-input w-full"
                value={pkg.costCodeId}
                onChange={(e) => edit(() => ({ costCodeId: e.target.value }))}
              >
                <option value="">None</option>
                {costCodes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.number} {c.name}
                  </option>
                ))}
              </select>
            ) : (
              <div className="py-1.5 text-sm">{code ? `${code.number} ${code.name}` : '—'}</div>
            )}
          </Field>
          <Field label="Bids due">
            {editable ? (
              <input
                type="date"
                className="b-input w-full"
                value={pkg.due}
                onChange={(e) => edit(() => ({ due: e.target.value }))}
              />
            ) : (
              <div className="py-1.5 text-sm">{fmtDate(pkg.due) || '—'}</div>
            )}
          </Field>
        </div>
      </section>

      <section className="card mb-4">
        <div className="card-head">
          <h2>Scope of work</h2>
          <span className="ml-auto text-xs text-muted-foreground">Shown on the bid request PDF sent to subs</span>
        </div>
        <div className="card-body">
          {editable ? (
            <ScopeBox value={pkg.scope} onSave={(v) => edit(() => ({ scope: v }))} />
          ) : (
            <div className="whitespace-pre-wrap text-sm">{pkg.scope || <span className="muted">No scope written.</span>}</div>
          )}
        </div>
      </section>

      <section className="card mb-4">
        <div className="card-head">
          <h2>Items to price</h2>
          <span className="ml-auto text-xs text-muted-foreground">
            Optional breakdown · your budget costs are never shown to subs
          </span>
        </div>
        {pkg.items.length === 0 ? (
          <div className="card-body flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              Leave blank for a single lump-sum quote, or add line items you want each sub to price separately.
            </p>
            {editable && (
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" onClick={addItem}>
                  <Plus className="size-3.5" /> Add item
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setImporting(true)}>
                  <Import className="size-3.5" /> Import from budget
                </Button>
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="table-wrap">
              <table className="grid-table bt-table">
                <thead>
                  <tr>
                    <th>Description</th>
                    <th className="num w-28">Qty</th>
                    <th className="w-32">Unit</th>
                    {editable && <th className="w-11" aria-label="Actions" />}
                  </tr>
                </thead>
                <tbody>
                  {pkg.items.map((i) => (
                    <ItemRow
                      key={i.id}
                      item={i}
                      editable={editable}
                      autoFocus={focusItemId === i.id}
                      onFocused={() => setFocusItemId(null)}
                      onChange={(patch) => setItem(i.id, patch)}
                      onRemove={() => edit((p) => ({ items: p.items.filter((x) => x.id !== i.id) }))}
                    />
                  ))}
                </tbody>
              </table>
            </div>
            <datalist id="bid-item-units">
              {COMMON_UNITS.map((u) => (
                <option key={u} value={u} />
              ))}
            </datalist>
            {editable && (
              <div className="card-body flex flex-wrap gap-2 pt-3">
                <Button type="button" size="sm" variant="outline" onClick={addItem}>
                  <Plus className="size-3.5" /> Add item
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setImporting(true)}>
                  <Import className="size-3.5" /> Import from budget
                </Button>
              </div>
            )}
          </>
        )}
      </section>

      <section className="card mb-4">
        <div className="card-head">
          <h2>Files for bidders</h2>
          <span className="ml-auto text-xs text-muted-foreground">Plans, specs &amp; site photos</span>
        </div>
        <div className="card-body">
          <Attachments
            files={pkg.attachments}
            place={{ record: { collection: 'bidPackages', id: pkg.id }, job: pkg.jobId }}
            onChange={(change) =>
              update((d) =>
                changeAttachments(
                  d,
                  d.bidPackages.find((p) => p.id === pkg.id)?.attachments,
                  change,
                  (next) => editPackage(d, pkg.id, () => ({ attachments: next })),
                ),
              )
            }
            hint="Plans, specs and photos. Include them when emailing the bid PDF or attach them in the Document tab."
          />
        </div>
      </section>

      {(onGoBids || onGoDocument) && (
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          {onGoDocument && (
            <Button type="button" variant="outline" onClick={onGoDocument}>
              <FileText className="size-4" /> Preview bid sheet
            </Button>
          )}
          {onGoBids && (
            <Button type="button" onClick={onGoBids}>
              {bidCount && bidCount > 0 ? `Go to Bids (${bidCount})` : 'Next: Invite subcontractors'}
              <ArrowRight className="size-4" />
            </Button>
          )}
        </div>
      )}

      {importing && <ImportDialog pkg={pkg} onClose={() => setImporting(false)} />}
    </div>
  );
}

function BlurTextInput({
  value,
  placeholder,
  ariaLabel,
  onSave,
}: {
  value: string;
  placeholder?: string;
  ariaLabel: string;
  onSave: (v: string) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const trimmed = text.trim();
    if (trimmed !== value) onSave(trimmed);
  };
  return (
    <input
      className="b-input w-full"
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          setText(value);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

function ItemRow({
  item,
  editable,
  autoFocus,
  onFocused,
  onChange,
  onRemove,
}: {
  item: BidItem;
  editable: boolean;
  autoFocus: boolean;
  onFocused: () => void;
  onChange: (patch: Partial<BidItem>) => void;
  onRemove: () => void;
}) {
  const [desc, setDesc] = useState(item.description);
  const [qty, setQty] = useState(String(item.quantity));
  const [unit, setUnit] = useState(item.unit);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => setDesc(item.description), [item.description]);
  useEffect(() => setQty(String(item.quantity)), [item.quantity]);
  useEffect(() => setUnit(item.unit), [item.unit]);
  useEffect(() => {
    if (autoFocus && inputRef.current) {
      inputRef.current.focus();
      onFocused();
    }
  }, [autoFocus, onFocused]);

  const commitDesc = () => {
    if (desc !== item.description) onChange({ description: desc });
  };
  const commitQty = () => {
    const n = Number(qty);
    const valid = Number.isFinite(n) && n >= 0 ? n : item.quantity;
    setQty(String(valid));
    if (valid !== item.quantity) onChange({ quantity: valid });
  };
  const commitUnit = () => {
    const cleaned = unit.trim() || 'lump';
    setUnit(cleaned);
    if (cleaned !== item.unit) onChange({ unit: cleaned });
  };

  return (
    <tr>
      <td className="bt-wrap">
        {editable ? (
          <input
            ref={inputRef}
            className="b-input h-8 w-full text-sm"
            aria-label="Item description"
            placeholder="Describe the scope item…"
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            onBlur={commitDesc}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                setDesc(item.description);
                e.currentTarget.blur();
              }
            }}
          />
        ) : (
          item.description || <span className="muted">Untitled item</span>
        )}
      </td>
      <td className="num">
        {editable ? (
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            className="b-input h-8 w-24 text-right text-sm tabular-nums"
            aria-label="Quantity"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            onBlur={commitQty}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
        ) : (
          item.quantity
        )}
      </td>
      <td>
        {editable ? (
          <input
            className="b-input h-8 w-28 text-sm"
            aria-label="Unit"
            list="bid-item-units"
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
            onBlur={commitUnit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
        ) : (
          item.unit
        )}
      </td>
      {editable && (
        <td className="center">
          <button
            type="button"
            className="icon-btn"
            aria-label="Remove item"
            title="Remove item"
            onClick={onRemove}
          >
            <Trash2 size={14} />
          </button>
        </td>
      )}
    </tr>
  );
}

function ScopeBox({ value, onSave }: { value: string; onSave: (s: string) => void }) {
  const [text, setText] = useState(value);
  const [justSaved, setJustSaved] = useState(false);
  useEffect(() => setText(value), [value]);
  const dirty = text !== value;

  const commit = () => {
    if (!dirty) return;
    onSave(text);
    setJustSaved(true);
    window.setTimeout(() => setJustSaved(false), 1800);
  };

  return (
    <div className="flex flex-col gap-2">
      <textarea
        className="b-input min-h-40 w-full resize-y leading-relaxed"
        aria-label="Scope of work"
        placeholder="What the sub is pricing: the work, where, what's supplied by whom, standards, schedule…"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
      />
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          {dirty ? (
            'Unsaved changes — click Save or leave the field'
          ) : justSaved ? (
            <span className="inline-flex items-center gap-1 text-[var(--success-strong)]">
              <Check className="size-3.5" /> Saved
            </span>
          ) : (
            'Auto-saves when you finish typing'
          )}
        </span>
        {dirty && (
          <Button type="button" size="sm" variant="outline" className="h-7 px-2.5 text-xs" onClick={commit}>
            Save scope
          </Button>
        )}
      </div>
    </div>
  );
}
