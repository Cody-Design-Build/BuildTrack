// Company-level Money page: Overview (owed to you, you owe, jobs by profit) plus type tabs
// grouped under Money in (proposals & COs, invoices, payments) and Money out (bid packages, bills),
// and one New ▾ menu populated by whichever money plugins are on.
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ChevronDown, Download, Plus, Receipt, ReceiptText, Wallet } from 'lucide-react';
import { BankingLink } from './Banking';
import { PageHeader } from '../../components/Layout';
import { Stat } from '../../components/Stat';
import { SearchInput } from '../../components/Detail';
import { Pill, StatusDot } from '../../components/Status';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardHeader, CardTitle } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { STATUS_TONE, tint } from '../../colors';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { isJobActive, isJobOpen } from '../../jobs';
import { fmtDate, money, pct, plural, round2, todayYmd } from '../../model';
import { jobHref } from '../../urls';
import { linesByBudget } from '../../core/money-in/budgets';
import { STAGE_COLOR, invoiceLabel, invoiceMoney, invoiceStage } from '../../core/money-in/invoices';
import { BILL_STAGE_COLOR, billLabel, billMoney, billStage, payables } from '../../core/money-out/bills';
import { jobCosts } from '../../core/costing';
import { buildTransactionsLedger, transactionKindLabel, transactionsToCsv, type TransactionDirection, type TransactionKind } from '../../core/transactions';
import { costEntries, isOn, useSlot } from '../registry';
import { cn } from '@/lib/utils';

