// The dialogs on a bid package's Bids view: add subs, enter a bid, award one.
import { changeAttachments } from '../../components/attach';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Award, Search, Star, UserPlus } from 'lucide-react';
import { Modal } from '../../components/Layout';
import { Field } from '../../components/Forms';
import { Attachments } from '../../components/Attachments';
import { VendorStandingBadge } from '../../components/Party';
import { Button } from '@/components/ui/button';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { usePicked } from '@/lib/usePicked';
import { isDoNotUseVendor, isPreferredVendor } from '../../contacts';
import { money, uid, todayYmd, isVendor } from '../../model';
import { cn } from '@/lib/utils';
import type { Bid, BidPackage, BidsDb } from './types';
import { awardBid, editBid, inviteVendors, recordBid, vendorEmail } from './bids';

/** Pick subs to invite: searchable list with trade-matching & preferred vendors surfaced first; Do Not Use excluded. */
export function InviteDialog({ pkg, onClose }: { pkg: BidPackage; onClose: () => void }) {
  const { db, update } = useStoreOf<BidsDb>();
  const L = useLookups();
  const [q, setQ] = useState('');
  const [preferredOnly, setPreferredOnly] = useState(false);
  const tradeName = db.costCodes.find((c) => c.id === pkg.costCodeId)?.name ?? '';
  const trade = tradeName.toLowerCase();
  const already = new Set(db.bids.filter((b) => b.packageId === pkg.id).map((b) => b.vendorId));
  const onJob = new Set((L.linksByJob.get(pkg.jobId) ?? []).map((l) => l.partyId));
  const matches = (t?: string) => !!trade && !!t && (t.toLowerCase() === trade || trade.includes(t.toLowerCase()) || t.toLowerCase().includes(trade));
  const eligible = db.accounts.filter((a) => isVendor(a) && !already.has(a.id));
  const excludedDoNotUseCount = eligible.filter(isDoNotUseVendor).length;
  const allVendors = eligible
    .filter((a) => !isDoNotUseVendor(a))
    .sort(
      (a, b) =>
        Number(matches(b.trade)) - Number(matches(a.trade)) ||
        Number(isPreferredVendor(b)) - Number(isPreferredVendor(a)) ||
        Number(onJob.has(b.id)) - Number(onJob.has(a.id)) ||
        a.name.localeCompare(b.name),
    );
  const preferredCount = allVendors.filter(isPreferredVendor).length;
  const matchingVendors = allVendors.filter((v) => matches(v.trade));
  const [picked, toggle] = usePicked(() => (matchingVendors.length <= 5 ? matchingVendors.map((v) => v.id) : []));
  const needle = q.trim().toLowerCase();
  const filtered = allVendors.filter((v) => {
    if (preferredOnly && !isPreferredVendor(v)) return false;
    if (!needle) return true;
    const hay = [v.name, v.trade ?? '', v.vendorStanding ?? '', vendorEmail(db, v.id)].join(' ').toLowerCase();
    return hay.includes(needle);
  });

  return (
    <Modal title="Add subcontractors" onClose={onClose}>
      {allVendors.length === 0 ? (
        <p className="form-note">
          {excludedDoNotUseCount > 0
            ? `No eligible vendors left to invite (${excludedDoNotUseCount} marked Do Not Use). Add more under Contacts → Companies.`
            : 'Every vendor is already on this package. Add more under Contacts → Companies with the Vendor or Subcontractor type.'}
        </p>
      ) : (
        <>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              className="b-input h-9 w-full pl-9 text-sm"
              placeholder="Search subcontractors by name, trade, or email…"
              aria-label="Search subcontractors"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              autoFocus
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {filtered.length} vendor{filtered.length === 1 ? '' : 's'}
              {tradeName && matchingVendors.length > 0 && !needle && !preferredOnly ? ` · ${matchingVendors.length} matching ${tradeName}` : ''}
              {excludedDoNotUseCount > 0 ? ` · ${excludedDoNotUseCount} Do Not Use excluded` : ''}
            </span>
            <div className="flex items-center gap-2">
              {preferredCount > 0 && (
                <button
                  type="button"
                  aria-pressed={preferredOnly}
                  onClick={() => setPreferredOnly((v) => !v)}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors',
                    preferredOnly
                      ? 'border-transparent bg-[var(--warning-soft)] text-[var(--warning-strong)]'
                      : 'border-border bg-card text-muted-foreground hover:text-foreground',
                  )}
                >
                  <Star className={cn('size-3', preferredOnly && 'fill-current')} />
                  Preferred only ({preferredCount})
                </button>
              )}
              {picked.size > 0 && <span className="font-medium text-foreground">{picked.size} selected</span>}
            </div>
          </div>
          <div className="flex max-h-80 flex-col gap-0.5 overflow-y-auto rounded-lg border border-border p-1">
            {filtered.length === 0 ? (
              <div className="px-3 py-6 text-center text-sm text-muted-foreground">
                {needle ? `No subcontractors match “${q}”.` : 'No preferred subcontractors available.'}
              </div>
            ) : (
              filtered.map((v) => {
                const email = vendorEmail(db, v.id);
                const isMatch = matches(v.trade);
                return (
                  <label
                    key={v.id}
                    className="flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm hover:bg-muted/60"
                  >
                    <input type="checkbox" checked={picked.has(v.id)} onChange={() => toggle(v.id)} />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-foreground">{v.name}</span>
                        <VendorStandingBadge standing={v.vendorStanding} className="py-0 text-[10px]" />
                        {v.trade && <span className="text-xs text-muted-foreground">· {v.trade}</span>}
                        {isMatch && (
                          <span className="rounded-full bg-[var(--success-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--success-strong)]">
                            Matches trade
                          </span>
                        )}
                        {onJob.has(v.id) && (
                          <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                            On job
                          </span>
                        )}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">{email || 'No email on file'}</span>
                    </span>
                  </label>
                );
              })
            )}
          </div>
        </>
      )}
      <div className="row-end">
        <span style={{ flex: 1 }} />
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button
          type="button"
          disabled={picked.size === 0}
          onClick={() => {
            update((d) => inviteVendors(d, pkg.id, [...picked]));
            onClose();
          }}
        >
          <UserPlus /> Add {picked.size || ''} sub{picked.size === 1 ? '' : 's'}
        </Button>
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
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Total bid ($)">
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            className="tabular-nums"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder={itemSum ? `${itemSum.toFixed(2)} (from items)` : '0.00'}
            autoFocus
          />
        </Field>
        <Field label="Received">
          <input type="date" value={received} onChange={(e) => setReceived(e.target.value)} />
        </Field>
        <Field label="Price good until">
          <input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
        </Field>
      </div>

      {pkg.items.length > 0 && (
        <div className="rounded-lg border border-border bg-muted/25 p-3.5">
          <div className="mb-2.5 flex items-baseline justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Price per item <span className="font-normal normal-case tracking-normal">(optional)</span>
            </span>
            {itemSum > 0 && (
              <span className="text-xs font-medium tabular-nums text-foreground">Items sum: {money(itemSum, true)}</span>
            )}
          </div>
          <div className="divide-y divide-border/60">
            {pkg.items.map((i) => {
              const qtyMeta = i.unit === 'lump' ? 'Lump sum' : `${i.quantity} ${i.unit}`.trim();
              return (
                <label key={i.id} className="grid grid-cols-[minmax(0,1fr)_140px] items-center gap-3 py-2 first:pt-0 last:pb-0 text-sm">
                  <span className="min-w-0">
                    <span className="block leading-snug text-foreground">{i.description || <span className="text-muted-foreground">Untitled item</span>}</span>
                    {qtyMeta && <span className="block text-xs text-muted-foreground">{qtyMeta}</span>}
                  </span>
                  <div className="relative flex items-center">
                    <span className="pointer-events-none absolute left-2.5 text-xs text-muted-foreground">$</span>
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      className="h-9 w-full rounded-md border border-input bg-background py-1.5 pl-6 pr-2.5 text-right text-sm tabular-nums outline-none transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
                      value={prices[i.id] ?? ''}
                      onChange={(e) => setPrices((p) => ({ ...p, [i.id]: e.target.value }))}
                      aria-label={`Price for ${i.description}`}
                    />
                  </div>
                </label>
              );
            })}
          </div>
          {mismatch && (
            <p className="mt-2.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
              The item prices add up to {money(itemSum, true)}, not {money(Number(amount), true)}. Total bid is what counts.
            </p>
          )}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Includes">
          <textarea rows={3} value={inclusions} onChange={(e) => setInclusions(e.target.value)} placeholder="e.g. Permit, materials, cleanup" />
        </Field>
        <Field label="Excludes">
          <textarea rows={3} value={exclusions} onChange={(e) => setExclusions(e.target.value)} placeholder="e.g. Fixtures, patch and paint" />
        </Field>
      </div>

      <Field label="Notes">
        <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Can start Jan 11, 2-week lead time" />
      </Field>

      <div className="flex flex-col gap-1.5">
        <span className="field-label">Their quote</span>
        <Attachments
          files={live.attachments}
          place={{ record: { collection: 'bids', id: live.id }, job: live.jobId }}
          onChange={(change) => update((d) => changeAttachments(d, d.bids.find((b) => b.id === bid.id)?.attachments, change, (next) => editBid(d, bid.id, () => ({ attachments: next }))))}
          hint="Attach the PDF or photo they sent."
        />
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
