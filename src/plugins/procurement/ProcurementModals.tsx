// Create / edit / detail modals for Selections and Orders, with clickable cross-links
// and BuildTrack Notes/Log integration via RecordSections.
import { useMemo, useState } from 'react';
import { AlertTriangle, ExternalLink, Link2, Plus, Unlink } from 'lucide-react';
import { Actions, Field } from '../../components/Forms';
import { Modal } from '../../components/Page';
import { RecordSections } from '../../components/RecordSections';
import { Pill } from '../../components/Status';
import { STATUS_TONE } from '../../colors';
import { fmtDate, money } from '../../model';
import { isJobActive, isJobOpen } from '../../jobs';
import { compareVendorsByStanding, isDoNotUseVendor, isPreferredVendor } from '../../contacts';
import { useLookups } from '../../lookups';
import { projectRefs } from '../registry';
import { useStoreOf } from '../../store';
import { Button } from '@/components/ui/button';
import {
  atRiskReasons,
  buildOrder,
  buildSelection,
  deleteOrder,
  deleteSelection,
  linkSelectionOrder,
  ORDER_STATUS_COLOR,
  orderTotal,
  ordersForSelection,
  putOrder,
  putSelection,
  SELECTION_STATUS_COLOR,
  selectionsForOrder,
  supplierLabel,
  whyNotOrder,
  whyNotSelection,
} from './rules';
import {
  DEFAULT_AREAS,
  DEFAULT_TRADES,
  ORDER_STATUSES,
  ORDERED_BY_OPTIONS,
  SELECTION_STATUSES,
  type Order,
  type OrderStatus,
  type OrderedBy,
  type ProcurementDb,
  type Selection,
  type SelectionStatus,
} from './types';

function parseOptNum(s: string): number | undefined {
  const t = s.trim();
  if (!t) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}

