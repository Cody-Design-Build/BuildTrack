import { useDocumentOnPage } from '../../components/DocPage';
import { useStore } from '../../store';
import { editBudget } from '../../core/money-in/budgets';
import {
  cancellationDeadline,
  contractProblem,
  suggestSchedule,
  type Billing,
  type ContractDetails as Details,
} from '../../core/money-in/contract';
import type { Budget } from '../../core/money-in/types';
import { longDate } from '../../core/documents/model';
import { PaymentScheduleCard } from './PaymentSchedule';

export function ContractDetails({ budget }: { budget: Budget }) {
  const { db, update } = useStore();
  const managed =
    useDocumentOnPage()?.bundle?.pages?.written?.['construction-agreement']?.includes('{{! attach-cancellation }}');
  const job = db.jobs.find((j) => j.id === budget.jobId);
  const c: Details = budget.contract ?? {
    billing: budget.paymentSchedule?.length ? 'milestone' : 'progress',
    start: job?.start,
    end: job?.end,
  };
  const patch = (values: Partial<Details>) =>
    update((d) =>
      editBudget(d, budget.id, (b) => ({
        budget: { contract: { ...(b.contract ?? c), reviewed: false, ...values } },
      })),
    );
  const generate = (billing: Billing) => {
    if (
      budget.paymentSchedule?.length &&
      !confirm('Replace this payment schedule? Review the new amounts before sending.')
    )
      return;
    const steps = suggestSchedule(db, budget, billing);
    if (!steps.length)
      return window.alert(
        'Credits, rounding differences or missing prices require a manual schedule. Edit the payment amounts first.',
      );
    update((d) =>
      editBudget(d, budget.id, () => ({
        budget: { contract: { ...c, billing, reviewed: false }, paymentSchedule: steps },
      })),
    );
  };
  const problem = managed ? contractProblem(db, budget) : '';
  const deadline = cancellationDeadline(c.receipt, c.days);
  return (
    <details className="border-t pt-2">
      <summary className="cursor-pointer font-medium">
        Contract details{' '}
        <span className="text-xs text-muted-foreground">{managed && (problem ? '· Review needed' : '· Reviewed')}</span>
      </summary>
      <fieldset
        disabled={budget.status !== 'Draft'}
        className="grid min-w-0 gap-3 pt-3 text-xs [&_label]:grid [&_label]:gap-1 [&_input]:min-w-0 [&_select]:w-full"
      >
        <label>
          Billing
          <select
            aria-label="Billing"
            value={c.billing}
            onChange={(e) => {
              const mode = e.target.value;
              if (mode === 'progress' || mode === 'milestone' || mode === 'completion') generate(mode);
            }}
          >
            <option value="progress">Weekly progress</option>
            <option value="milestone">Milestones</option>
            <option value="completion">Upon completion</option>
          </select>
        </label>
        {managed && c.billing === 'progress' && (
          <p>
            Invoice completed work and delivered materials through Friday at 5 pm. Payment is due within five calendar
            days. Check each phase against the scope.
          </p>
        )}
        <button type="button" className="btn btn-sm" onClick={() => generate(c.billing)}>
          {c.billing === 'completion' ? 'Reset completion payment' : 'Suggest from scope'}
        </button>
        <PaymentScheduleCard budget={budget} />
        {managed && (
          <>
            <label>
              California cancellation notice
              <select
                value={c.days ?? ''}
                onChange={(e) => {
                  const days = Number(e.target.value);
                  patch({ days: days === 3 || days === 5 || days === 7 ? days : undefined });
                }}
              >
                <option value="">Choose applicable notice</option>
                <option value="3">Standard · 3 business days</option>
                <option value="5">Buyer 65+ · 5 business days</option>
                <option value="7">Qualifying disaster · 7 business days</option>
              </select>
            </label>
            {(
              [
                ['transaction', 'Buyer signing date'],
                ['receipt', 'Signed copy delivered'],
                ['start', 'Approximate start'],
                ['end', 'Approximate completion'],
              ] as const
            ).map(([key, label]) => (
              <label key={key}>
                {label}
                <input type="date" value={c[key] ?? ''} onChange={(e) => patch({ [key]: e.target.value })} />
              </label>
            ))}
            {deadline && (
              <p>
                Notice and two cancellation forms included. Verify midnight on {longDate(deadline)}. Reissue if signing
                or delivery changes.
              </p>
            )}
            <label>
              Substantial commencement
              <input
                placeholder="First work performed on site"
                value={c.commencement ?? ''}
                onChange={(e) => patch({ commencement: e.target.value })}
              />
            </label>
            <label>
              Subcontractors
              <select
                value={c.subcontractors ?? ''}
                onChange={(e) =>
                  patch({
                    subcontractors: e.target.value === 'yes' ? 'yes' : e.target.value === 'no' ? 'no' : undefined,
                  })
                }
              >
                <option value="">Choose</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </label>
            <label>
              Salesperson and registration, if applicable
              <input value={c.salesperson ?? ''} onChange={(e) => patch({ salesperson: e.target.value })} />
            </label>
            <label className="grid-cols-[auto_1fr]">
              <input type="checkbox" checked={!!c.reviewed} onChange={(e) => patch({ reviewed: e.target.checked })} />I
              checked the dates, notice, scope, amounts and due terms. No deposit or finance charge applies.
            </label>
            {problem && (
              <p role="status" className="text-muted-foreground">
                {problem}
              </p>
            )}
            {!problem && budget.status === 'Draft' && (
              <p>
                For electronic signatures, set status to Sent to lock the terms, then prepare in SignuDoc. Sending is
                separate.
              </p>
            )}
          </>
        )}
      </fieldset>
    </details>
  );
}
