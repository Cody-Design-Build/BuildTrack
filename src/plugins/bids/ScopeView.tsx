// A bid package's Scope view: what's being priced, the items, and the files for bidders.
import { changeAttachments } from '../../components/attach';
import { useEffect, useState } from 'react';
import { Import, Plus, Trash2 } from 'lucide-react';
import { Field } from '../../components/Forms';
import { NumCell, TextCell } from '../../components/Cells';
import { Attachments } from '../../components/Attachments';
import { useStoreOf } from '../../store';
import { uid, fmtDate } from '../../model';
import type { BidItem, BidPackage, BidsDb } from './types';
import { editPackage, isPackageOpen } from './bids';
import { ImportDialog } from './ImportDialog';

export function ScopeView({ pkg }: { pkg: BidPackage }) {
  const { db, update } = useStoreOf<BidsDb>();
  const editable = isPackageOpen(pkg);
  const [importing, setImporting] = useState(false);
  const edit = (fn: (p: BidPackage) => Partial<BidPackage>) => update((d) => editPackage(d, pkg.id, fn));
  const setItem = (id: string, patch: Partial<BidItem>) => edit((p) => ({ items: p.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) }));
  const code = db.costCodes.find((c) => c.id === pkg.costCodeId);
  return (
    <div className="b-wrap max-w-5xl">
      <section className="card mb-4">
        <div className="card-head"><h2>Package</h2></div>
        <div className="card-body grid gap-3 sm:grid-cols-3">
          <Field label="Title">
            {editable ? <TextCell value={pkg.title} label="Title" placeholder="e.g. Electrical — whole house" onSave={(v) => edit(() => ({ title: v }))} /> : <div className="py-1.5">{pkg.title || <span className="muted">Untitled</span>}</div>}
          </Field>
          <Field label="Trade (cost code)">
            {editable ? (
              <select className="b-input" value={pkg.costCodeId} onChange={(e) => edit(() => ({ costCodeId: e.target.value }))}>
                <option value="">None</option>
                {db.costCodes.map((c) => <option key={c.id} value={c.id}>{c.number} {c.name}</option>)}
              </select>
            ) : <div className="py-1.5">{code ? `${code.number} ${code.name}` : '—'}</div>}
          </Field>
          <Field label="Bids due">
            {editable ? <input type="date" className="b-input" value={pkg.due} onChange={(e) => edit(() => ({ due: e.target.value }))} /> : <div className="py-1.5">{fmtDate(pkg.due)}</div>}
          </Field>
        </div>
      </section>

      <section className="card mb-4">
        <div className="card-head"><h2>Scope of work</h2></div>
        <div className="card-body">
          {editable ? <ScopeBox value={pkg.scope} onSave={(v) => edit(() => ({ scope: v }))} /> : <div className="whitespace-pre-wrap text-sm">{pkg.scope || <span className="muted">No scope written.</span>}</div>}
        </div>
      </section>

      <section className="card mb-4">
        <div className="card-head">
          <h2>Items to price</h2>
          <span className="ml-auto text-xs text-muted-foreground">Optional. Subs can price each one; your budget prices are never shown to them.</span>
        </div>
        {pkg.items.length > 0 && (
          <div className="table-wrap">
            <table className="grid-table bt-table">
              <thead>
                <tr><th>Item</th><th className="num">Qty</th><th>Unit</th>{editable && <th aria-label="Actions" />}</tr>
              </thead>
              <tbody>
                {pkg.items.map((i) => (
                  <tr key={i.id}>
                    <td className="bt-wrap">{editable ? <TextCell value={i.description} label="Item" className="w-full" onSave={(v) => setItem(i.id, { description: v })} /> : i.description}</td>
                    <td className="num">{editable ? <NumCell value={i.quantity} label="Quantity" width={80} onSave={(n) => setItem(i.id, { quantity: n })} /> : i.quantity}</td>
                    <td>{editable ? <TextCell value={i.unit} label="Unit" className="w-24" onSave={(v) => setItem(i.id, { unit: v })} /> : i.unit}</td>
                    {editable && <td className="center"><button type="button" className="icon-btn" aria-label="Remove item" title="Remove item" onClick={() => edit((p) => ({ items: p.items.filter((x) => x.id !== i.id) }))}><Trash2 size={14} /></button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {editable && (
          <div className="card-body flex flex-wrap gap-2 pt-2">
            <button type="button" className="btn btn-sm" onClick={() => edit((p) => ({ items: [...p.items, { id: uid('bi'), description: '', quantity: 1, unit: 'lump' }] }))}><Plus size={14} /> Add item</button>
            <button type="button" className="btn btn-sm" onClick={() => setImporting(true)}><Import size={14} /> Import from budget</button>
          </div>
        )}
      </section>

      <section className="card mb-4">
        <div className="card-head"><h2>Files for bidders</h2></div>
        <div className="card-body">
          <Attachments files={pkg.attachments} place={{ record: { collection: 'bidPackages', id: pkg.id }, job: pkg.jobId }} onChange={(change) => update((d) => changeAttachments(d, d.bidPackages.find((p) => p.id === pkg.id)?.attachments, change, (next) => editPackage(d, pkg.id, () => ({ attachments: next }))))} hint="Plans, specs and photos. Attach them to the email along with the PDF." />
        </div>
      </section>
      {importing && <ImportDialog pkg={pkg} onClose={() => setImporting(false)} />}
    </div>
  );
}

function ScopeBox({ value, onSave }: { value: string; onSave: (s: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <textarea
      className="b-input min-h-40 w-full"
      aria-label="Scope of work"
      placeholder="What the sub is pricing: the work, where, what's supplied by whom, standards, schedule…"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text !== value && onSave(text)}
    />
  );
}
