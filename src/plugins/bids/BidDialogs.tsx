// The dialogs on a bid package's Bids view: add subs, email one, enter a bid, award one.
import { changeAttachments } from '../../components/attach';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Award, ClipboardCopy, Send, UserPlus } from 'lucide-react';
import { Modal } from '../../components/Layout';
import { Field } from '../../components/Forms';
import { Attachments } from '../../components/Attachments';
import { Button } from '@/components/ui/button';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { usePicked } from '@/lib/usePicked';
import { money, uid, todayYmd, isVendor } from '../../model';
import type { Bid, BidPackage, BidsDb } from './types';
import { awardBid, editBid, inviteEmail, inviteVendors, markSent, recordBid, vendorEmail } from './bids';

/** Pick subs to invite: vendors whose trade matches the package first. */
export function InviteDialog({ pkg, onClose }: { pkg: BidPackage; onClose: () => void }) {
  const { db, update } = useStoreOf<BidsDb>();
  const L = useLookups();
  const trade = db.costCodes.find((c) => c.id === pkg.costCodeId)?.name.toLowerCase() ?? '';
  const already = new Set(db.bids.filter((b) => b.packageId === pkg.id).map((b) => b.vendorId));
  const onJob = new Set((L.linksByJob.get(pkg.jobId) ?? []).map((l) => l.partyId));
  const matches = (t?: string) => !!trade && !!t && (t.toLowerCase() === trade || trade.includes(t.toLowerCase()) || t.toLowerCase().includes(trade));
  const vendors = db.accounts.filter((a) => isVendor(a) && !already.has(a.id))
    .sort((a, b) => Number(matches(b.trade)) - Number(matches(a.trade)) || a.name.localeCompare(b.name));
  const [picked, toggle] = usePicked(() => vendors.filter((v) => matches(v.trade)).map((v) => v.id));
  return (
    <Modal title="Add subcontractors" onClose={onClose}>
      {vendors.length === 0 && <p className="form-note">Every vendor is already on this package. Add more under Accounts with the Vendor or Subcontractor type.</p>}
      <div className="flex max-h-80 flex-col gap-0.5 overflow-y-auto">
        {vendors.map((v) => (
          <label key={v.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/60">
            <input type="checkbox" checked={picked.has(v.id)} onChange={() => toggle(v.id)} />
            <span className="font-medium">{v.name}</span>
            {v.trade && <span className="text-muted-foreground">· {v.trade}</span>}
            {matches(v.trade) && <span className="text-xs text-[var(--success-strong)]">matches trade</span>}
            {onJob.has(v.id) && <span className="text-xs text-muted-foreground">on this job</span>}
            <span className="ml-auto text-xs text-muted-foreground">{vendorEmail(db, v.id) || 'no email'}</span>
          </label>
        ))}
      </div>
      <div className="row-end">
        <span style={{ flex: 1 }} />
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="button" disabled={picked.size === 0} onClick={() => { update((d) => inviteVendors(d, pkg.id, [...picked])); onClose(); }}>
          <UserPlus /> Add {picked.size || ''} sub{picked.size === 1 ? '' : 's'}
        </Button>
      </div>
    </Modal>
  );
}

/** For a sub with no email on file: show the message to copy, and mark it sent. */
export function EmailDialog({ pkg, bid, onClose }: { pkg: BidPackage; bid: Bid; onClose: () => void }) {
  const { db, update } = useStoreOf<BidsDb>();
  const L = useLookups();
  const e = inviteEmail(db, pkg, bid.vendorId);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard?.writeText(`Subject: ${e.subject}\n\n${e.body}`).catch(() => {});
    setCopied(true);
  };
  return (
    <Modal title={`Email ${L.party.get(bid.vendorId)?.name ?? 'sub'}`} onClose={onClose} wide>
      <p className="form-note">There's no email address on file for this sub. Copy the message into your mail app (or add their email on their account), then mark it sent.</p>
      <Field label="Subject"><input readOnly value={e.subject} /></Field>
      <Field label="Message"><textarea readOnly className="min-h-64 w-full" value={e.body} /></Field>
      <div className="row-end">
        <span style={{ flex: 1 }} />
        <Button type="button" variant="outline" onClick={copy}><ClipboardCopy /> {copied ? 'Copied' : 'Copy message'}</Button>
        <Button type="button" onClick={() => { update((d) => markSent(d, pkg.id, [bid.id])); onClose(); }}><Send /> Mark as sent today</Button>
      </div>
    </Modal>
  );
}