/** Jobs by projected profit table, shared by Money Overview and Reports. */
export function JobsProfitTable() {
  const { db } = useStore();
  const L = useLookups();
  const rows = useMemo(() => {
    return db.jobs
      .filter(isJobActive)
      .filter((job): job is typeof job & { total: number } => job.total !== undefined)
      .map((job) => {
        const c = jobCosts(costEntries(db, job.id), db.costCodes);
        const contract = c.price || job.total;
        const profit = contract - c.projected;
        const margin = contract ? (profit / contract) * 100 : NaN;
        return { job, contract, projected: c.projected, actual: c.actual, profit, margin };
      })
      .filter((r) => r.contract > 0 || r.projected > 0 || r.actual > 0)
      .sort((a, b) => b.contract - a.contract || a.job.name.localeCompare(b.job.name));
  }, [db]);

  if (db.jobs.some(j => isJobActive(j) && j.total === undefined)) return <p>Job financial details are restricted.</p>;
  const totalContract = rows.reduce((s, r) => s + r.contract, 0);
  const totalProjected = rows.reduce((s, r) => s + r.projected, 0);
  const totalProfit = totalContract - totalProjected;
  const totalMargin = totalContract ? (totalProfit / totalContract) * 100 : NaN;

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHeader className="border-b px-5 py-3.5 [.border-b]:pb-3.5">
        <CardTitle className="text-[15px]">Jobs by profit</CardTitle>
        <CardAction>
          <span className="text-xs text-muted-foreground">{plural(rows.length, 'active job')}</span>
        </CardAction>
      </CardHeader>
      {rows.length === 0 ? (
        <div className="px-5 py-8 text-center text-sm text-muted-foreground">No active jobs with contract or cost numbers yet.</div>
      ) : (
        <div className="table-wrap border-0 rounded-none shadow-none">
          <table className="grid-table bt-table">
            <thead>
              <tr>
                <th>Job</th>
                <th>Customer</th>
                <th>Status</th>
                <th className="num">Contract</th>
                <th className="num">Projected cost</th>
                <th className="num">Profit</th>
                <th className="num">Margin</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.job.id}>
                  <td>
                    <Link to={jobHref(r.job.id, 'costs')} className="font-medium text-primary hover:underline">{r.job.name}</Link>
                  </td>
                  <td className="text-muted-foreground">{L.customerName(r.job.id) || '—'}</td>
                  <td className="whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5 text-sm"><StatusDot status={r.job.status} className="size-1.5" /> {r.job.status}</span>
                  </td>
                  <td className="num">{r.contract ? money(r.contract) : <span className="muted">—</span>}</td>
                  <td className="num">{r.projected ? money(r.projected) : <span className="muted">—</span>}</td>
                  <td className={cn('num font-medium', r.profit < 0 ? 'text-destructive' : r.profit > 0 ? 'text-[var(--success-strong)]' : 'text-muted-foreground')}>{money(r.profit)}</td>
                  <td className={cn('num', r.profit < 0 ? 'text-destructive' : 'text-muted-foreground')}>{pct(r.margin)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="b-group">
                <td colSpan={3} className="bold">Total</td>
                <td className="num bold">{money(totalContract)}</td>
                <td className="num bold">{money(totalProjected)}</td>
                <td className={cn('num bold', totalProfit < 0 ? 'text-destructive' : 'text-[var(--success-strong)]')}>{money(totalProfit)}</td>
                <td className="num bold">{pct(totalMargin)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </Card>
  );
}

function MoneyOverview({ goTab }: { goTab: (tab: string) => void }) {
  const { db } = useStore();
  const L = useLookups();
  const today = todayYmd();
  const byBudget = useMemo(() => linesByBudget(db), [db]);

  const showInvoices = isOn('buildtrack.invoices');
  const showBills = isOn('buildtrack.bills');
  const showExpenses = isOn('buildtrack.expenses');

  const uncodedExpenses = useMemo(
    () => (showExpenses ? db.expenses.filter((e) => !e.jobId || !e.costCodeId) : []),
    [db.expenses, showExpenses],
  );
  const uncodedTotal = useMemo(
    () => round2(uncodedExpenses.reduce((s, e) => s + e.amount, 0)),
    [uncodedExpenses],
  );

  // Owed to you: unpaid sent invoices, oldest due date first
  const owedToYou = useMemo(() => {
    if (!showInvoices) return [];
    return db.invoices
      .filter((i) => i.status === 'Sent')
      .map((i) => ({ inv: i, m: invoiceMoney(db, i, byBudget), stage: invoiceStage(db, i, byBudget, today) }))
      .filter((x) => x.m.balance > 0)
      .sort((a, b) => (a.inv.due || '9').localeCompare(b.inv.due || '9') || a.inv.date.localeCompare(b.inv.date));
  }, [db, byBudget, showInvoices, today]);

  const owedTotal = owedToYou.reduce((s, x) => s + x.m.balance, 0);
  const owedOverdue = owedToYou.filter((x) => x.stage === 'Overdue').reduce((s, x) => s + x.m.balance, 0);

  // You owe: draft (to approve) and open (to pay) vendor bills, due date first
  const billsSummary = useMemo(() => (showBills ? payables(db, db.bills, today) : null), [db, showBills, today]);
  const youOwe = useMemo(() => {
    if (!showBills) return [];
    return db.bills
      .filter((b) => b.status === 'Draft' || b.status === 'Open')
      .map((b) => ({ bill: b, m: billMoney(db, b), stage: billStage(db, b, today) }))
      .sort((a, b) => (a.bill.due || '9').localeCompare(b.bill.due || '9') || a.bill.created.localeCompare(b.bill.created));
  }, [db, showBills, today]);

  // Active jobs contract & projected profit
  const activeTotals = useMemo(() => {
    let contract = 0;
    let projected = 0;
    for (const j of db.jobs) {
      if (!isJobActive(j)) continue;
      if (j.total === undefined) return null;
      const c = jobCosts(costEntries(db, j.id), db.costCodes);
      contract += c.price || j.total;
      projected += c.projected;
    }
    const profit = contract - projected;
    return { contract, projected, profit, margin: contract ? (profit / contract) * 100 : NaN };
  }, [db]);

  return (
    <div className="b-wrap flex flex-col gap-5">
      <div className="b-summary">
        {showInvoices && (
          <Stat
            label="Owed to you"
            value={money(owedTotal)}
            tone={owedOverdue > 0 ? 'bad' : undefined}
            sub={owedOverdue > 0 ? `${money(owedOverdue)} overdue · ${plural(owedToYou.length, 'invoice')}` : plural(owedToYou.length, 'unpaid invoice')}
            to="/money?tab=invoices"
          />
        )}
        {billsSummary && (
          <Stat
            label="You owe"
            value={money(billsSummary.owed)}
            tone={billsSummary.overdue > 0 ? 'bad' : undefined}
            sub={
              billsSummary.overdue > 0
                ? `${money(billsSummary.overdue)} overdue${billsSummary.drafts ? ` · ${money(billsSummary.drafts)} in drafts` : ''}`
                : billsSummary.drafts
                  ? `${money(billsSummary.drafts)} in drafts to review`
                  : 'Approved bills not yet paid'
            }
            to="/money?tab=bills"
          />
        )}
        {activeTotals && <><Stat label="Active contracts" value={money(activeTotals.contract)} sub="Approved proposals & COs on active jobs" />
        <Stat
          label="Projected profit"
          value={money(activeTotals.profit)}
          tone={activeTotals.profit < 0 ? 'bad' : undefined}
          sub={activeTotals.contract ? `${pct(activeTotals.margin)} margin across active jobs` : undefined}
        /></>}
        {uncodedExpenses.length > 0 && (
          <Stat
            label="Uncoded expenses"
            value={money(uncodedTotal)}
            tone="warn"
            sub={`${uncodedExpenses.length} ${uncodedExpenses.length === 1 ? 'expense needs' : 'expenses need'} a job or cost code`}
            to="/money?tab=expenses&filter=uncoded"
          />
        )}
      </div>

      {(showInvoices || showBills) && (
        <div className={cn('grid grid-cols-[minmax(0,1fr)] gap-4', showInvoices && showBills && 'xl:grid-cols-2')}>
          {showInvoices && (
            <Card className="gap-0 overflow-hidden py-0">
              <CardHeader className="border-b px-5 py-3.5 [.border-b]:pb-3.5">
                <CardTitle className="text-[15px]">Owed to you</CardTitle>
                <CardAction>
                  <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => goTab('invoices')}>
                    All invoices
                  </button>
                </CardAction>
              </CardHeader>
              {owedToYou.length === 0 ? (
                <div className="px-5 py-8 text-center text-sm text-muted-foreground">No unpaid invoices.</div>
              ) : (
                <div className="table-wrap border-0 rounded-none shadow-none">
                  <table className="grid-table bt-table">
                    <thead>
                      <tr>
                        <th>Invoice</th>
                        <th>Customer · job</th>
                        <th>Due</th>
                        <th className="num">Balance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {owedToYou.map(({ inv, m, stage }) => (
                        <tr key={inv.id}>
                          <td className="whitespace-nowrap">
                            <Link to={`/invoices/${inv.id}`} className="font-medium text-primary hover:underline">
                              <ReceiptText size={13} className="mr-1 inline" />{invoiceLabel(inv)}
                            </Link>
                            <div className="mt-0.5"><Pill label={stage} color={STAGE_COLOR[stage]} /></div>
                          </td>
                          <td className="bt-wrap">
                            <div>{L.party.get(inv.partyId)?.name || '—'}</div>
                            <div className="text-xs text-muted-foreground">
                              <Link to={jobHref(inv.jobId, 'invoices')} className="hover:underline">{L.job.get(inv.jobId)?.name}</Link>
                            </div>
                          </td>
                          <td className={cn('whitespace-nowrap', stage === 'Overdue' && 'font-medium text-destructive')}>{fmtDate(inv.due)}</td>
                          <td className="num bold">{money(m.balance, true)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          )}

          {showBills && (
            <Card className="gap-0 overflow-hidden py-0">
              <CardHeader className="border-b px-5 py-3.5 [.border-b]:pb-3.5">
                <CardTitle className="text-[15px]">You owe</CardTitle>
                <CardAction>
                  <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => goTab('bills')}>
                    All bills
                  </button>
                </CardAction>
              </CardHeader>
              {youOwe.length === 0 ? (
                <div className="px-5 py-8 text-center text-sm text-muted-foreground">No bills waiting to approve or pay.</div>
              ) : (
                <div className="table-wrap border-0 rounded-none shadow-none">
                  <table className="grid-table bt-table">
                    <thead>
                      <tr>
                        <th>Bill</th>
                        <th>Vendor · job</th>
                        <th>Due</th>
                        <th className="num">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {youOwe.map(({ bill, m, stage }) => (
                        <tr key={bill.id}>
                          <td className="whitespace-nowrap">
                            <Link to={`/bills/${bill.id}`} className="font-medium text-primary hover:underline">
                              <Receipt size={13} className="mr-1 inline" />{billLabel(bill)}
                            </Link>
                            <div className="mt-0.5"><Pill label={stage} color={BILL_STAGE_COLOR[stage]} /></div>
                          </td>
                          <td className="bt-wrap">
                            <div>{L.party.get(bill.vendorId)?.name || '—'}</div>
                            <div className="text-xs text-muted-foreground">
                              <Link to={jobHref(bill.jobId, 'bills')} className="hover:underline">{L.job.get(bill.jobId)?.name}</Link>
                            </div>
                          </td>
                          <td className={cn('whitespace-nowrap', stage === 'Overdue' && 'font-medium text-destructive')}>{fmtDate(bill.due)}</td>
                          <td className="num bold">{money(bill.status === 'Draft' ? m.amount : m.balance, true)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      <JobsProfitTable />
    </div>
  );
}

const TX_KIND_TONE: Record<TransactionKind, string> = {
  in: STATUS_TONE.done,
  bill_payment: STATUS_TONE.info,
  expense: STATUS_TONE.void,
};

const UNASSIGNED_JOB = '__unassigned__';

function downloadCsv(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function MoneyTransactions() {
  const { db } = useStore();
  const [params, setParams] = useSearchParams();
  const rawDir = params.get('dir');
  const dir: 'all' | TransactionDirection = rawDir === 'in' || rawDir === 'out' ? rawDir : 'all';
  const jobId = params.get('job') ?? '';
  const q = params.get('q') ?? '';

  const setParam = (key: string, value: string) => {
    setParams(
      (p) => {
        if (value) p.set(key, value);
        else p.delete(key);
        return p;
      },
      { replace: true },
    );
  };

  const ledger = useMemo(() => buildTransactionsLedger(db), [db]);

  const jobs = useMemo(
    () =>
      db.jobs
        .filter((j) => isJobOpen(j) || j.id === jobId)
        .sort((a, b) => Number(!isJobActive(a)) - Number(!isJobActive(b)) || a.name.localeCompare(b.name)),
    [db.jobs, jobId],
  );
  const hasUncoded = useMemo(() => ledger.rows.some((r) => !r.jobId), [ledger.rows]);

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    return ledger.rows.filter((r) => {
      if (dir !== 'all' && r.direction !== dir) return false;
      if (jobId === UNASSIGNED_JOB ? r.jobId !== '' : jobId && r.jobId !== jobId) return false;
      if (!query) return true;
      const hay = [
        r.date,
        transactionKindLabel(r.kind),
        r.label,
        r.detail,
        r.jobName || (r.uncoded ? 'needs coding unassigned' : ''),
        r.partyName,
        r.method,
        r.reference,
        String(r.amount),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(query);
    });
  }, [ledger.rows, dir, jobId, q]);

  const totals = useMemo(() => {
    let totalIn = 0;
    let totalOut = 0;
    for (const r of filtered) {
      if (r.direction === 'in') totalIn += r.amount;
      else totalOut += r.amount;
    }
    const rIn = round2(totalIn);
    const rOut = round2(totalOut);
    return { totalIn: rIn, totalOut: rOut, net: round2(rIn - rOut) };
  }, [filtered]);

  const inCount = ledger.rows.filter((r) => r.direction === 'in').length;
  const outCount = ledger.rows.filter((r) => r.direction === 'out').length;
  const dirPills: { id: 'all' | TransactionDirection; label: string; count: number }[] = [
    { id: 'all', label: 'All', count: ledger.rows.length },
    { id: 'in', label: 'Money in', count: inCount },
    { id: 'out', label: 'Money out', count: outCount },
  ];

  return (
    <div className="b-wrap flex flex-col gap-4">
      <div className="b-summary !mb-0 !grid-cols-1 sm:!grid-cols-3">
        <Stat label="Money in" value={money(totals.totalIn, true)} sub="Customer invoice payments" />
        <Stat label="Money out" value={money(totals.totalOut, true)} sub="Bill payments and direct expenses" />
        <Stat
          label="Net cash"
          value={money(totals.net, true)}
          tone={totals.net < 0 ? 'bad' : undefined}
          sub={plural(filtered.length, 'transaction')}
        />
      </div>

      <div className="toolbar b-toolbar !pb-0 flex-wrap gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Cash direction filter">
          {dirPills.map((p) => {
            const active = dir === p.id;
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={active}
                onClick={() => setParam('dir', p.id === 'all' ? '' : p.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                  active
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                <span>{p.label}</span>
                <span className={cn('tabular-nums text-[11px]', active ? 'text-primary-foreground/80' : 'opacity-80')}>
                  ({p.count})
                </span>
              </button>
            );
          })}
        </div>

        <select
          className="btn select-btn"
          value={jobId}
          onChange={(e) => setParam('job', e.target.value)}
          aria-label="Job"
        >
          <option value="">All jobs</option>
          {hasUncoded && <option value={UNASSIGNED_JOB}>Needs coding</option>}
          {jobs.map((j) => (
            <option key={j.id} value={j.id}>{j.name}</option>
          ))}
        </select>

        <SearchInput compact value={q} onChange={(v) => setParam('q', v)} placeholder="Search transactions" />
        <span className="grow" />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={filtered.length === 0}
          onClick={() => downloadCsv(`transactions-${todayYmd()}.csv`, transactionsToCsv(filtered))}
        >
          <Download className="size-3.5" /> Export CSV
        </Button>
      </div>

      <div className="table-wrap">
        <table className="grid-table bt-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Type</th>
              <th>Record</th>
              <th>Job</th>
              <th>Customer / Vendor</th>
              <th>Details</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((r) => {
              const Icon = r.kind === 'in' ? ReceiptText : r.kind === 'bill_payment' ? Receipt : Wallet;
              const badgeTone = r.kind === 'expense' && r.uncoded ? STATUS_TONE.pending : TX_KIND_TONE[r.kind];
              return (
                <tr key={r.id}>
                  <td className="whitespace-nowrap">{fmtDate(r.date)}</td>
                  <td className="whitespace-nowrap">
                    <Badge variant="outline" className="tint" style={tint(badgeTone)}>
                      {transactionKindLabel(r.kind)}
                    </Badge>
                  </td>
                  <td className="bt-wrap">
                    <Link to={r.href} className="font-medium text-primary hover:underline">
                      <Icon size={13} className="mr-1 inline" />
                      {r.label}
                    </Link>
                  </td>
                  <td className="bt-wrap">
                    {r.jobId && r.jobName ? (
                      <Link to={jobHref(r.jobId, r.kind === 'in' ? 'invoices' : 'costs')} className="hover:underline">
                        {r.jobName}
                      </Link>
                    ) : r.uncoded ? (
                      <Link to="/money?tab=expenses&filter=uncoded" className="text-xs font-medium text-amber-600 hover:underline dark:text-amber-400">
                        Needs coding
                      </Link>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="bt-wrap">{r.partyName || <span className="muted">—</span>}</td>
                  <td className="bt-wrap text-muted-foreground">{r.detail || <span className="muted">—</span>}</td>
                  <td
                    className={cn(
                      'num font-medium tabular-nums whitespace-nowrap',
                      r.direction === 'in' ? 'text-[var(--success-strong)]' : 'text-foreground',
                    )}
                  >
                    {r.direction === 'in' ? `+${money(r.amount, true)}` : `-${money(r.amount, true)}`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {filtered.length === 0 && <div className="wt-empty">No transactions match.</div>}
      </div>
    </div>
  );
}

export function Money() {
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState<string | null>(null);
  const allTabs = useSlot('moneyTabs');
  const allActions = useSlot('moneyActions');

  const inTabs = allTabs.filter((t) => t.flow === 'in');
  const outTabs = allTabs.filter((t) => t.flow === 'out');
  const inActions = allActions.filter((a) => a.flow === 'in');
  const outActions = allActions.filter((a) => a.flow === 'out');

  const rawTab = params.get('tab') ?? 'overview';
  const activeTab = allTabs.find((t) => t.id === rawTab);
  const tabId = rawTab === 'transactions' ? 'transactions' : activeTab ? activeTab.id : 'overview';
  const currentJobId = params.get('job') ?? undefined;

  const goTab = (next: string) => {
    setParams((p) => {
      const keepJob = p.get('job');
      const sp = new URLSearchParams();
      if (next !== 'overview') sp.set('tab', next);
      if (keepJob) sp.set('job', keepJob);
      return sp;
    }, { replace: true });
  };

  const ActiveDialog = creating ? allActions.find((a) => a.id === creating)?.component : undefined;

  return (
    <div className="page scroll job-page">
      <PageHeader
        title="Financials"
        actions={
          allActions.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button>
                  <Plus /> New <ChevronDown className="size-4 opacity-70" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-72">
                {inActions.length > 0 && (
                  <>
                    <DropdownMenuLabel className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Money in</DropdownMenuLabel>
                    {inActions.map((a) => (
                      <DropdownMenuItem key={a.id} className="items-start gap-2.5 py-2" onSelect={() => setCreating(a.id)}>
                        <a.icon className="mt-0.5 size-4 text-muted-foreground" />
                        <span className="flex flex-col">
                          <span className="font-medium">{a.label}</span>
                          {a.description && <span className="text-xs text-muted-foreground">{a.description}</span>}
                        </span>
                      </DropdownMenuItem>
                    ))}
                  </>
                )}
                {inActions.length > 0 && outActions.length > 0 && <DropdownMenuSeparator />}
                {outActions.length > 0 && (
                  <>
                    <DropdownMenuLabel className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Money out</DropdownMenuLabel>
                    {outActions.map((a) => (
                      <DropdownMenuItem key={a.id} className="items-start gap-2.5 py-2" onSelect={() => setCreating(a.id)}>
                        <a.icon className="mt-0.5 size-4 text-muted-foreground" />
                        <span className="flex flex-col">
                          <span className="font-medium">{a.label}</span>
                          {a.description && <span className="text-xs text-muted-foreground">{a.description}</span>}
                        </span>
                      </DropdownMenuItem>
                    ))}
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )
        }
      />

      <nav className="j-tabs items-center !gap-0.5 [&_.j-tab]:px-2.5" aria-label="Financials views">
        <button type="button" className={'j-tab' + (tabId === 'overview' ? ' active' : '')} onClick={() => goTab('overview')}>
          Overview
        </button>
        <button type="button" className={'j-tab' + (tabId === 'transactions' ? ' active' : '')} onClick={() => goTab('transactions')}>
          Transactions
        </button>
        {import.meta.env.VITE_CONNECTIONS === '1' && <BankingLink />}

        {inTabs.length > 0 && (
          <>
            <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden="true" />
            <span className="shrink-0 whitespace-nowrap px-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80">Money in</span>
            {inTabs.map((t) => (
              <button key={t.id} type="button" className={'j-tab' + (tabId === t.id ? ' active' : '')} onClick={() => goTab(t.id)}>
                {t.label}
              </button>
            ))}
          </>
        )}

        {outTabs.length > 0 && (
          <>
            <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden="true" />
            <span className="shrink-0 whitespace-nowrap px-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80">Money out</span>
            {outTabs.map((t) => (
              <button key={t.id} type="button" className={'j-tab' + (tabId === t.id ? ' active' : '')} onClick={() => goTab(t.id)}>
                {t.label}
              </button>
            ))}
          </>
        )}
      </nav>

      <div className="detail">
        {tabId === 'transactions' ? <MoneyTransactions /> : activeTab ? <activeTab.component /> : <MoneyOverview goTab={goTab} />}
      </div>

      {ActiveDialog && <ActiveDialog jobId={currentJobId} onClose={() => setCreating(null)} />}
    </div>
  );
}
