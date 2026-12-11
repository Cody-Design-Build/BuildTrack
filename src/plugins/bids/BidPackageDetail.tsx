import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Award, Ban, FilePlus2, Mail, Pencil, Plus, Receipt, RotateCcw, Send, Trash2, Undo2, UserPlus, X } from 'lucide-react';
import { DocNotFound, DocPage } from '../../components/DocPage';
import { Breadcrumb, useJobRecordCrumb } from '../../navigation';
import { jobHref } from '../../urls';
import { Stat } from '../../components/Stat';
import { bidPackageDocument } from './document';
import { Button } from '@/components/ui/button';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { money, uid, pct, fmtDate, todayYmd } from '../../model';
import { DEFAULT_BID_DISPLAY, type Bid, type BidPackage, type BidsDb } from './types';
import {
  BID_STATUS_COLOR, PACKAGE_STATUS_COLOR, awardBills, bidStatusLabel, cancelPackage, canUnaward, declineBid, deletePackage, editPackage, inviteEmail, isPackageOpen,
  markSent, packageLabel, packageSummary, removeBid, reopenPackage, unawardBid, vendorEmail,
} from './bids';
import type { Bill } from '../../core/money-out/types';
import { BILL_STAGE_COLOR, billDisplayName, billFromAward, billMoney, billStage } from '../../core/money-out/bills';
import { PaidOn } from '../../components/Payments';
import { Pill } from '../../components/Status';
import { History } from '../../components/History';
import { RecordSections } from '../../components/RecordSections';
import { STATUS_TONE } from '../../colors';
import { ScopeView } from './ScopeView';
import { CompareCard } from './CompareCard';
import { AwardDialog, BidDialog, EmailDialog, InviteDialog } from './BidDialogs';

type View = 'bids' | 'scope' | 'document';
const VIEWS: { id: View; label: string }[] = [
  { id: 'bids', label: 'Bids' },
  { id: 'scope', label: 'Scope' },
  { id: 'document', label: 'Document' },
];

export default function BidPackageDetail() {
  const { id = '' } = useParams();
  const { db, update } = useStoreOf<BidsDb>();
  const L = useLookups();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const view = (VIEWS.some((v) => v.id === params.get('view')) ? params.get('view') : 'bids') as View;
  const setView = (v: View) => setParams(v === 'bids' ? {} : { view: v }, { replace: true });

  const pkg = db.bidPackages.find((x) => x.id === id);
  const crumbItems = useJobRecordCrumb(pkg?.jobId ?? '', pkg ? packageLabel(pkg) : 'Bid package');
  if (!pkg) return <DocNotFound noun="Bid package" list="/bids" listLabel="bid packages" />;
  const job = L.job.get(pkg.jobId);
  const s = packageSummary(db, pkg);
  const open = isPackageOpen(pkg);
  const display = {
    quantities: pkg.display?.quantities ?? DEFAULT_BID_DISPLAY.quantities,
    unit: pkg.display?.unit ?? DEFAULT_BID_DISPLAY.unit,
  };
  const setDisplay = (patch: Partial<typeof display>) => update((d) => editPackage(d, pkg.id, () => ({ display: { ...display, ...patch } })));
  const sendAll = () => {
    const ids = s.bids.filter((b) => b.status === 'Invited' && !b.invited).map((b) => b.id);
    if (!ids.length) return;
    if (!window.confirm(`Mark the package as sent today to ${ids.length} sub${ids.length === 1 ? '' : 's'}? Use this if you emailed it yourself. The Email button next to each sub does this for you.`)) return;
    update((d) => markSent(d, pkg.id, ids));
  };
  const del = () => {
    if (!window.confirm(`Delete ${packageLabel(pkg)}? This draft and its invite list will be removed.`)) return;
    update((d) => deletePackage(d, pkg.id));
    nav(jobHref(pkg.jobId, 'bids'), { replace: true });
  };
  const cancel = () => window.confirm('Cancel this bid package? It stops counting as out for bid. You can reopen it later.') && update((d) => cancelPackage(d, pkg.id));

  return (
    <DocPage
      crumb={<Breadcrumb items={crumbItems} />}
      title={`${packageLabel(pkg)}${pkg.title ? ` · ${pkg.title}` : ''}`}
      docTitle={`${packageLabel(pkg)}${pkg.title ? ` - ${pkg.title}` : ''}`}
      record={{ collection: 'bidPackages', id: pkg.id }}
      actions={
        <>
          {open && s.notSent > 0 && <button type="button" className="btn primary" onClick={sendAll}><Send size={14} /> Mark as sent</button>}
          {pkg.status === 'Draft' && <button type="button" className="btn" onClick={del}><Trash2 size={14} /> Delete</button>}
          {pkg.status === 'Out for bid' && <button type="button" className="btn" onClick={cancel}><Ban size={14} /> Cancel</button>}
          {pkg.status === 'Cancelled' && <button type="button" className="btn" onClick={() => update((d) => reopenPackage(d, pkg.id))}><RotateCcw size={14} /> Reopen</button>}
        </>
      }
      back={{ to: jobHref(pkg.jobId, 'bids'), label: `${job?.name ?? 'Job'} · Bids` }}
      status={
        <>
          <Pill label={pkg.status} color={PACKAGE_STATUS_COLOR[pkg.status]} />
          <span className="text-xs text-muted-foreground">Bids due {fmtDate(pkg.due) || '—'}</span>
        </>
      }
      views={VIEWS}
      view={view}
      onView={setView}
      document={bidPackageDocument(db, pkg)}
      documentOptions={
        <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={display.quantities} disabled={!open} onChange={(e) => setDisplay({ quantities: e.target.checked })} />
            Show qty
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={display.unit} disabled={!open} onChange={(e) => setDisplay({ unit: e.target.checked })} />
            Show unit
          </label>
        </div>
      }
    >
      {view === 'bids' && <BidsView pkg={pkg} goScope={() => setView('scope')} />}
      {view === 'scope' && <ScopeView pkg={pkg} />}
    </DocPage>
  );
}

