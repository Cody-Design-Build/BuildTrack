import { JobRecordHeader } from '../../components/JobNavigation';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Award,
  Ban,
  Check,
  EllipsisVertical,
  FilePlus2,
  Paperclip,
  Pencil,
  Plus,
  Receipt,
  RotateCcw,
  Send,
  Trash2,
  Undo2,
  UserPlus,
  X,
} from 'lucide-react';
import { DocNotFound, DocPage } from '../../components/DocPage';
import { Breadcrumb, useJobRecordCrumb } from '../../navigation';
import { jobHref } from '../../urls';
import { Stat } from '../../components/Stat';
import { bidPackageDocument } from './document';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { money, uid, pct, fmtDate, todayYmd } from '../../model';
import { DEFAULT_BID_DISPLAY, type Bid, type BidPackage, type BidsDb } from './types';
import {
  BID_STATUS_COLOR,
  PACKAGE_STATUS_COLOR,
  awardBills,
  bidStatusLabel,
  cancelPackage,
  canUnaward,
  declineBid,
  deletePackage,
  editPackage,
  isPackageOpen,
  markSent,
  packageLabel,
  packageSummary,
  removeBid,
  reopenPackage,
  unawardBid,
  vendorEmail,
} from './bids';
import type { Bill } from '../../core/money-out/types';
import { BILL_STAGE_COLOR, billDisplayName, billFromAward, billMoney, billStage } from '../../core/money-out/bills';
import { PaidOn } from '../../components/Payments';
import { VendorStandingBadge } from '../../components/Party';
import { Pill } from '../../components/Status';
import { History } from '../../components/History';
import { RecordSections } from '../../components/RecordSections';
import { STATUS_TONE } from '../../colors';
import { cn } from '@/lib/utils';
import { ScopeView } from './ScopeView';
import { CompareCard } from './CompareCard';
import { AwardDialog, BidDialog, InviteDialog } from './BidDialogs';

type View = 'scope' | 'bids' | 'document';
const VIEW_IDS: readonly View[] = ['scope', 'bids', 'document'];

