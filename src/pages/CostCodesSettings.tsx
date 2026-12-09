// Settings → Cost codes: read-only reference of the company's cost codes with instant search
// and live usage counts across budgets, bills, and direct costs.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot } from 'lucide-react';
import { useStore } from '../store';
import { SearchInput } from '../components/Detail';
import { SettingsCard } from './SettingsCard';
import { costCodeUsage, sortCostCodes, type CostCodeUsage } from '../core/money-in/cost-codes';
import { plural } from '../model';

function formatUsageBreakdown(u: CostCodeUsage): string {
  const parts: string[] = [];
  if (u.budgetLines) parts.push(`${u.budgetLines} budget`);
  if (u.billLines) parts.push(`${u.billLines} ${u.billLines === 1 ? 'bill' : 'bills'}`);
  if (u.expenses) parts.push(`${u.expenses} direct`);
  return parts.join(' · ');
}

export function CostCodesSettings() {
  const { db } = useStore();
  const [query, setQuery] = useState('');

  const sorted = useMemo(() => sortCostCodes(db.costCodes), [db.costCodes]);
  const usage = useMemo(() => costCodeUsage(db), [db]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter(
      (c) => c.number.toLowerCase().includes(q) || c.name.toLowerCase().includes(q),
    );
  }, [sorted, query]);

  const countLabel =
    query.trim()
      ? `${filtered.length} of ${plural(sorted.length, 'cost code')}`
      : plural(sorted.length, 'cost code');

  return (
    <>
      <div className="flex items-start gap-3 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
        <Bot className="mt-0.5 size-4 shrink-0 text-foreground" />
        <div className="space-y-1">
          <div className="font-medium text-foreground">Read-only reference — synced from JobTread</div>
          <p>
            Cost codes mirror your JobTread catalog and are kept read-only here to prevent drift.
            To add, rename, or sync codes, ask an AI agent connected to BuildTrack via{' '}
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">/mcp</code>{' '}
            (<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">sync_cost_codes</code>)
            or run the{' '}
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">buildtrack</code>{' '}
            CLI.{' '}
            <Link to="/settings?section=agents" className="font-medium text-primary underline underline-offset-4">
              Manage agent connections
            </Link>
            .
          </p>
        </div>
      </div>

      <SettingsCard
        title="Cost codes"
        action={<span className="text-xs font-medium text-muted-foreground tabular-nums">{countLabel}</span>}
        note="Every budget line, vendor bill charge, and direct cost rolls up under these codes in job costing."
      >
        <div className="space-y-3">
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="Filter by number or name"
            label="Filter cost codes by number or name"
          />

          {filtered.length === 0 ? (
            <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
              {sorted.length === 0
                ? 'No cost codes yet. Sync them from JobTread using an AI agent or the buildtrack CLI.'
                : `No cost codes match "${query.trim()}".`}
            </div>
          ) : (
            <div className="table-wrap">
              <table className="grid-table bt-table">
                <thead>
                  <tr>
                    <th className="w-24">Number</th>
                    <th>Name</th>
                    <th className="num">Usage</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((c) => {
                    const u = usage.get(c.id);
                    const usedCount = u ? u.budgetLines + u.billLines + u.expenses : 0;
                    const breakdown = u ? formatUsageBreakdown(u) : '';
                    return (
                      <tr key={c.id}>
                        <td className="whitespace-nowrap font-mono text-xs text-muted-foreground">{c.number}</td>
                        <td className="font-medium">{c.name}</td>
                        <td className="num whitespace-nowrap">
                          {usedCount > 0 ? (
                            <span title={breakdown}>
                              <span className="font-medium tabular-nums">{usedCount}</span>{' '}
                              <span className="text-xs text-muted-foreground">({breakdown})</span>
                            </span>
                          ) : (
                            <span className="muted">Unused</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </SettingsCard>
    </>
  );
}