const vsBudget = (amount: number, budget: number) => (budget ? `${amount <= budget ? '' : '+'}${pct(((amount - budget) / budget) * 100)} vs budget` : '');

function BidsView({ pkg, goScope }: { pkg: BidPackage; goScope: () => void }) {
  const { db, update } = useStoreOf<BidsDb>();
  const L = useLookups();
  const nav = useNavigate();
  const s = packageSummary(db, pkg);
  const open = isPackageOpen(pkg);
  const [inviting, setInviting] = useState(false);
  const [entering, setEntering] = useState<Bid | null>(null);
  const [awarding, setAwarding] = useState<Bid | null>(null);
  const [emailing, setEmailing] = useState<Bid | null>(null);
  const priced = s.bids.filter((b) => b.amount > 0 && b.status !== 'Declined').sort((a, b) => a.amount - b.amount);

  const email = (b: Bid) => {
    const e = inviteEmail(db, pkg, b.vendorId);
    if (!e.to) return setEmailing(b);
    window.location.href = e.href;
    if (!b.invited) update((d) => markSent(d, pkg.id, [b.id]));
  };
  const unaward = (b: Bid) => {
    if (!canUnaward(db, b.id)) return window.alert('Its bill has been approved, so this award can no longer be undone. Void or change the bill instead.');
    if (window.confirm(`Undo the award to ${L.party.get(b.vendorId)?.name}? Its draft bill will be deleted.`)) update((d) => unawardBid(d, b.id));
  };
  const newBill = (b: Bid) => {
    const id = uid('bill');
    update((d) => billFromAward(d, { jobId: pkg.jobId, vendorId: b.vendorId, bidId: b.id, title: pkg.title, costCodeId: pkg.costCodeId }, id));
    nav(`/bills/${id}`);
  };

  return (
    <div className="b-wrap">
      <div className="b-summary">
        <Stat label="Budget" value={s.budget ? money(s.budget) : '—'} sub={s.budget ? 'Approved cost for this cost code' : pkg.costCodeId ? 'Nothing budgeted for this cost code' : 'Set a cost code to compare'} />
        <Stat label="Bids back" value={`${s.received} of ${s.bids.length}`} sub={s.notSent ? `${s.notSent} not sent yet` : s.waiting ? `${s.waiting} still to reply` : s.bids.length ? 'Everyone has replied' : 'Nobody invited yet'} />
        <Stat label="Low bid" value={s.low ? money(s.low.amount) : '—'} sub={s.low ? [L.party.get(s.low.vendorId)?.name, vsBudget(s.low.amount, s.budget)].filter(Boolean).join(' · ') : undefined} />
        <Stat label="Awarded" value={s.awarded.length ? money(s.awardedTotal) : '—'} sub={s.awarded.length ? `Billed ${money(s.billed)} · paid ${money(s.paid)}` : undefined} />
      </div>

      {pkg.scope.trim() === '' && open && (
        <div className="card b-empty mb-4">
          <p>Write the scope of work before you send this out.</p>
          <button type="button" className="btn primary" onClick={goScope}><Pencil size={14} /> Write the scope</button>
        </div>
      )}

      <section className="card mb-4">
        <div className="card-head">
          <h2>Subcontractors</h2>
          {open && <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setInviting(true)}><UserPlus /> Add subs</Button>}
        </div>
        {s.bids.length === 0 ? (
          <div className="wt-empty">Nobody invited yet. Add the subs you want pricing from{open ? '' : '.'}</div>
        ) : (
          <div className="table-wrap">
            <table className="grid-table bt-table">
              <thead>
                <tr>
                  <th>Sub</th>
                  <th>Status</th>
                  <th>Sent</th>
                  <th>Received</th>
                  <th className="num">Bid</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {s.bids.map((b) => {
                  const v = L.party.get(b.vendorId);
                  const to = vendorEmail(db, b.vendorId);
                  const label = bidStatusLabel(b);
                  return (
                    <tr key={b.id}>
                      <td className="bt-wrap">
                        {v ? <Link to={v.href} className="font-medium hover:text-primary">{v.name}</Link> : '—'}
                        <div className="text-xs text-muted-foreground">{to || 'No email on file'}</div>
                      </td>
                      <td><Pill label={label} color={label === 'Not sent' ? STATUS_TONE.void : BID_STATUS_COLOR[b.status]} /></td>
                      <td className="whitespace-nowrap">{fmtDate(b.invited) || <span className="muted">—</span>}</td>
                      <td className="whitespace-nowrap">{fmtDate(b.received) || <span className="muted">—</span>}</td>
                      <td className="num bold">
                        {b.amount > 0 ? money(b.amount, true) : <span className="muted font-normal">—</span>}
                        {b.amount > 0 && s.budget > 0 && <div className="text-xs font-normal text-muted-foreground">{vsBudget(b.amount, s.budget)}</div>}
                      </td>
                      <td className="whitespace-nowrap text-right">
                        {open && b.status === 'Invited' && (
                          <button type="button" className="btn btn-sm" onClick={() => email(b)} title={b.invited ? 'Email the package again' : 'Opens an email in your mail app and records it as sent'}><Mail size={14} /> {b.invited ? 'Email again' : 'Email'}</button>
                        )}
                        {b.status !== 'Awarded' && pkg.status !== 'Cancelled' && (
                          <button type="button" className="btn btn-sm ml-1" onClick={() => setEntering(b)}>{b.amount > 0 ? <><Pencil size={14} /> Edit bid</> : <><Plus size={14} /> Enter bid</>}</button>
                        )}
                        {b.amount > 0 && (b.status === 'Received' || b.status === 'Not selected') && pkg.status !== 'Cancelled' && (
                          <button type="button" className="btn btn-sm primary ml-1" onClick={() => setAwarding(b)}><Award size={14} /> Award</button>
                        )}
                        {b.status === 'Awarded' && (
                          <button type="button" className="btn btn-sm ml-1" onClick={() => unaward(b)} disabled={!canUnaward(db, b.id)} title={canUnaward(db, b.id) ? 'Undo the award and delete its draft bill' : 'Its bill has been approved'}><Undo2 size={14} /> Undo award</button>
                        )}
                        {open && b.status === 'Invited' && (
                          <button type="button" className="icon-btn ml-1" title="Declined to bid" aria-label={`${v?.name} declined`} onClick={() => update((d) => declineBid(d, b.id))}><X size={14} /></button>
                        )}
                        {open && b.status !== 'Awarded' && (
                          <button type="button" className="icon-btn" title="Take off the list" aria-label={`Remove ${v?.name}`} onClick={() => window.confirm(`Take ${v?.name} off this package?`) && update((d) => removeBid(d, b.id))}><Trash2 size={14} /></button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {open && s.bids.some((b) => b.status === 'Invited') && (
          <div className="card-body pt-2 text-xs text-muted-foreground">
            <b>Email</b> opens a ready-to-send message in your mail app and records the date. Attach the PDF (Print / PDF) and the package's files before sending.
          </div>
        )}
      </section>

      {priced.length > 0 && <CompareCard pkg={pkg} bids={priced} budget={s.budget} onAward={setAwarding} />}

      {s.awarded.length > 0 && (
        <section className="card mb-4">
          <div className="card-head"><h2>Awarded</h2></div>
          <div className="card-body flex flex-col gap-4">
            {s.awarded.map((b) => {
              const bills = awardBills(db, b.id);
              return (
                <div key={b.id}>
                  <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                    <b>{L.party.get(b.vendorId)?.name}</b>
                    <span className="text-muted-foreground">Awarded {fmtDate(b.awarded ?? '')} for <b className="text-foreground">{money(b.amount, true)}</b></span>
                    <span className="grow" />
                    <button type="button" className="btn btn-sm" onClick={() => newBill(b)}><FilePlus2 size={14} /> New bill against this award</button>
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
      {emailing && <EmailDialog pkg={pkg} bid={emailing} onClose={() => setEmailing(null)} />}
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
                  <Link to={`/bills/${b.id}`} className="font-medium text-primary hover:underline"><Receipt size={13} className="mr-1 inline" />{billDisplayName(b)}</Link>
                  {meta && <div className="text-xs text-muted-foreground">{meta}</div>}
                </td>
                <td><Pill label={stage} color={BILL_STAGE_COLOR[stage]} /></td>
                <td className={'whitespace-nowrap' + (stage === 'Overdue' ? ' font-medium text-destructive' : '')}>{fmtDate(b.due)}</td>
                <td className="num">{money(m.amount, true)}</td>
                <td className="num">{m.paid ? <>{money(m.paid, true)}<PaidOn count={m.payments} last={m.lastPaid} /></> : <span className="muted">—</span>}</td>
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
