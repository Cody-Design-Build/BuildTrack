import { BankCodingDialog, useBankCoding } from './BankCoding';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw, Search } from 'lucide-react';
import { z } from 'zod';
import { cloud, currentCompany } from '../../cloud';
import { Page } from '../../components/Layout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

const transaction = z.object({
  id: z.string(), bank: z.string(), account: z.string(), date: z.string().date(),
  merchant: z.string().nullable(), description: z.string(),
  amount: z.string().regex(/^-?\d+(\.\d+)?$/), currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
  pending: z.boolean(),
});
const access = z.enum(['owner', 'reader']);
const batch = z.object({ access, items: z.array(transaction), next: z.string().min(1).nullable() });
type Entry = z.infer<typeof transaction>;
type Result = 'loading' | 'denied' | 'failed' | { rows: Entry[]; owner: boolean };

async function checkAccess(company: string, signal: AbortSignal) {
  const session = (await cloud?.auth.getSession())?.data.session;
  if (!session) return null;
  const response = await fetch('/api/connections', {
    method: 'POST', cache: 'no-store', redirect: 'error', signal,
    headers: { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'banking_access', company }),
  });
  return response.ok ? z.object({ access }).parse(await response.json()).access : null;
}


async function load(company: string, signal: AbortSignal): Promise<Result> {
  const session = (await cloud?.auth.getSession())?.data.session;
  if (!session) return 'denied';
  const rows: Entry[] = [];
  const seen = new Set<string>();
  let owner = false;
  let cursor: string | undefined;
  do {
    const response = await fetch('/api/connections', {
      method: 'POST', cache: 'no-store', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'banking', company, cursor }),
    });
    if (response.status === 403) return 'denied';
    if (!response.ok) return 'failed';
    const data = batch.parse(await response.json());
    owner = data.access === 'owner';
    rows.push(...data.items);
    cursor = data.next ?? undefined;
    if (cursor && seen.has(cursor)) return 'failed';
    if (cursor) seen.add(cursor);
  } while (cursor);
  return { rows, owner };
}

export function Banking() {
  const company = currentCompany();
  return company ? <CompanyBanking key={company} company={company} /> : <Page title="Banking">Sign in to a company workspace.</Page>;
}