export function SelectionModal({
  selection,
  presetJobId,
  presetProjectId,
  onClose,
  onOpenOrder,
}: {
  selection?: Selection;
  presetJobId?: string;
  presetProjectId?: string;
  onClose: () => void;
  onOpenOrder?: (order: Order) => void;
}) {
  const { db, update } = useStoreOf<ProcurementDb>();
  const L = useLookups();
  const projects = useMemo(() => projectRefs(db), [db]);

  const [title, setTitle] = useState(selection?.title ?? '');
  const [jobId, setJobId] = useState(selection?.jobId ?? presetJobId ?? '');
  const [projectId, setProjectId] = useState(selection?.projectId ?? presetProjectId ?? '');
  const [area, setArea] = useState(selection?.area ?? '');
  const [trade, setTrade] = useState(selection?.trade ?? '');
  const [product, setProduct] = useState(selection?.product ?? '');
  const [finish, setFinish] = useState(selection?.finish ?? '');
  const [quantity, setQuantity] = useState(selection?.quantity !== undefined ? String(selection.quantity) : '');
  const [unit, setUnit] = useState(selection?.unit ?? 'ea');
  const [referencePrice, setReferencePrice] = useState(
    selection?.referencePrice !== undefined ? String(selection.referencePrice) : '',
  );
  const [supplierId, setSupplierId] = useState(selection?.supplierId ?? '');
  const [supplierName, setSupplierName] = useState(selection?.supplierName ?? '');
  const [productUrl, setProductUrl] = useState(selection?.productUrl ?? '');
  const [sourceUrl, setSourceUrl] = useState(selection?.sourceUrl ?? '');
  const [orderStatus, setOrderStatus] = useState<SelectionStatus>(selection?.orderStatus ?? 'Not ordered');
  const [orderedBy, setOrderedBy] = useState<OrderedBy>(selection?.orderedBy ?? 'Contractor');
  const [neededOnSite, setNeededOnSite] = useState(selection?.neededOnSite ?? '');
  const [expectedDelivery, setExpectedDelivery] = useState(selection?.expectedDelivery ?? '');
  const [orderIds, setOrderIds] = useState<string[]>(selection?.orderIds ?? []);
  const [notes, setNotes] = useState(selection?.notes ?? '');
  const [addOrderId, setAddOrderId] = useState('');

  const jobs = useMemo(
    () =>
      db.jobs
        .filter((j) => isJobOpen(j) || j.id === jobId)
        .sort((a, b) => Number(!isJobActive(a)) - Number(!isJobActive(b)) || a.name.localeCompare(b.name)),
    [db.jobs, jobId],
  );
  const visibleProjects = useMemo(
    () => projects.filter((p) => !jobId || !p.jobId || p.jobId === jobId).sort((a, b) => a.name.localeCompare(b.name)),
    [projects, jobId],
  );
  const suppliers = useMemo(
    () =>
      db.accounts
        .filter((a) => !isDoNotUseVendor(a) || a.id === supplierId)
        .sort((a, b) => {
          const av = a.types.some((t) => t === 'Vendor' || t === 'Subcontractor') ? 0 : 1;
          const bv = b.types.some((t) => t === 'Vendor' || t === 'Subcontractor') ? 0 : 1;
          return av - bv || compareVendorsByStanding(a, b);
        }),
    [db.accounts, supplierId],
  );

  const areaSuggestions = useMemo(
    () => [...new Set([...DEFAULT_AREAS, ...db.selections.map((s) => s.area).filter(Boolean)])],
    [db.selections],
  );
  const tradeSuggestions = useMemo(
    () => [...new Set([...DEFAULT_TRADES, ...db.selections.map((s) => s.trade).filter(Boolean)])],
    [db.selections],
  );

  const linkedOrders = useMemo(() => ordersForSelection(db, { orderIds }), [db, orderIds]);
  const availableOrders = useMemo(
    () =>
      db.orders
        .filter((o) => !orderIds.includes(o.id) && (!jobId || !o.jobId || o.jobId === jobId))
        .sort((a, b) => a.title.localeCompare(b.title)),
    [db.orders, orderIds, jobId],
  );

  const draftInput = {
    title,
    jobId,
    projectId,
    area,
    trade,
    product,
    finish,
    quantity: parseOptNum(quantity),
    unit,
    referencePrice: parseOptNum(referencePrice),
    supplierId,
    supplierName,
    productUrl,
    sourceUrl,
    orderStatus,
    orderedBy,
    neededOnSite,
    expectedDelivery,
    orderIds,
    notes,
  };

  const why = whyNotSelection(db, draftInput);
  const previewRisk = atRiskReasons(
    buildSelection(
      {
        ...draftInput,
        title: title.trim() || 'Preview',
        quantity: Number.isFinite(draftInput.quantity) ? draftInput.quantity : undefined,
        referencePrice: Number.isFinite(draftInput.referencePrice) ? draftInput.referencePrice : undefined,
      },
      selection,
    ),
  );

  const save = () => {
    if (why) return;
    const next = buildSelection(draftInput, selection);
    update((d) => putSelection(d, next));
    onClose();
  };

  const remove = () => {
    if (!selection) return;
    if (!confirm(`Delete selection "${selection.title}"? Linked orders will not be deleted.`)) return;
    update((d) => deleteSelection(d, selection.id));
    onClose();
  };

  const attachOrder = () => {
    if (!addOrderId || orderIds.includes(addOrderId)) return;
    setOrderIds((prev) => [...prev, addOrderId]);
    setAddOrderId('');
  };

  return (
    <Modal title={selection ? 'Selection Details' : 'New Selection'} onClose={onClose} wide>
      {previewRisk.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <AlertTriangle className="size-4 shrink-0" />
          <span className="font-medium">At Risk:</span>
          <span>{previewRisk.join(' · ')}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Field label="Title">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Ceiling light — Master Bath"
              autoFocus
            />
          </Field>
        </div>

        <Field label="Status">
          <select value={orderStatus} onChange={(e) => setOrderStatus(e.target.value as SelectionStatus)}>
            {SELECTION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Ordered by">
          <select value={orderedBy} onChange={(e) => setOrderedBy(e.target.value as OrderedBy)}>
            {ORDERED_BY_OPTIONS.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Job">
          <select
            value={jobId}
            onChange={(e) => {
              const nextJob = e.target.value;
              setJobId(nextJob);
              if (projectId) {
                const proj = projects.find((p) => p.id === projectId);
                if (proj?.jobId && nextJob && proj.jobId !== nextJob) setProjectId('');
              }
            }}
          >
            <option value="">None</option>
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.name}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Project (optional)">
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">None</option>
            {visibleProjects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Area / Room">
          <>
            <input value={area} onChange={(e) => setArea(e.target.value)} list="proc-areas" placeholder="e.g. Master Bath" />
            <datalist id="proc-areas">
              {areaSuggestions.map((a) => (
                <option key={a} value={a} />
              ))}
            </datalist>
          </>
        </Field>

        <Field label="Trade">
          <>
            <input value={trade} onChange={(e) => setTrade(e.target.value)} list="proc-trades" placeholder="e.g. Plumbing" />
            <datalist id="proc-trades">
              {tradeSuggestions.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </>
        </Field>

        <Field label="Product / Model / SKU">
          <input value={product} onChange={(e) => setProduct(e.target.value)} placeholder="Model #, SKU, or description" />
        </Field>

        <Field label="Finish / Color">
          <input value={finish} onChange={(e) => setFinish(e.target.value)} placeholder="e.g. Brushed Brass" />
        </Field>

        <div className="grid grid-cols-3 gap-2">
          <Field label="Qty">
            <input type="number" step="any" min="0" value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="1" />
          </Field>
          <Field label="Unit">
            <input value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="ea, sqft, box" />
          </Field>
          <Field label="Ref. Price ($)">
            <input
              type="number"
              step="0.01"
              min="0"
              value={referencePrice}
              onChange={(e) => setReferencePrice(e.target.value)}
              placeholder="0.00"
            />
          </Field>
        </div>

        <Field label="Supplier (Account)">
          <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">Not linked (use text below)</option>
            {suppliers.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}{isPreferredVendor(a) ? ' ★' : isDoNotUseVendor(a) ? ' (Do Not Use)' : ''}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Supplier name (fallback)">
          <input
            value={supplierName}
            onChange={(e) => setSupplierName(e.target.value)}
            placeholder={supplierId ? L.account.get(supplierId)?.name ?? '' : 'Free-text supplier name'}
          />
        </Field>

        <Field label="Needed on site">
          <input type="date" value={neededOnSite} onChange={(e) => setNeededOnSite(e.target.value)} />
        </Field>

        <Field label="Expected delivery (supplier ETA)">
          <input type="date" value={expectedDelivery} onChange={(e) => setExpectedDelivery(e.target.value)} />
        </Field>

        <Field label="Spec / Product URL">
          <div className="flex items-center gap-1.5">
            <input
              className="min-w-0 flex-1"
              value={productUrl}
              onChange={(e) => setProductUrl(e.target.value)}
              placeholder="https://…"
            />
            {productUrl.trim() && (
              <a
                href={productUrl.trim()}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border text-muted-foreground hover:text-primary"
                title="Open product link"
              >
                <ExternalLink className="size-4" />
              </a>
            )}
          </div>
        </Field>

        <Field label="Source URL (optional)">
          <div className="flex items-center gap-1.5">
            <input
              className="min-w-0 flex-1"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="Legacy link (e.g. Notion)"
            />
            {sourceUrl.trim() && (
              <a
                href={sourceUrl.trim()}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border text-muted-foreground hover:text-primary"
                title="Open source link"
              >
                <ExternalLink className="size-4" />
              </a>
            )}
          </div>
        </Field>

        <div className="sm:col-span-2">
          <Field label="Notes (delivery ranges, backorders, receiving context)">
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Delivery windows (e.g. Dec 10–18), partial receipt details, storage location…"
            />
          </Field>
        </div>
      </div>

      {/* Linked Orders */}
      <div className="rounded-lg border bg-muted/20 p-3">
        <div className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <Link2 className="size-3.5" />
          <span>Linked Orders ({linkedOrders.length})</span>
        </div>
        {linkedOrders.length === 0 ? (
          <p className="text-xs text-muted-foreground">Not linked to any order yet.</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {linkedOrders.map((o) => (
              <div key={o.id} className="flex flex-wrap items-center gap-2 rounded-md border bg-card px-2.5 py-1.5 text-sm">
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left font-medium text-foreground hover:text-primary hover:underline"
                  onClick={() => onOpenOrder?.(o)}
                >
                  {o.title}
                </button>
                {o.orderNumber && <span className="text-xs text-muted-foreground">{o.orderNumber}</span>}
                <Pill label={o.status} color={ORDER_STATUS_COLOR[o.status]} />
                {o.expectedDelivery && (
                  <span className="text-xs text-muted-foreground">ETA {fmtDate(o.expectedDelivery)}</span>
                )}
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-7 text-muted-foreground hover:text-destructive"
                  title="Unlink order"
                  onClick={() => setOrderIds((prev) => prev.filter((id) => id !== o.id))}
                >
                  <Unlink className="size-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
        {availableOrders.length > 0 && (
          <div className="mt-2.5 flex items-center gap-2">
            <select
              className="b-input h-8 min-w-0 flex-1 rounded-md border bg-card px-2 text-xs"
              value={addOrderId}
              onChange={(e) => setAddOrderId(e.target.value)}
              aria-label="Link existing order"
            >
              <option value="">Link an existing order…</option>
              {availableOrders.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.title}
                  {o.orderNumber ? ` (${o.orderNumber})` : ''}
                </option>
              ))}
            </select>
            <Button type="button" size="sm" variant="outline" disabled={!addOrderId} onClick={attachOrder}>
              <Plus className="size-3.5" /> Link
            </Button>
          </div>
        )}
      </div>

      {why && title.trim() && <p className="text-xs text-destructive">{why}</p>}

      <Actions onClose={onClose} onSave={save} canSave={!why} onDelete={selection ? remove : undefined} />

      {selection && (
        <div className="mt-2 border-t pt-4">
          <RecordSections collection="selections" id={selection.id} />
        </div>
      )}
    </Modal>
  );
}

export function OrderModal({
  order,
  presetJobId,
  presetProjectId,
  onClose,
  onOpenSelection,
}: {
  order?: Order;
  presetJobId?: string;
  presetProjectId?: string;
  onClose: () => void;
  onOpenSelection?: (selection: Selection) => void;
}) {
  const { db, update } = useStoreOf<ProcurementDb>();
  const L = useLookups();
  const projects = useMemo(() => projectRefs(db), [db]);

  const [title, setTitle] = useState(order?.title ?? '');
  const [jobId, setJobId] = useState(order?.jobId ?? presetJobId ?? '');
  const [projectId, setProjectId] = useState(order?.projectId ?? presetProjectId ?? '');
  const [status, setStatus] = useState<OrderStatus>(order?.status ?? 'Preparing');
  const [supplierId, setSupplierId] = useState(order?.supplierId ?? '');
  const [supplierName, setSupplierName] = useState(order?.supplierName ?? '');
  const [contactId, setContactId] = useState(order?.contactId ?? '');
  const [contactName, setContactName] = useState(order?.contactName ?? '');
  const [quoteNumber, setQuoteNumber] = useState(order?.quoteNumber ?? '');
  const [orderNumber, setOrderNumber] = useState(order?.orderNumber ?? '');
  const [orderDate, setOrderDate] = useState(order?.orderDate ?? '');
  const [expectedDelivery, setExpectedDelivery] = useState(order?.expectedDelivery ?? '');
  const [subtotal, setSubtotal] = useState(order?.subtotal !== undefined ? String(order.subtotal) : '');
  const [tax, setTax] = useState(order?.tax !== undefined ? String(order.tax) : '');
  const [shipping, setShipping] = useState(order?.shipping !== undefined ? String(order.shipping) : '');
  const [total, setTotal] = useState(order?.total !== undefined ? String(order.total) : '');
  const [notes, setNotes] = useState(order?.notes ?? '');
  const [addSelectionId, setAddSelectionId] = useState('');

  const jobs = useMemo(
    () =>
      db.jobs
        .filter((j) => isJobOpen(j) || j.id === jobId)
        .sort((a, b) => Number(!isJobActive(a)) - Number(!isJobActive(b)) || a.name.localeCompare(b.name)),
    [db.jobs, jobId],
  );
  const visibleProjects = useMemo(
    () => projects.filter((p) => !jobId || !p.jobId || p.jobId === jobId).sort((a, b) => a.name.localeCompare(b.name)),
    [projects, jobId],
  );
  const suppliers = useMemo(
    () =>
      db.accounts
        .filter((a) => !isDoNotUseVendor(a) || a.id === supplierId)
        .sort((a, b) => {
          const av = a.types.some((t) => t === 'Vendor' || t === 'Subcontractor') ? 0 : 1;
          const bv = b.types.some((t) => t === 'Vendor' || t === 'Subcontractor') ? 0 : 1;
          return av - bv || compareVendorsByStanding(a, b);
        }),
    [db.accounts, supplierId],
  );
  const people = useMemo(
    () =>
      [...db.people].sort((a, b) => `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`)),
    [db.people],
  );

  const linkedSelections = useMemo(
    () => (order ? selectionsForOrder(db, order.id) : []),
    [db, order],
  );
  const availableSelections = useMemo(
    () =>
      order
        ? db.selections
            .filter((s) => !s.orderIds.includes(order.id) && (!jobId || !s.jobId || s.jobId === jobId))
            .sort((a, b) => a.title.localeCompare(b.title))
        : [],
    [db.selections, order, jobId],
  );

  const parsedSub = parseOptNum(subtotal);
  const parsedTax = parseOptNum(tax);
  const parsedShip = parseOptNum(shipping);
  const parsedTotal = parseOptNum(total);
  const autoTotal = orderTotal({
    subtotal: Number.isFinite(parsedSub) ? parsedSub : undefined,
    tax: Number.isFinite(parsedTax) ? parsedTax : undefined,
    shipping: Number.isFinite(parsedShip) ? parsedShip : undefined,
    total: Number.isFinite(parsedTotal) ? parsedTotal : undefined,
  });

  const draftInput = {
    title,
    jobId,
    projectId,
    status,
    supplierId,
    supplierName,
    contactId,
    contactName,
    quoteNumber,
    orderNumber,
    orderDate,
    expectedDelivery,
    subtotal: parsedSub,
    tax: parsedTax,
    shipping: parsedShip,
    total: parsedTotal,
    notes,
  };

  const why = whyNotOrder(db, draftInput);

  const save = () => {
    if (why) return;
    const next = buildOrder(draftInput, order);
    update((d) => putOrder(d, next));
    onClose();
  };

  const remove = () => {
    if (!order) return;
    const n = linkedSelections.length;
    if (
      !confirm(
        `Delete order "${order.title}"?${n ? ` It will be unlinked from ${n} selection${n === 1 ? '' : 's'}.` : ''}`,
      )
    ) {
      return;
    }
    update((d) => deleteOrder(d, order.id));
    onClose();
  };

  return (
    <Modal title={order ? 'Order Details' : 'New Order'} onClose={onClose} wide>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Field label="Order title">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Vanities, Lighting & Hardware - Kitchen & Baths"
              autoFocus
            />
          </Field>
        </div>

        <Field label="Status">
          <select value={status} onChange={(e) => setStatus(e.target.value as OrderStatus)}>
            {ORDER_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Job">
          <select
            value={jobId}
            onChange={(e) => {
              const nextJob = e.target.value;
              setJobId(nextJob);
              if (projectId) {
                const proj = projects.find((p) => p.id === projectId);
                if (proj?.jobId && nextJob && proj.jobId !== nextJob) setProjectId('');
              }
            }}
          >
            <option value="">None</option>
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.name}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Project (optional)">
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">None</option>
            {visibleProjects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Supplier (Account)">
          <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">Not linked (use text below)</option>
            {suppliers.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}{isPreferredVendor(a) ? ' ★' : isDoNotUseVendor(a) ? ' (Do Not Use)' : ''}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Supplier name (fallback)">
          <input
            value={supplierName}
            onChange={(e) => setSupplierName(e.target.value)}
            placeholder={supplierId ? L.account.get(supplierId)?.name ?? '' : 'Free-text supplier'}
          />
        </Field>

        <Field label="Contact (Person)">
          <select value={contactId} onChange={(e) => setContactId(e.target.value)}>
            <option value="">Not linked (use text below)</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {`${p.firstName} ${p.lastName}`.trim()}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Contact name (fallback)">
          <input value={contactName} onChange={(e) => setContactName(e.target.value)} placeholder="Rep / sales contact name" />
        </Field>

        <Field label="Quote #">
          <input value={quoteNumber} onChange={(e) => setQuoteNumber(e.target.value)} placeholder="e.g. Q-4410" />
        </Field>

        <Field label="Order / PO #">
          <input value={orderNumber} onChange={(e) => setOrderNumber(e.target.value)} placeholder="e.g. PO-12-01" />
        </Field>

        <Field label="Order date">
          <input type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} />
        </Field>

        <Field label="Expected delivery (consolidated ETA)">
          <input type="date" value={expectedDelivery} onChange={(e) => setExpectedDelivery(e.target.value)} />
        </Field>

        <div className="grid grid-cols-2 gap-2 sm:col-span-2 sm:grid-cols-4">
          <Field label="Subtotal ($)">
            <input type="number" step="0.01" min="0" value={subtotal} onChange={(e) => setSubtotal(e.target.value)} placeholder="0.00" />
          </Field>
          <Field label="Tax ($)">
            <input type="number" step="0.01" min="0" value={tax} onChange={(e) => setTax(e.target.value)} placeholder="0.00" />
          </Field>
          <Field label="Shipping ($)">
            <input type="number" step="0.01" min="0" value={shipping} onChange={(e) => setShipping(e.target.value)} placeholder="0.00" />
          </Field>
          <Field label="Total ($)">
            <input
              type="number"
              step="0.01"
              min="0"
              value={total}
              onChange={(e) => setTotal(e.target.value)}
              placeholder={autoTotal !== undefined ? String(autoTotal) : 'Auto'}
            />
          </Field>
        </div>

        <div className="sm:col-span-2">
          <Field label="Notes (tracking #, carrier, partial receipt / return notes)">
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Carrier, tracking #, will-call instructions, backorder or shortage notes…"
            />
          </Field>
        </div>
      </div>

      {/* Linked Selections (derived from Selection.orderIds) */}
      {order && (
        <div className="rounded-lg border bg-muted/20 p-3">
          <div className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <Link2 className="size-3.5" />
            <span>Linked Selections ({linkedSelections.length})</span>
          </div>
          {linkedSelections.length === 0 ? (
            <p className="text-xs text-muted-foreground">No selections linked to this order yet.</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {linkedSelections.map((s) => (
                <div key={s.id} className="flex flex-wrap items-center gap-2 rounded-md border bg-card px-2.5 py-1.5 text-sm">
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate text-left font-medium text-foreground hover:text-primary hover:underline"
                    onClick={() => onOpenSelection?.(s)}
                  >
                    {s.title}
                  </button>
                  {s.area && <span className="text-xs text-muted-foreground">{s.area}</span>}
                  <Pill label={s.orderStatus} color={SELECTION_STATUS_COLOR[s.orderStatus]} />
                  {s.quantity !== undefined && (
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {s.quantity} {s.unit}
                    </span>
                  )}
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-7 text-muted-foreground hover:text-destructive"
                    title="Unlink selection"
                    onClick={() => update((d) => linkSelectionOrder(d, s.id, order.id, 'remove'))}
                  >
                    <Unlink className="size-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          )}
          {availableSelections.length > 0 && (
            <div className="mt-2.5 flex items-center gap-2">
              <select
                className="b-input h-8 min-w-0 flex-1 rounded-md border bg-card px-2 text-xs"
                value={addSelectionId}
                onChange={(e) => setAddSelectionId(e.target.value)}
                aria-label="Link existing selection"
              >
                <option value="">Link an existing selection…</option>
                {availableSelections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                    {s.area ? ` · ${s.area}` : ''}
                    {supplierLabel(db, s) ? ` · ${supplierLabel(db, s)}` : ''}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!addSelectionId}
                onClick={() => {
                  if (!addSelectionId) return;
                  update((d) => linkSelectionOrder(d, addSelectionId, order.id, 'add'));
                  setAddSelectionId('');
                }}
              >
                <Plus className="size-3.5" /> Link
              </Button>
            </div>
          )}
        </div>
      )}

      {autoTotal !== undefined && (
        <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
          <span>Order total:</span>
          <span className="font-semibold tabular-nums text-foreground">{money(autoTotal)}</span>
        </div>
      )}

      {why && title.trim() && <p className="text-xs text-destructive">{why}</p>}

      <Actions onClose={onClose} onSave={save} canSave={!why} onDelete={order ? remove : undefined} />

      {order && (
        <div className="mt-2 border-t pt-4">
          <RecordSections collection="orders" id={order.id} />
        </div>
      )}
    </Modal>
  );
}

/** Small At Risk pill badge for selection rows. */
export function AtRiskBadge({ selection }: { selection: Selection }) {
  const reasons = atRiskReasons(selection);
  if (reasons.length === 0) return null;
  return <Pill label={reasons[0]} color={STATUS_TONE.alert} />;
}
