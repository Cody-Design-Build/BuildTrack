import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { NumCell, TextCell } from '../../components/Cells';
import { useStore } from '../../store';
import { money, uid } from '../../model';
import { isEditable, setPaymentSchedule } from '../../core/money-in/budgets';
import { scheduleOf } from '../../core/money-in/schedule';
import type { Budget, PaymentStep } from '../../core/money-in/types';

type Kind = 'percent' | 'amount' | 'balance';
const KIND_LABEL: Record<Kind, string> = { percent: '% of total', amount: 'Fixed amount', balance: 'The balance' };
const kindOf = (s: PaymentStep): Kind => ('percent' in s ? 'percent' : 'amount' in s ? 'amount' : 'balance');
const usd = (c: number) => money(c / 100, true);

/** A proposal's payment schedule: editable while it's a draft, each payment's amount worked out by the schedule rule. */
export function PaymentScheduleCard({ budget }: { budget: Budget }) {
  const { db, update } = useStore();
  const steps = budget.paymentSchedule ?? [];
  const editable = isEditable(budget);
  // after Remove, focus the next payment's Remove (or the last one's, or Add payment when none is left)
  const list = useRef<HTMLOListElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const [focusAt, setFocusAt] = useState<number>();
  useEffect(() => {
    if (focusAt === undefined) return;
    const removes = list.current?.querySelectorAll<HTMLButtonElement>('button[data-remove]') ?? [];
    (removes[Math.min(focusAt, removes.length - 1)] ?? addButton.current)?.focus();
    setFocusAt(undefined);
  }, [focusAt]);
  if (budget.kind !== 'Proposal' || (!editable && !steps.length)) return null;
  const split = scheduleOf(db, budget);
  const save = (next: PaymentStep[]) => update((d) => setPaymentSchedule(d, budget.id, next));
  const put = (i: number, s: PaymentStep) => save(steps.map((x, j) => (j === i ? s : x)));
  const remove = (i: number) => {
    save(steps.filter((_, j) => j !== i));
    setFocusAt(i);
  };
  // a new payment goes before the balance; the first one is the balance, so the schedule adds up from the start
  const add = () => {
    const at = steps.findIndex((s) => 'balance' in s);
    const step: PaymentStep = at < 0 ? { id: uid('ps'), label: 'Balance', when: '', balance: true } : { id: uid('ps'), label: `Payment ${at + 1}`, when: '', percent: 10 };
    save(at < 0 ? [...steps, step] : [...steps.slice(0, at), step, ...steps.slice(at)]);
  };
  // a fixed amount starts at what the payment comes to now
  const setKind = (i: number, kind: Kind) => {
    const { id, label, when } = steps[i];
    put(i, { id, label, when, ...(kind === 'percent' ? { percent: 10 } : kind === 'amount' ? { amount: split.amounts[i] / 100 } : { balance: true as const }) });
  };

  return (
    <section className="card mb-4" aria-labelledby="payment-schedule-title">
      <div className="card-head">
        <h2 id="payment-schedule-title">Payment schedule</h2>
        {editable && <button ref={addButton} type="button" className="btn btn-sm" onClick={add}><Plus size={14} /> Add payment</button>}
      </div>
      <div className="card-body">
        {!steps.length ? (
          <p className="text-sm text-muted-foreground">No payment schedule. Add the payments the customer makes, e.g. a deposit at signing, then a share at each stage. Percents are of the whole total, and on their own must add up to exactly 100%; with a fixed amount, end on the balance, which is whatever is left.</p>
        ) : (
          <ol ref={list} className="m-0 list-none p-0">
            {steps.map((s, i) => {
              const n = `Payment ${i + 1}`;
              return (
                <li key={s.id} className="flex flex-wrap items-center gap-2 border-b border-border py-2">
                  {editable ? (
                    <>
                      <div className="min-w-0 flex-[2_1_9rem]"><TextCell value={s.label} label={`${n} name`} placeholder="e.g. Deposit" className="w-full" onSave={(v) => put(i, { ...s, label: v })} /></div>
                      <div className="min-w-0 flex-[3_1_12rem]"><TextCell value={s.when} label={`${n} due`} placeholder="When, e.g. At signing" className="w-full" onSave={(v) => put(i, { ...s, when: v })} /></div>
                      <div className="ml-auto flex items-center gap-2">
                        <select className="b-input w-auto" aria-label={`${n} is`} value={kindOf(s)} onChange={(e) => setKind(i, e.target.value as Kind)}>
                          {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                        </select>
                        {'percent' in s && <span className="inline-flex items-center gap-1"><NumCell value={s.percent} label={`${n} percent`} width={56} onSave={(v) => put(i, { ...s, percent: v })} /><span className="text-muted-foreground">%</span></span>}
                        {'amount' in s && <NumCell value={s.amount} label={`${n} amount`} width={96} onSave={(v) => put(i, { ...s, amount: v })} />}
                        <b className="min-w-[6.5rem] text-right tabular-nums">{usd(split.amounts[i])}</b>
                        <button type="button" className="icon-btn" data-remove title={`Remove ${s.label || n}`} aria-label={`Remove ${n}`} onClick={() => remove(i)}><Trash2 size={14} /></button>
                      </div>
                    </>
                  ) : (
                    <>
                      <span className="flex-[2_1_9rem] font-medium">{s.label}</span>
                      <span className="flex-[3_1_12rem] text-muted-foreground">{s.when}</span>
                      <span className="ml-auto text-muted-foreground">{'percent' in s ? `${s.percent}%` : 'balance' in s ? 'Balance' : ''}</span>
                      <b className="min-w-[6.5rem] text-right tabular-nums">{usd(split.amounts[i])}</b>
                    </>
                  )}
                </li>
              );
            })}
          </ol>
        )}
        {steps.length > 0 && (
          <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm" role="status">
            <span>Total <b className="tabular-nums">{usd(split.total)}</b>{split.left !== 0 && <> · {split.left > 0 ? 'Left to assign' : 'Over by'} <b className="tabular-nums">{usd(Math.abs(split.left))}</b></>}</span>
            {!split.why
              ? <span className="text-[var(--success-strong)]">Adds up to the total</span>
              : editable
                ? <span className="text-destructive">{split.why} Until then it can't be sent.</span>
                : <span className="text-destructive">{split.problem} Its document leaves the payments out. To correct it, clone this proposal, fix the schedule on the copy and send the copy.</span>}
          </div>
        )}
      </div>
    </section>
  );
}
