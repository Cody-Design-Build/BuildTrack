import { useMemo, useState } from 'react';
import { Import } from 'lucide-react';
import { Modal } from '../../components/Layout';
import { Button } from '@/components/ui/button';
import { useStoreOf } from '../../store';
import { usePicked } from '@/lib/usePicked';
import { money } from '../../model';
import { cn } from '@/lib/utils';
import type { BidPackage, BidsDb } from './types';
import { importItems } from './bids';
import { scopeGroups } from '../registry';
import type { ScopeLine } from '../sdk';

/** Copy lines from the job's budgets (scope/v1) into the package. Lines for the package's cost code come first. */
export function ImportDialog({ pkg, onClose }: { pkg: BidPackage; onClose: () => void }) {
  const { db, update } = useStoreOf<BidsDb>();
  const groups = useMemo(() => scopeGroups(db, pkg.jobId), [db, pkg.jobId]);
  const already = new Set(pkg.items.map((i) => i.budgetLineId).filter(Boolean));
  const [onlyCode, setOnlyCode] = useState(!!pkg.costCodeId);
  const shown = (l: ScopeLine) => !onlyCode || l.costCodeId === pkg.costCodeId;
  const lines = groups.flatMap((g) => g.lines.filter(shown));
  const [picked, toggle] = usePicked();
  const code = db.costCodes.find((c) => c.id === pkg.costCodeId);
  return (
    <Modal title="Import items from a budget" onClose={onClose} wide>
      <p className="form-note">Picked lines are copied into the package as items to price, with their quantities and units. Changing the budget later won't change the package. Your costs and prices aren't shown to bidders.</p>
      {code && (
        <label className="mb-2 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={onlyCode} onChange={(e) => setOnlyCode(e.target.checked)} /> Only {code.number} {code.name} lines
        </label>
      )}
      <div className="flex max-h-96 flex-col overflow-y-auto">
        {groups.map((g) => {
          const bl = g.lines.filter(shown);
          if (!bl.length) return null;
          return (
            <div key={g.id} className="mb-2">
              <div className="px-2 py-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{g.label}</div>
              {bl.map((l) => (
                <label key={l.id} className={cn('flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/60', already.has(l.id) && 'opacity-60')}>
                  <input type="checkbox" checked={picked.has(l.id)} onChange={() => toggle(l.id)} />
                  <span className="min-w-0 flex-1 truncate">{l.name}<span className="text-muted-foreground"> · {l.group}</span></span>
                  <span className="text-xs text-muted-foreground">{l.quantity} {l.unit}</span>
                  <span className="w-24 text-right text-xs tabular-nums text-muted-foreground" title="Your budgeted cost (not shown to bidders)">{money(l.cost)}</span>
                  {already.has(l.id) && <span className="text-xs text-muted-foreground">already added</span>}
                </label>
              ))}
            </div>
          );
        })}
        {lines.length === 0 && <p className="text-sm text-muted-foreground">No budget lines{onlyCode && code ? ` for ${code.name}` : ''} on this job.</p>}
      </div>
      <div className="row-end">
        <span style={{ flex: 1 }} />
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="button" disabled={picked.size === 0} onClick={() => { update((d) => importItems(d, pkg.id, [...picked])); onClose(); }}><Import /> Import {picked.size || ''} line{picked.size === 1 ? '' : 's'}</Button>
      </div>
    </Modal>
  );
}
