// Embedded Procurement surfaces: Job tab, Project page section, and Supplier Account page section.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Plus } from 'lucide-react';
import { Empty, Row, Section } from '../../components/Detail';
import { Pill } from '../../components/Status';
import type { Account, Job } from '../../data';
import { useLookups } from '../../lookups';
import { fmtDate, money } from '../../model';
import { useStoreOf } from '../../store';
import { jobHref } from '../../urls';
import { Button } from '@/components/ui/button';
import { AtRiskBadge, OrderModal, SelectionModal } from './ProcurementModals';
import { ProcurementView } from './ProcurementView';
import { ORDER_STATUS_COLOR, orderTotal, SELECTION_STATUS_COLOR, supplierLabel } from './rules';
import type { Order, ProcurementDb, Selection } from './types';

/** Job → Procurement tab (`jobTabs`, order: 75). */
export function JobProcurement({ job }: { job: Job }) {
  return <ProcurementView scopedJob={job} />;
}

/** Project page → Procurement section (`projectSections`). */
export function ProjectProcurementSection({
  projectId,
  jobId,
}: {
  projectId: string;
  projectName: string;
  jobId?: string;
}) {
  const { db } = useStoreOf<ProcurementDb>();
  const [addingSelection, setAddingSelection] = useState(false);
  const [addingOrder, setAddingOrder] = useState(false);
  const [editingSelection, setEditingSelection] = useState<Selection | null>(null);
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);

  const selections = db.selections.filter((s) => s.projectId === projectId);
  const orders = db.orders.filter((o) => o.projectId === projectId);
  const totalCount = selections.length + orders.length;

  return (
    <>
      <Section
        title="Procurement"
        count={totalCount}
        action={
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setAddingSelection(true)}>
              <Plus className="size-3.5" /> Selection
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setAddingOrder(true)}>
              <Plus className="size-3.5" /> Order
            </Button>
            <Button size="sm" variant="ghost" asChild>
              <Link to={`/procurement?project=${encodeURIComponent(projectId)}`}>
                Open <ArrowUpRight className="size-3.5" />
              </Link>
            </Button>
          </div>
        }
      >
        {totalCount === 0 ? (
          <Empty>No selections or orders linked to this project yet.</Empty>
        ) : (
          <div className="flex flex-col gap-2">
            {selections.length > 0 && (
              <div>
                <div className="px-3 py-1 text-xs font-medium text-muted-foreground">
                  Selections ({selections.length})
                </div>
                {selections.map((s) => (
                  <Row key={s.id} onClick={() => setEditingSelection(s)} className="flex-wrap gap-y-1">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{s.title}</span>
                    {s.area && <span className="text-xs text-muted-foreground">{s.area}</span>}
                    <AtRiskBadge selection={s} />
                    <Pill label={s.orderStatus} color={SELECTION_STATUS_COLOR[s.orderStatus]} />
                    {s.expectedDelivery && (
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                        ETA {fmtDate(s.expectedDelivery)}
                      </span>
                    )}
                  </Row>
                ))}
              </div>
            )}

            {orders.length > 0 && (
              <div>
                <div className="px-3 py-1 text-xs font-medium text-muted-foreground">Orders ({orders.length})</div>
                {orders.map((o) => {
                  const tot = orderTotal(o);
                  return (
                    <Row key={o.id} onClick={() => setEditingOrder(o)} className="flex-wrap gap-y-1">
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{o.title}</span>
                      {o.orderNumber && <span className="text-xs text-muted-foreground">{o.orderNumber}</span>}
                      <span className="hidden text-xs text-muted-foreground sm:inline">
                        {supplierLabel(db, o)}
                      </span>
                      <Pill label={o.status} color={ORDER_STATUS_COLOR[o.status]} />
                      <span className="w-24 text-right text-sm tabular-nums">
                        {tot !== undefined ? money(tot) : '—'}
                      </span>
                    </Row>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </Section>

      {addingSelection && (
        <SelectionModal
          presetJobId={jobId}
          presetProjectId={projectId}
          onClose={() => setAddingSelection(false)}
          onOpenOrder={(o) => {
            setAddingSelection(false);
            setEditingOrder(o);
          }}
        />
      )}
      {addingOrder && (
        <OrderModal
          presetJobId={jobId}
          presetProjectId={projectId}
          onClose={() => setAddingOrder(false)}
          onOpenSelection={(s) => {
            setAddingOrder(false);
            setEditingSelection(s);
          }}
        />
      )}
      {editingSelection && (
        <SelectionModal
          key={editingSelection.id}
          selection={db.selections.find((x) => x.id === editingSelection.id) ?? editingSelection}
          onClose={() => setEditingSelection(null)}
          onOpenOrder={(o) => {
            setEditingSelection(null);
            setEditingOrder(o);
          }}
        />
      )}
      {editingOrder && (
        <OrderModal
          key={editingOrder.id}
          order={db.orders.find((x) => x.id === editingOrder.id) ?? editingOrder}
          onClose={() => setEditingOrder(null)}
          onOpenSelection={(s) => {
            setEditingOrder(null);
            setEditingSelection(s);
          }}
        />
      )}
    </>
  );
}

/** Supplier Account page → Procurement section (`accountSections`). */
export function SupplierProcurementSection({ account }: { account: Account }) {
  const { db } = useStoreOf<ProcurementDb>();
  const L = useLookups();
  const [editingSelection, setEditingSelection] = useState<Selection | null>(null);
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);

  const orders = db.orders.filter((o) => o.supplierId === account.id);
  const selections = db.selections.filter((s) => s.supplierId === account.id);
  if (orders.length === 0 && selections.length === 0) return null;

  return (
    <>
      <Section title="Procurement" count={orders.length + selections.length}>
        {orders.length > 0 && (
          <div className="mb-2">
            <div className="px-3 py-1 text-xs font-medium text-muted-foreground">Orders ({orders.length})</div>
            {orders.map((o) => {
              const job = o.jobId ? L.job.get(o.jobId) : undefined;
              const tot = orderTotal(o);
              return (
                <Row key={o.id} onClick={() => setEditingOrder(o)} className="flex-wrap gap-y-1">
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{o.title}</span>
                  {job && (
                    <Link
                      to={jobHref(job.id)}
                      onClick={(e) => e.stopPropagation()}
                      className="hidden truncate text-xs text-muted-foreground hover:text-primary hover:underline sm:inline"
                    >
                      {job.name}
                    </Link>
                  )}
                  <Pill label={o.status} color={ORDER_STATUS_COLOR[o.status]} />
                  <span className="w-24 text-right text-sm tabular-nums">
                    {tot !== undefined ? money(tot) : '—'}
                  </span>
                </Row>
              );
            })}
          </div>
        )}

        {selections.length > 0 && (
          <div>
            <div className="px-3 py-1 text-xs font-medium text-muted-foreground">
              Selections ({selections.length})
            </div>
            {selections.map((s) => {
              const job = s.jobId ? L.job.get(s.jobId) : undefined;
              return (
                <Row key={s.id} onClick={() => setEditingSelection(s)} className="flex-wrap gap-y-1">
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{s.title}</span>
                  {job && (
                    <Link
                      to={jobHref(job.id)}
                      onClick={(e) => e.stopPropagation()}
                      className="hidden truncate text-xs text-muted-foreground hover:text-primary hover:underline sm:inline"
                    >
                      {job.name}
                    </Link>
                  )}
                  <AtRiskBadge selection={s} />
                  <Pill label={s.orderStatus} color={SELECTION_STATUS_COLOR[s.orderStatus]} />
                  {s.expectedDelivery && (
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                      ETA {fmtDate(s.expectedDelivery)}
                    </span>
                  )}
                </Row>
              );
            })}
          </div>
        )}
      </Section>

      {editingSelection && (
        <SelectionModal
          key={editingSelection.id}
          selection={db.selections.find((x) => x.id === editingSelection.id) ?? editingSelection}
          onClose={() => setEditingSelection(null)}
          onOpenOrder={(o) => {
            setEditingSelection(null);
            setEditingOrder(o);
          }}
        />
      )}
      {editingOrder && (
        <OrderModal
          key={editingOrder.id}
          order={db.orders.find((x) => x.id === editingOrder.id) ?? editingOrder}
          onClose={() => setEditingOrder(null)}
          onOpenSelection={(s) => {
            setEditingOrder(null);
            setEditingSelection(s);
          }}
        />
      )}
    </>
  );
}
