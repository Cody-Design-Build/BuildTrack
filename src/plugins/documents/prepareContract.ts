import { uid } from '../../model';
import { cloneBudget, editBudget } from '../../core/money-in/budgets';
import { suggestSchedule, type Billing } from '../../core/money-in/contract';
import { documentRefs } from '../../core/documents/kinds';
import { addPart, customize, movePart, partsOf, type PackageContext } from './packages';
import type { DocumentsDb } from './types';

export function prepareContract(
  db: DocumentsDb,
  ctx: PackageContext,
  id: string,
  billing?: Billing,
  copyId = uid('bud'),
) {
  const src = db.budgets.find((b) => b.id === id);
  if (
    !src ||
    src.kind !== 'Proposal' ||
    !['Draft', 'Sent'].includes(src.status) ||
    src.signatureRequest ||
    src.signedCopy
  )
    throw Error('Choose a draft or unsigned sent proposal.');
  const draft = (key: string) =>
    db.packages
      .filter((p) => p.status === 'Draft' && p.about?.kind === 'proposal' && p.about.id === key)
      .sort((a, b) => b.updated.localeCompare(a.updated))[0];
  const original = draft(id);
  const cover = original && partsOf(db, original.id).some((p) => 'page' in p.part && p.part.page === 'cover-letter');
  const copy = src.status === 'Sent';
  const target = copy ? copyId : id;
  const made = copy ? cloneBudget(db, id, target) : db;
  const job = db.jobs.find((j) => j.id === src.jobId);
  const next = editBudget(made, target, (b) => {
    const mode = billing ?? b.contract?.billing ?? (b.paymentSchedule?.length ? 'milestone' : 'progress');
    if (billing && b.paymentSchedule?.length && b.contract?.billing !== billing)
      throw Error('Review the existing payment schedule in Contract details before replacing it.');
    return {
      budget: {
        title: src.title,
        contract: b.contract ?? { billing: mode, start: job?.start, end: job?.end },
        paymentSchedule: b.paymentSchedule?.length ? b.paymentSchedule : suggestSchedule(made, b, mode),
      },
    };
  });
  const ref = documentRefs(next, ctx.kinds, { kind: 'proposal' }).find((r) => r.id === target);
  if (!ref) throw Error('Proposal unavailable.');
  const existing = draft(target);
  const pkgId = existing?.id ?? uid('pkg');
  let result: DocumentsDb = { ...db, ...next };
  if (!existing) result = customize(result, ctx, ref, undefined, pkgId, new Date().toISOString());
  if (copy && cover) {
    const first = uid('pp');
    result = movePart(addPart(result, ctx, pkgId, { page: 'cover-letter' }, first), first, 0);
  }
  const has = (d: DocumentsDb) =>
    partsOf(d, pkgId).some((p) => 'page' in p.part && p.part.page === 'construction-agreement');
  if (!has(result)) result = addPart(result, ctx, pkgId, { page: 'construction-agreement' });
  if (!has(result)) throw Error('Could not attach the contract. Check the package and try again.');
  return { db: result, id: target, pkgId };
}