/** Enter (or correct) a sub's bid as it came back: total, item prices, terms and their quote. */
export function BidDialog({ pkg, bid, onClose }: { pkg: BidPackage; bid: Bid; onClose: () => void }) {
  const { db, update } = useStoreOf<BidsDb>();
  const L = useLookups();
  const live = db.bids.find((b) => b.id === bid.id) ?? bid; // attachments save straight away
  const [received, setReceived] = useState(bid.received || todayYmd());
  const [amount, setAmount] = useState(bid.amount ? String(bid.amount) : '');
  const [prices, setPrices] = useState<Record<string, string>>(() => Object.fromEntries(pkg.items.map((i) => [i.id, bid.itemPrices[i.id] ? String(bid.itemPrices[i.id]) : ''])));
  const [inclusions, setInclusions] = useState(bid.inclusions);
  const [exclusions, setExclusions] = useState(bid.exclusions);
  const [validUntil, setValidUntil] = useState(bid.validUntil);
  const [notes, setNotes] = useState(bid.notes);
  const itemPrices = Object.fromEntries(Object.entries(prices).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)]));
  const itemSum = Object.values(itemPrices).reduce((s, n) => s + n, 0);
  const total = Number(amount) || itemSum;
  const mismatch = itemSum > 0 && Number(amount) > 0 && Math.abs(itemSum - Number(amount)) > 0.005;
  const save = () => {
    update((d) => recordBid(d, bid.id, { amount: total, itemPrices, inclusions: inclusions.trim(), exclusions: exclusions.trim(), notes: notes.trim(), validUntil, received }));
    onClose();
  };
  return (
    <Modal title={`${bid.amount ? 'Edit' : 'Enter'} bid · ${L.party.get(bid.vendorId)?.name ?? ''}`} onClose={onClose} wide>
      <div className="field-row">
        <Field label="Total bid">
          <input type="number" inputMode="decimal" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={itemSum ? `${itemSum} (sum of items)` : ''} autoFocus />
        </Field>
        <Field label="Received">
          <input type="date" value={received} onChange={(e) => setReceived(e.target.value)} />
        </Field>
        <Field label="Price good until">
          <input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
        </Field>
      </div>
      {pkg.items.length > 0 && (
        <div className="mb-3">
          <div className="mb-1 text-sm font-medium">Price per item <span className="font-normal text-muted-foreground">(optional)</span></div>
          <div className="flex flex-col gap-1">
            {pkg.items.map((i) => (
              <label key={i.id} className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{i.description}</span>
                <input type="number" inputMode="decimal" min="0" step="0.01" className="w-32 text-right" value={prices[i.id] ?? ''} onChange={(e) => setPrices((p) => ({ ...p, [i.id]: e.target.value }))} aria-label={`Price for ${i.description}`} />
              </label>
            ))}
          </div>
          {mismatch && <p className="mt-1 text-xs text-destructive">The items add up to {money(itemSum, true)}, not {money(Number(amount), true)}. The total is what counts.</p>}
        </div>
      )}
      <div className="field-row">
        <Field label="Includes"><textarea className="min-h-16" value={inclusions} onChange={(e) => setInclusions(e.target.value)} placeholder="e.g. Permit, materials, cleanup" /></Field>
        <Field label="Excludes"><textarea className="min-h-16" value={exclusions} onChange={(e) => setExclusions(e.target.value)} placeholder="e.g. Fixtures, patch and paint" /></Field>
      </div>
      <Field label="Notes"><input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Can start Jan 11" /></Field>
      <div className="mb-3">
        <div className="mb-1 text-sm font-medium">Their quote</div>
        <Attachments files={live.attachments} place={{ record: { collection: 'bids', id: live.id }, job: live.jobId }} onChange={(change) => update((d) => changeAttachments(d, d.bids.find((b) => b.id === bid.id)?.attachments, change, (next) => editBid(d, bid.id, () => ({ attachments: next }))))} hint="Attach the PDF or photo they sent." />
      </div>
      <div className="row-end">
        <span style={{ flex: 1 }} />
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="button" onClick={save} disabled={!(total > 0)}>Save bid {total > 0 ? money(total, true) : ''}</Button>
      </div>
    </Modal>
  );
}

export function AwardDialog({ pkg, bid, onClose }: { pkg: BidPackage; bid: Bid; onClose: () => void }) {
  const { db, update } = useStoreOf<BidsDb>();
  const L = useLookups();
  const nav = useNavigate();
  const others = db.bids.filter((b) => b.packageId === pkg.id && b.id !== bid.id && b.status === 'Received');
  const alreadyAwarded = db.bids.filter((b) => b.packageId === pkg.id && b.status === 'Awarded');
  const [othersOut, setOthersOut] = useState(alreadyAwarded.length === 0);
  const award = (open: boolean) => {
    const billId = uid('bill');
    update((d) => awardBid(d, bid.id, othersOut, billId));
    onClose();
    if (open) nav(`/bills/${billId}`);
  };
  return (
    <Modal title={`Award to ${L.party.get(bid.vendorId)?.name ?? 'this sub'}`} onClose={onClose}>
      <p className="form-note">
        Awarding {money(bid.amount, true)} creates a <b>draft bill</b> from {L.party.get(bid.vendorId)?.name} for that amount on this job, coded to this package's cost code. Check it against their invoice before approving it to pay. For progress billing, lower it to their first invoice and add more bills later.
      </p>
      {alreadyAwarded.length > 0 && (
        <p className="form-note text-sm">This package is already awarded to {alreadyAwarded.map((b) => L.party.get(b.vendorId)?.name).join(', ')}. Award this one too if the scope is split between them.</p>
      )}
      {others.length > 0 && (
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={othersOut} onChange={(e) => setOthersOut(e.target.checked)} />
          Mark the other {others.length === 1 ? 'bid' : `${others.length} bids`} as not selected
        </label>
      )}
      <div className="row-end">
        <span style={{ flex: 1 }} />
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="button" variant="outline" onClick={() => award(false)}>Award</Button>
        <Button type="button" onClick={() => award(true)}><Award /> Award and open the bill</Button>
      </div>
    </Modal>
  );
}
