import { Award, Check } from 'lucide-react';
import { useLookups } from '../../lookups';
import { money, fmtDate } from '../../model';
import { cn } from '@/lib/utils';
import { Pill } from '../../components/Status';
import { VendorStandingBadge } from '../../components/Party';
import type { Bid, BidPackage } from './types';
import { BID_STATUS_COLOR } from './bids';

/** Bids side by side: one column per sub, rows for each scope item, then the terms. */
export function CompareCard({ pkg, bids, budget, onAward }: { pkg: BidPackage; bids: Bid[]; budget: number; onAward: (b: Bid) => void }) {
  const L = useLookups();
  const lowest = (vals: (number | undefined)[]) => {
    const nums = vals.filter((v): v is number => typeof v === 'number' && v > 0);
    return nums.length > 1 ? Math.min(...nums) : undefined;
  };
  const lowTotal = lowest(bids.map((b) => b.amount));
  const Terms = ({ label, pick }: { label: string; pick: (b: Bid) => string }) => (
    bids.some((b) => pick(b)) ? (
      <tr>
        <td className="text-muted-foreground">{label}</td>
        {bids.map((b) => <td key={b.id} className="bt-wrap align-top text-sm">{pick(b) || <span className="muted">—</span>}</td>)}
      </tr>
    ) : null
  );
  return (
    <section className="card mb-4">
      <div className="card-head">
        <h2>Compare bids</h2>
        <span className="ml-auto text-xs text-muted-foreground">Lowest in each row is highlighted</span>
      </div>
      <div className="table-wrap">
        <table className="grid-table bt-table">
          <thead>
            <tr>
              <th />
              {bids.map((b) => {
                const standing = L.account.get(b.vendorId)?.vendorStanding;
                return (
                  <th key={b.id} className="num">
                    {L.party.get(b.vendorId)?.name}
                    <div className="mt-0.5 flex flex-wrap items-center justify-end gap-1 font-normal normal-case">
                      <VendorStandingBadge standing={standing} className="py-0 text-[10px]" />
                      <Pill label={b.status} color={BID_STATUS_COLOR[b.status]} />
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {pkg.items.map((i) => {
              const low = lowest(bids.map((b) => b.itemPrices[i.id]));
              return (
                <tr key={i.id}>
                  <td className="bt-wrap">{i.description}{i.unit !== 'lump' && <span className="text-muted-foreground"> · {i.quantity} {i.unit}</span>}</td>
                  {bids.map((b) => {
                    const v = b.itemPrices[i.id];
                    return <td key={b.id} className={cn('num', low !== undefined && v === low && 'font-semibold text-[var(--success-strong)]')}>{v ? money(v) : <span className="muted">—</span>}</td>;
                  })}
                </tr>
              );
            })}
            <tr className="b-group">
              <td className="bold">Total</td>
              {bids.map((b) => <td key={b.id} className={cn('num bold', lowTotal !== undefined && b.amount === lowTotal && 'text-[var(--success-strong)]')}>{money(b.amount)}</td>)}
            </tr>
            {budget > 0 && (
              <tr>
                <td className="text-muted-foreground">vs budget {money(budget)}</td>
                {bids.map((b) => <td key={b.id} className={cn('num', b.amount > budget ? 'text-destructive' : 'text-muted-foreground')}>{b.amount > budget ? '+' : ''}{money(b.amount - budget)}</td>)}
              </tr>
            )}
            <Terms label="Includes" pick={(b) => b.inclusions} />
            <Terms label="Excludes" pick={(b) => b.exclusions} />
            <Terms label="Good until" pick={(b) => fmtDate(b.validUntil)} />
            <Terms label="Notes" pick={(b) => b.notes} />
            <Terms label="Files" pick={(b) => b.attachments.map((f) => f.name).join(', ')} />
            {pkg.status !== 'Cancelled' && bids.some((b) => b.status === 'Received' || b.status === 'Not selected') && (
              <tr>
                <td />
                {bids.map((b) => (
                  <td key={b.id} className="num">
                    {(b.status === 'Received' || b.status === 'Not selected') && <button type="button" className="btn btn-sm primary" onClick={() => onAward(b)}><Award size={14} /> Award</button>}
                    {b.status === 'Awarded' && <span className="inline-flex items-center gap-1 text-sm font-medium text-[var(--success-strong)]"><Check size={14} /> Awarded</span>}
                  </td>
                ))}
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
