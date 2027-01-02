import { useEffect, useState } from 'react';
import { z } from 'zod';
import { cloud, currentCompany } from '../../cloud';
import { useStore } from '../../store';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const schema = z.object({ category: z.string(), job: z.string().nullable(), code: z.string().nullable(), revision: z.number() });
type Coding = z.infer<typeof schema>;
const categories = ['Materials', 'Subcontractors', 'Fuel', 'Office supplies', 'Equipment rental', 'Insurance', 'Transfer', 'Credit card payment', 'Income', 'Refund'];

export function useBankCoding(owner: boolean) {
  const company = currentCompany();
  const [saved, setSaved] = useState<Record<string, Coding>>({});
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const { db } = useStore();
  useEffect(() => {
    if (!owner || !company || !cloud) return;
    let active = true;
    const client = cloud;
    async function load() {
      try {
        const { data, error } = await client.rpc('bank_coding', { company });
        if (error) throw error;
        if (active) {
          setSaved(z.record(z.string(), schema).parse(data));
          setState('ready');
        }
      } catch {
        if (active) setState('failed');
      }
    }
    void load();
    return () => { active = false; };
  }, [company, owner]);
  const jobs = new Map(db.jobs.map(j => [j.id, j.name]));
  const codes = new Map(db.costCodes.map(c => [c.id, c.number + ' ' + c.name]));
  function summary(id: string) {
    const draft = saved[id];
    return draft ? [draft.category, draft.job && (jobs.get(draft.job) || 'Missing job'),
      draft.code && (codes.get(draft.code) || 'Missing code')].filter(Boolean).join(' · ') : '';
  }
  async function save(id: string, category: string, job: string, code: string) {
    if (!cloud || !company || company !== currentCompany()) throw Error();
    const draft = { category: category.trim(), job: job || null, code: code || null };
    const { data, error } = await cloud.rpc('save_bank_coding', {
      company, entry_key: id, label: draft.category, job: draft.job, code: draft.code, expected: saved[id]?.revision ?? 0,
    });
    if (error || typeof data !== 'number') throw Error();
    setSaved(old => ({ ...old, [id]: { ...draft, revision: data } }));
  }
  return { state, saved, summary, jobs, codes, save };
}

export function BankCodingDialog({ coding, id, description, close }: {
  coding: ReturnType<typeof useBankCoding>; id: string; description: string; close: () => void;
}) {
  const draft = coding.saved[id];
  const [category, setCategory] = useState(draft?.category ?? '');
  const [job, setJob] = useState(draft?.job ?? '');
  const [code, setCode] = useState(draft?.code ?? '');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  function field(label: string, items: Map<string, string>, value: string, change: (v: string) => void) {
    return <label className="grid min-w-0 gap-1 text-sm">{label}
      <select aria-label={label} className="h-9 min-w-0 rounded-md border bg-background px-2" value={value} onChange={e => change(e.target.value)}>
        <option value="">Unassigned</option>
        {value && !items.has(value) && <option disabled value={value}>Unavailable</option>}
        {[...items].sort((a,b) => a[1].localeCompare(b[1], 'en', {numeric:true})).map(([key,name]) =>
          <option key={key} value={key}>{name}</option>)}
      </select>
    </label>;
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent>
      <DialogHeader><DialogTitle>Code transaction</DialogTitle>
        <DialogDescription className="break-words">{description}</DialogDescription>
      </DialogHeader>
      <form className="grid min-w-0 gap-4" onSubmit={async e => {
        e.preventDefault();
        setBusy(true);
        try {
          await coding.save(id, category, job, code);
          close();
        } catch {
          setFailed(true);
          setBusy(false);
        }
      }}>
        <label className="grid gap-1 text-sm">Accounting category
          <Input list="bank-categories" placeholder="Choose or type a category" maxLength={80} value={category} onChange={e => setCategory(e.target.value)} />
        </label>
        <datalist id="bank-categories">{[...new Set([...categories, ...Object.values(coding.saved).map(d => d.category)])]
          .filter(Boolean).map(label => <option key={label} value={label} />)}</datalist>
        {field('Job', coding.jobs, job, setJob)}
        {field('Cost code', coding.codes, code, setCode)}
        <p className="text-sm text-muted-foreground">Saving does not create an expense or change job costs.</p>
        {failed && <p role="alert">Couldn’t save. Refresh Banking and check the latest coding.</p>}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
          <Button disabled={busy} type="submit">{busy ? 'Saving…' : 'Save coding'}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