export default function BidPackageDetail() {
  const { id = '' } = useParams();
  const { db, update } = useStoreOf<BidsDb>();
  const L = useLookups();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();

  const pkg = db.bidPackages.find((x) => x.id === id);
  const crumbItems = useJobRecordCrumb(pkg?.jobId ?? '', pkg ? packageLabel(pkg) : 'Bid package');
  if (!pkg) return <DocNotFound noun="Bid package" list="/bids" listLabel="bid packages" />;

  const job = L.job.get(pkg.jobId);
  const s = packageSummary(db, pkg);
  const open = isPackageOpen(pkg);
  const hasScope = pkg.scope.trim().length > 0 || pkg.items.length > 0;
  const defaultView: View = pkg.status === 'Draft' && !hasScope && s.bids.length === 0 ? 'scope' : 'bids';
  const paramView = params.get('view');
  const view: View = VIEW_IDS.includes(paramView as View) ? (paramView as View) : defaultView;
  const setView = (v: View) => setParams(v === defaultView ? {} : { view: v }, { replace: true });

  const views: { id: View; label: string }[] = [
    { id: 'scope', label: pkg.items.length > 0 ? `Scope (${pkg.items.length})` : 'Scope' },
    { id: 'bids', label: s.bids.length > 0 ? `Bids (${s.received}/${s.bids.length})` : 'Bids' },
    { id: 'document', label: 'Document' },
  ];

  const display = {
    quantities: pkg.display?.quantities ?? DEFAULT_BID_DISPLAY.quantities,
    unit: pkg.display?.unit ?? DEFAULT_BID_DISPLAY.unit,
  };
  const setDisplay = (patch: Partial<typeof display>) =>
    update((d) => editPackage(d, pkg.id, () => ({ display: { ...display, ...patch } })));

  const sendAll = () => {
    const ids = s.bids.filter((b) => b.status === 'Invited' && !b.invited).map((b) => b.id);
    if (!ids.length) return;
    if (!window.confirm(`Mark the package as sent today to ${ids.length} sub${ids.length === 1 ? '' : 's'}?`)) return;
    update((d) => markSent(d, pkg.id, ids));
  };
  const del = () => {
    if (!window.confirm(`Delete ${packageLabel(pkg)}? This draft and its invite list will be removed.`)) return;
    update((d) => deletePackage(d, pkg.id));
    nav(jobHref(pkg.jobId, 'bids'), { replace: true });
  };
  const cancel = () =>
    window.confirm('Cancel this bid package? It stops counting as out for bid. You can reopen it later.') &&
    update((d) => cancelPackage(d, pkg.id));

  const code = db.costCodes.find((c) => c.id === pkg.costCodeId);

  return (
    <DocPage
      context={job && <JobRecordHeader job={job} section="bids" record={packageLabel(pkg)} />}
      crumb={job ? 'Bid package' : <Breadcrumb items={crumbItems} />}
      title={`${packageLabel(pkg)}${pkg.title ? ` · ${pkg.title}` : ''}`}
      docTitle={`${packageLabel(pkg)}${pkg.title ? ` - ${pkg.title}` : ''}`}
      record={{ collection: 'bidPackages', id: pkg.id }}
      actions={
        <>
          {open && s.notSent > 0 && (
            <button type="button" className="btn primary" onClick={sendAll}>
              <Send size={14} /> {s.notSent > 1 ? `Mark all sent (${s.notSent})` : 'Mark as sent'}
            </button>
          )}
          {pkg.status === 'Draft' && (
            <button type="button" className="btn" onClick={del}>
              <Trash2 size={14} /> Delete
            </button>
          )}
          {pkg.status === 'Out for bid' && (
            <button type="button" className="btn" onClick={cancel}>
              <Ban size={14} /> Cancel
            </button>
          )}
          {pkg.status === 'Cancelled' && (
            <button type="button" className="btn" onClick={() => update((d) => reopenPackage(d, pkg.id))}>
              <RotateCcw size={14} /> Reopen
            </button>
          )}
        </>
      }
      back={{ to: jobHref(pkg.jobId, 'bids'), label: 'Job bids' }}
      status={
        <>
          <Pill label={pkg.status} color={PACKAGE_STATUS_COLOR[pkg.status]} />
          {code && (
            <span className="text-xs text-muted-foreground">
              {code.number} {code.name}
            </span>
          )}
          <span className="text-xs text-muted-foreground">Bids due {fmtDate(pkg.due) || '—'}</span>
        </>
      }
      views={views}
      view={view}
      onView={setView}
      document={bidPackageDocument(db, pkg)}
      documentOptions={
        <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={display.quantities}
              disabled={!open}
              onChange={(e) => setDisplay({ quantities: e.target.checked })}
            />
            Show qty
          </label>
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={display.unit}
              disabled={!open}
              onChange={(e) => setDisplay({ unit: e.target.checked })}
            />
            Show unit
          </label>
        </div>
      }
    >
      {open && view !== 'document' && (
        <div className="b-wrap !pb-0">
          <WorkflowSteps
            hasScope={hasScope}
            invitedCount={s.bids.length}
            notSentCount={s.notSent}
            receivedCount={s.received}
            awardedCount={s.awarded.length}
            currentView={view}
            onGoScope={() => setView('scope')}
            onGoBids={() => setView('bids')}
          />
        </div>
      )}
      {view === 'scope' && (
        <ScopeView
          pkg={pkg}
          bidCount={s.bids.length}
          onGoBids={() => setView('bids')}
          onGoDocument={() => setView('document')}
        />
      )}
      {view === 'bids' && <BidsView pkg={pkg} goScope={() => setView('scope')} />}
    </DocPage>
  );
}