function CompanyBanking({ company }: { company: string }) {
  const [version, reload] = useState(0);
  const [result, setResult] = useState<Result>('loading');
  useEffect(() => {
    const controller = new AbortController();
    void load(company, controller.signal).catch(() => 'failed' as const).then(data => {
      if (!controller.signal.aborted && company === currentCompany()) setResult(data);
    });
    return () => controller.abort();
  }, [company, version]);

  // Recheck without downloading the register again or losing the user's filters.
  useEffect(() => {
    if (typeof result === 'string') return;
    const controller = new AbortController();
    const check = async () => {
      const role = await checkAccess(company, controller.signal).catch(() => null);
      if (!controller.signal.aborted && (!role || company !== currentCompany() || (result.owner && role !== 'owner'))) {
        setResult('denied');
      }
    };
    const timer = window.setInterval(check, 60000);
    window.addEventListener('focus', check);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, [company, result]);

  return <Page title="Banking" crumb={<Link to="/money">Financials</Link>} actions={
    <Button variant="outline" disabled={result === 'loading'} onClick={() => { setResult('loading'); reload(v => v + 1); }}>
      <RefreshCw /> Refresh
    </Button>
  }>
    {result === 'loading' ? <p role="status">Loading bank transactions…</p>
      : result === 'denied' ? <p role="alert">Banking access unavailable. Check your sign-in or contact a company owner.</p>
      : result === 'failed' ? <p role="alert">Couldn’t load the register. Ask a company owner to check the bank feeds.</p>
      : <Register rows={result.rows} owner={result.owner} />}
  </Page>;
}

const pageSize = 50;
const initial = { needs: false, bank: '', account: '', status: '', direction: '', from: '', to: '', search: '' };
const accountName = (row: Entry) => row.bank + ' · ' + row.account;
const options = (values: string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
const dateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

// Plaid reports debits as positive. Present amounts from the account holder's perspective.
function amount(row: Entry) {
  const value = -Number(row.amount) || 0;
  if (!row.currency) return (value > 0 ? '+' : '') + value + ' (currency unknown)';
  return value.toLocaleString('en-US', { style: 'currency', currency: row.currency, signDisplay: 'exceptZero' });
}

function Register({ rows, owner }: { rows: Entry[]; owner: boolean }) {
  const coding = useBankCoding(owner);
  const [editing, edit] = useState<Entry | null>(null);
  const ready = owner && coding.state === 'ready';
  const [filters, setFilters] = useState(initial);
  const [page, setPage] = useState(0);
  const summary = useRef<HTMLSpanElement>(null);
  function turnPage(next: number) {
    setPage(next);
    summary.current?.focus({ preventScroll: true });
    summary.current?.scrollIntoView({ block: 'start' });
  }
  const banks = useMemo(() => options(rows.map(row => row.bank)), [rows]);
  const accounts = options(rows.filter(r => !filters.bank || r.bank === filters.bank).map(accountName));
  const query = filters.search.trim().toLowerCase();
  const filtered = rows.filter(r =>
    (!filters.needs || (!r.pending && !coding.saved[r.id]?.category)) &&
    (!filters.bank || filters.bank === r.bank) &&
    (!filters.account || filters.account === accountName(r)) &&
    (!filters.status || filters.status === (r.pending ? 'Pending' : 'Posted')) &&
    (!filters.direction || (filters.direction === 'Money in' ? Number(r.amount) < 0 : Number(r.amount) > 0)) &&
    (!filters.from || r.date >= filters.from) && (!filters.to || r.date <= filters.to) &&
    (!query || [r.merchant, r.description, accountName(r), coding.summary(r.id), r.amount, r.date].join(' ').toLowerCase().includes(query)));
  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / pageSize) - 1));
  const start = currentPage * pageSize;
  const visible = filtered.slice(start, start + pageSize);
  function update(patch: Partial<typeof initial>) {
    setPage(0);
    setFilters({ ...filters, ...patch });
  }
  function select(field: 'bank' | 'account' | 'status' | 'direction', label: string, empty: string, choices: string[]) {
    return <select aria-label={label} className="h-9 w-full min-w-0 rounded-md border bg-background px-2 text-sm"
      value={filters[field]} onChange={e => update({ [field]: e.target.value, ...(field === 'bank' ? { account: '' } : {}) })}>
      <option value="">{empty}</option>
      {choices.map(choice => <option key={choice}>{choice}</option>)}
    </select>;
  }
  return <div data-agent-ui className="contents">
    <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
      <span className="text-muted-foreground">Imported bank activity includes transfers and card payments.</span>
      {owner && <Link className="font-medium underline underline-offset-4" to="/settings?section=connections">Bank feed status</Link>}
    </div>
    {owner && coding.state === 'failed' && <p role="alert">Coding unavailable. Refresh Banking to retry.</p>}
    {ready && editing && <BankCodingDialog coding={coding} id={editing.id} close={() => edit(null)}
      description={[editing.merchant || editing.description, editing.date, amount(editing), accountName(editing)].join(' · ')} />}
    {!rows.length ? <p>No transactions imported yet.</p> : <Card className="@container min-w-0 gap-0 overflow-hidden py-0">
      <div className="grid grid-cols-2 gap-2 border-b p-4 @min-[50rem]:grid-cols-4">
        <div className="relative col-span-2">
          <Search aria-hidden className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
          <Input type="search" aria-label="Search transactions" placeholder="Search merchant, description or amount"
            className="pl-9" value={filters.search} onChange={e => update({ search: e.target.value })} />
        </div>
        {select('bank', 'Bank', 'All banks', banks)}
        {select('account', 'Account', 'All accounts', accounts)}
        {select('status', 'Status', 'All statuses', ['Posted', 'Pending'])}
        {select('direction', 'Direction', 'Both directions', ['Money in', 'Money out'])}
        {(['from', 'to'] as const).map(field => <label key={field} className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          {field === 'from' ? 'From' : 'To'}
          <Input type="date" className="min-w-0 px-1 text-xs text-foreground" value={filters[field]}
            onChange={e => update({ [field]: e.target.value })} />
        </label>)}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1 px-4 py-2 text-sm">
        <span role="status" ref={summary} tabIndex={-1}>{filtered.length ? (start + 1) + '–' + (start + visible.length) + ' of ' : ''}{filtered.length} transactions</span>
        {ready && <label className="flex items-center gap-2"><input type="checkbox" checked={filters.needs}
          onChange={e => update({ needs: e.target.checked })} />Needs coding</label>}
        <Button size="sm" variant="ghost" disabled={!Object.values(filters).some(Boolean)} onClick={() => update(initial)}>Clear filters</Button>
      </div>
      {!visible.length ? <p className="p-6 text-center text-sm">{filters.to && filters.from > filters.to
        ? 'Choose an end date on or after the start date.' : 'No transactions match these filters.'}</p> :
      <Table aria-label="Bank transactions">
        <TableHeader className="bg-muted/50"><TableRow>
          <TableHead className="hidden w-32 pl-4 @min-[52rem]:table-cell">Date</TableHead>
          <TableHead className="pl-4 @min-[52rem]:pl-2">Description</TableHead>
          <TableHead className="hidden w-[34%] @min-[38rem]:table-cell">Account</TableHead>
          <TableHead className="hidden w-28 @min-[52rem]:table-cell">Status</TableHead>
          <TableHead className="w-[1%] min-w-32 pr-4 text-right @min-[52rem]:min-w-40">Amount</TableHead>
        </TableRow></TableHeader>
        <TableBody>{visible.map(row => {
          const date = dateFormat.format(new Date(row.date));
          const status = row.pending ? <Badge variant="secondary">Pending</Badge> : 'Posted';
          const account = row.account.toLowerCase().startsWith(row.bank.toLowerCase() + ' ')
            ? row.account : accountName(row);
          return <TableRow key={row.id}>
            <TableCell className="hidden w-32 pl-4 @min-[52rem]:table-cell">{date}</TableCell>
            <TableCell className="min-w-0 whitespace-normal py-2 pl-4 [overflow-wrap:anywhere] @min-[52rem]:pl-2">
              <div className="text-xs text-muted-foreground @min-[52rem]:hidden">{date}</div>
              {ready && !row.pending ? <button type="button" className="block max-w-full text-left font-medium hover:underline"
                onClick={() => edit(row)}>{row.merchant || row.description}
                <span className="block text-xs text-primary">{coding.summary(row.id) || 'Code transaction'}</span>
              </button> : <div className="font-medium">{row.merchant || row.description}</div>}
              {row.merchant && row.description !== row.merchant && <div className="text-xs text-muted-foreground">{row.description}</div>}
              <div className="text-xs text-muted-foreground @min-[38rem]:hidden">{account}</div>
            </TableCell>
            <TableCell className="hidden whitespace-normal [overflow-wrap:anywhere] @min-[38rem]:table-cell">{account}</TableCell>
            <TableCell className="hidden text-xs text-muted-foreground @min-[52rem]:table-cell">{status}</TableCell>
            <TableCell className="pr-4 text-right">
              <div className={'font-medium tabular-nums ' + (Number(row.amount) < 0 ? 'text-emerald-700 dark:text-emerald-400' : '')}>{amount(row)}</div>
              <div className="text-xs text-muted-foreground @min-[52rem]:hidden">{status}</div>
            </TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>}
      {filtered.length > pageSize && <div className="flex items-center justify-between gap-2 border-t p-3">
        <Button size="sm" variant="outline" disabled={!currentPage} onClick={() => turnPage(currentPage - 1)}>Previous</Button>
        <span className="text-xs text-muted-foreground">Page {currentPage + 1} of {Math.ceil(filtered.length / pageSize)}</span>
        <Button size="sm" variant="outline" disabled={start + pageSize >= filtered.length} onClick={() => turnPage(currentPage + 1)}>Next</Button>
      </div>}
    </Card>}
  </div>;
}
