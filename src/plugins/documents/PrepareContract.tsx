import { useNavigate } from 'react-router-dom';
import { useStoreOf } from '../../store';
import { uid } from '../../model';
import { prepareContract } from './prepareContract';
import type { DocumentsDb } from './types';
import type { PackageContext } from './packages';

export function PrepareContract({ id, ctx }: { id: string; ctx: PackageContext }) {
  const { db, update } = useStoreOf<DocumentsDb>();
  const nav = useNavigate();
  const budget = db.budgets.find((b) => b.id === id);
  if (!budget || !['Draft', 'Sent'].includes(budget.status) || budget.signatureRequest || budget.signedCopy)
    return null;
  return (
    <label className="flex grow items-center gap-2 text-sm cursor-pointer py-1">
      <input
        type="checkbox"
        checked={false}
        onChange={() => {
          const copy = budget.status === 'Sent';
          if (
            copy &&
            !confirm(
              'Create a new numbered draft for the contract? The sent proposal and its review link stay unchanged.',
            )
          )
            return;
          const target = copy ? uid('bud') : id;
          try {
            const result = prepareContract(db, ctx, id, undefined, target);
            update((d) => (d === db ? result.db : prepareContract(d, ctx, id, undefined, target).db));
            if (copy) nav('/budgets/' + target);
          } catch (e) {
            window.alert(e instanceof Error ? e.message : 'Could not prepare the contract.');
          }
        }}
      />
      Prepare contract
    </label>
  );
}