/** Compact 3-step progress bar so the user always sees what's done and what comes next. */
function WorkflowSteps({
  hasScope,
  invitedCount,
  notSentCount,
  receivedCount,
  awardedCount,
  currentView,
  onGoScope,
  onGoBids,
}: {
  hasScope: boolean;
  invitedCount: number;
  notSentCount: number;
  receivedCount: number;
  awardedCount: number;
  currentView: View;
  onGoScope: () => void;
  onGoBids: () => void;
}) {
  const sentDone = invitedCount > 0 && notSentCount === 0;
  const awardDone = awardedCount > 0;
  const steps = [
    {
      num: 1,
      title: 'Define scope',
      sub: hasScope ? 'Scope ready' : 'Write scope & items',
      done: hasScope,
      active: currentView === 'scope' || !hasScope,
      onClick: onGoScope,
    },
    {
      num: 2,
      title: 'Invite & send',
      sub:
        invitedCount === 0
          ? 'Add subcontractors'
          : notSentCount > 0
            ? `${notSentCount} not sent yet`
            : `Sent to ${invitedCount} sub${invitedCount === 1 ? '' : 's'}`,
      done: sentDone,
      active: hasScope && !sentDone,
      onClick: onGoBids,
    },
    {
      num: 3,
      title: 'Compare & award',
      sub: awardDone
        ? `Awarded (${awardedCount})`
        : receivedCount > 0
          ? `${receivedCount} of ${invitedCount} bids back`
          : 'Enter quotes as they arrive',
      done: awardDone,
      active: sentDone && !awardDone,
      onClick: onGoBids,
    },
  ];

  return (
    <div className="mb-4 grid gap-2 sm:grid-cols-3" aria-label="Bid package steps">
      {steps.map((step) => (
        <button
          key={step.num}
          type="button"
          onClick={step.onClick}
          className={cn(
            'flex items-center gap-3 rounded-lg border px-3.5 py-2.5 text-left transition-colors',
            step.done
              ? 'border-border bg-card hover:bg-muted/40'
              : step.active
                ? 'border-primary/40 bg-primary/5 hover:bg-primary/10'
                : 'border-border/80 bg-muted/20 hover:bg-muted/40',
          )}
        >
          <span
            className={cn(
              'inline-flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
              step.done
                ? 'bg-[var(--success-soft)] text-[var(--success-strong)]'
                : step.active
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground',
            )}
          >
            {step.done ? <Check className="size-3.5" /> : step.num}
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-medium leading-tight text-foreground">{step.title}</span>
            <span className="block truncate text-xs text-muted-foreground">{step.sub}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

const vsBudget = (amount: number, budget: number) =>
  budget ? `${amount <= budget ? '' : '+'}${pct(((amount - budget) / budget) * 100)} vs budget` : '';

function BidsView({ pkg, goScope }: { pkg: BidPackage; goScope: () => void }) {
  const { db, update } = useStoreOf<BidsDb>();
  const L = useLookups();
  const nav = useNavigate();
  const s = packageSummary(db, pkg);
  const open = isPackageOpen(pkg);
  const [inviting, setInviting] = useState(false);
  const [entering, setEntering] = useState<Bid | null>(null);
  const [awarding, setAwarding] = useState<Bid | null>(null);
  const priced = s.bids.filter((b) => b.amount > 0 && b.status !== 'Declined').sort((a, b) => a.amount - b.amount);

  const unaward = (b: Bid) => {
    if (!canUnaward(db, b.id))
      return window.alert('Its bill has been approved, so this award can no longer be undone. Void or change the bill instead.');
    if (window.confirm(`Undo the award to ${L.party.get(b.vendorId)?.name}? Its draft bill will be deleted.`))
      update((d) => unawardBid(d, b.id));
  };
  const newBill = (b: Bid) => {
    const id = uid('bill');
    update((d) =>
      billFromAward(d, { jobId: pkg.jobId, vendorId: b.vendorId, bidId: b.id, title: pkg.title, costCodeId: pkg.costCodeId }, id),
    );
    nav(`/bills/${id}`);
  };

  return (
    <div className="b-wrap">
      <div className="b-summary">
        <Stat
          label="Budget"
          value={s.budget ? money(s.budget) : '—'}
          sub={
            s.budget
              ? 'Approved cost for this cost code'
              : pkg.costCodeId
                ? 'Nothing budgeted for this cost code'
                : 'Set a trade in Scope to compare'
          }
        />
        <Stat
          label="Bids back"
          value={`${s.received} of ${s.bids.length}`}
          sub={
            s.notSent
              ? `${s.notSent} not sent yet`
              : s.waiting
                ? `${s.waiting} still to reply`
                : s.bids.length
                  ? 'Everyone has replied'
                  : 'Nobody invited yet'
          }
        />
        <Stat
          label="Low bid"
          value={s.low ? money(s.low.amount) : '—'}
          sub={
            s.low
              ? [L.party.get(s.low.vendorId)?.name, vsBudget(s.low.amount, s.budget)].filter(Boolean).join(' · ')
              : undefined
          }
        />
        <Stat
          label="Awarded"
          value={s.awarded.length ? money(s.awardedTotal) : '—'}
          sub={s.awarded.length ? `Billed ${money(s.billed)} · paid ${money(s.paid)}` : undefined}
        />
      </div>

      <section className="card mb-4">
        <div className="card-head">
          <h2>Subcontractors</h2>
          {open && (
            <Button
              size="sm"
              variant={s.bids.length === 0 ? 'default' : 'outline'}
              className="ml-auto"
              onClick={() => setInviting(true)}
            >
              <UserPlus /> Add subs
            </Button>
          )}
        </div>
        {s.bids.length === 0 ? (
          <div className="card-body flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted-foreground">
              {pkg.scope.trim() === '' && open
                ? 'Write the scope of work first, then invite subcontractors to bid.'
                : 'No subcontractors added yet. Invite the subs you want pricing from.'}
            </p>
            {open && (
              <div className="flex flex-wrap gap-2">
                {pkg.scope.trim() === '' && (
                  <Button size="sm" variant="outline" onClick={goScope}>
                    <Pencil className="size-3.5" /> Write scope
                  </Button>
                )}
                <Button size="sm" onClick={() => setInviting(true)}>
                  <UserPlus className="size-3.5" /> Add subs
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="grid-table bt-table">
              <thead>
                <tr>
                  <th>Subcontractor</th>
                  <th>Status</th>
                  <th>Sent</th>
                  <th>Received</th>
                  <th className="num">Bid</th>
                  <th className="w-44 text-right" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {s.bids.map((b) => {
                  const v = L.party.get(b.vendorId);
                  const to = vendorEmail(db, b.vendorId);
                  const label = bidStatusLabel(b);
                  const canEnter = b.status !== 'Awarded' && pkg.status !== 'Cancelled';
                  const canAward = b.amount > 0 && (b.status === 'Received' || b.status === 'Not selected') && pkg.status !== 'Cancelled';
                  const isUnsent = open && b.status === 'Invited' && !b.invited;
                  const isWaiting = open && b.status === 'Invited' && Boolean(b.invited);
                  const hasMenuActions =
                    (isUnsent && canEnter) ||
                    (canAward && canEnter) ||
                    b.status === 'Awarded' ||
                    open;

                  return (
                    <tr key={b.id}>
                      <td className="bt-wrap">
                        <div className="flex flex-wrap items-center gap-2">
                          {v ? (
                            <Link to={v.href} className="font-medium text-foreground hover:text-primary">
                              {v.name}
                            </Link>
                          ) : (
                            '—'
                          )}
                          <VendorStandingBadge standing={L.account.get(b.vendorId)?.vendorStanding} className="py-0 text-[10px]" />
                          {b.attachments.length > 0 && (
                            <span
                              className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground"
                              title={b.attachments.map((f) => f.name).join(', ')}
                            >
                              <Paperclip className="size-3" />
                              {b.attachments.length}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground">{to || 'No email on file'}</div>
                      </td>
                      <td className="whitespace-nowrap">
                        <Pill label={label} color={label === 'Not sent' ? STATUS_TONE.void : BID_STATUS_COLOR[b.status]} />
                      </td>
                      <td className="whitespace-nowrap">{fmtDate(b.invited) || <span className="muted">—</span>}</td>
                      <td className="whitespace-nowrap">{fmtDate(b.received) || <span className="muted">—</span>}</td>
                      <td className="num bold">
                        {b.amount > 0 ? (
                          canEnter ? (
                            <button
                              type="button"
                              className="font-semibold text-foreground hover:text-primary hover:underline"
                              onClick={() => setEntering(b)}
                              title="Edit bid"
                            >
                              {money(b.amount, true)}
                            </button>
                          ) : (
                            money(b.amount, true)
                          )
                        ) : (
                          <span className="muted font-normal">—</span>
                        )}
                        {b.amount > 0 && s.budget > 0 && (
                          <div className="text-xs font-normal text-muted-foreground">{vsBudget(b.amount, s.budget)}</div>
                        )}
                      </td>
                      <td className="whitespace-nowrap text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {isUnsent && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-8"
                              onClick={() => update((d) => markSent(d, pkg.id, [b.id]))}
                              title="Record this bid request as sent today"
                            >
                              <Send className="size-3.5" /> Mark sent
                            </Button>
                          )}
                          {isWaiting && canEnter && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-8"
                              onClick={() => setEntering(b)}
                            >
                              <Plus className="size-3.5" /> Enter bid
                            </Button>
                          )}
                          {canAward && (
                            <Button
                              type="button"
                              size="sm"
                              className="h-8"
                              onClick={() => setAwarding(b)}
                            >
                              <Award className="size-3.5" /> Award
                            </Button>
                          )}
                          {b.status === 'Declined' && canEnter && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-8"
                              onClick={() => setEntering(b)}
                            >
                              <Plus className="size-3.5" /> Enter bid
                            </Button>
                          )}
                          {b.status === 'Awarded' && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-8"
                              onClick={() => newBill(b)}
                            >
                              <FilePlus2 className="size-3.5" /> New bill
                            </Button>
                          )}

                          {hasMenuActions && (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="size-8 text-muted-foreground"
                                  aria-label={`More actions for ${v?.name ?? 'subcontractor'}`}
                                >
                                  <EllipsisVertical className="size-4" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-44">
                                {canEnter && (isUnsent || canAward || b.amount > 0) && (
                                  <DropdownMenuItem onSelect={() => setEntering(b)}>
                                    {b.amount > 0 ? <Pencil /> : <Plus />}
                                    {b.amount > 0 ? 'Edit bid' : 'Enter bid'}
                                  </DropdownMenuItem>
                                )}
                                {b.status === 'Awarded' && (
                                  <DropdownMenuItem
                                    disabled={!canUnaward(db, b.id)}
                                    onSelect={() => unaward(b)}
                                  >
                                    <Undo2 /> Undo award
                                  </DropdownMenuItem>
                                )}
                                {open && b.status === 'Invited' && (
                                  <DropdownMenuItem onSelect={() => update((d) => declineBid(d, b.id))}>
                                    <X /> Mark declined
                                  </DropdownMenuItem>
                                )}
                                {open && b.status !== 'Awarded' && (
                                  <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                      className="text-destructive focus:text-destructive"
                                      onSelect={() =>
                                        window.confirm(`Remove ${v?.name} from this bid package?`) &&
                                        update((d) => removeBid(d, b.id))
                                      }
                                    >
                                      <Trash2 /> Remove sub
                                    </DropdownMenuItem>
                                  </>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {priced.length > 0 && <CompareCard pkg={pkg} bids={priced} budget={s.budget} onAward={setAwarding} />}

      {s.awarded.length > 0 && (
        <section className="card mb-4">
          <div className="card-head">
            <h2>Awarded</h2>
          </div>
          <div className="card-body flex flex-col gap-4">
            {s.awarded.map((b) => {
              const bills = awardBills(db, b.id);
              return (
                <div key={b.id}>
                  <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                    <b>{L.party.get(b.vendorId)?.name}</b>
                    <span className="text-muted-foreground">
                      Awarded {fmtDate(b.awarded ?? '')} for <b className="text-foreground">{money(b.amount, true)}</b>
                    </span>
                    <span className="grow" />
                    <Button type="button" size="sm" variant="outline" onClick={() => newBill(b)}>
                      <FilePlus2 className="size-3.5" /> New bill against this award
                    </Button>
                  </div>
                  <AwardBills bills={bills} />
                </div>
              );
            })}
          </div>
        </section>
      )}

      <History match={(a) => a.bidPackageId === pkg.id} empty="No history recorded for this package yet." />
      <RecordSections collection="bidPackages" id={pkg.id} />

      {inviting && <InviteDialog pkg={pkg} onClose={() => setInviting(false)} />}
      {entering && <BidDialog pkg={pkg} bid={entering} onClose={() => setEntering(null)} />}
      {awarding && <AwardDialog pkg={pkg} bid={awarding} onClose={() => setAwarding(null)} />}
    </div>
  );
}

/** The bills made against one award: what each is for, where it stands, and what's still owed. */
function AwardBills({ bills }: { bills: Bill[] }) {
  const { db } = useStoreOf<BidsDb>();
  const today = todayYmd();
  return (
    <div className="table-wrap">
      <table className="grid-table bt-table">
        <thead>
          <tr>
            <th>Bill</th>
            <th>Status</th>
            <th>Due</th>
            <th className="num">Amount</th>
            <th className="num">Paid</th>
            <th className="num">Owed</th>
          </tr>
        </thead>
        <tbody>
          {bills.map((b) => {
            const stage = billStage(db, b, today);
            const m = billMoney(db, b);
            const counts = b.status === 'Open' || b.status === 'Paid';
            const meta = [b.title.trim() ? `#${b.number}` : '', b.vendorRef && `Ref ${b.vendorRef}`].filter(Boolean).join(' · ');
            return (
              <tr key={b.id} className={b.status === 'Void' ? 'text-muted-foreground' : ''}>
                <td>
                  <Link to={`/bills/${b.id}`} className="font-medium text-primary hover:underline">
                    <Receipt size={13} className="mr-1 inline" />
                    {billDisplayName(b)}
                  </Link>
                  {meta && <div className="text-xs text-muted-foreground">{meta}</div>}
                </td>
                <td>
                  <Pill label={stage} color={BILL_STAGE_COLOR[stage]} />
                </td>
                <td className={'whitespace-nowrap' + (stage === 'Overdue' ? ' font-medium text-destructive' : '')}>
                  {fmtDate(b.due)}
                </td>
                <td className="num">{money(m.amount, true)}</td>
                <td className="num">
                  {m.paid ? (
                    <>
                      {money(m.paid, true)}
                      <PaidOn count={m.payments} last={m.lastPaid} />
                    </>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td className="num bold">{counts ? money(m.balance, true) : <span className="muted">—</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {bills.length === 0 && <div className="wt-empty">No bills yet.</div>}
    </div>
  );
}
