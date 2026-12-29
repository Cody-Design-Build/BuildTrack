// Company-wide /procurement page.
import { useSearchParams } from 'react-router-dom';
import { Page } from '../../components/Layout';
import { ProcurementView, type ProcurementTab } from './ProcurementView';

const VALID_TABS = new Set<ProcurementTab>(['selections', 'orders', 'at-risk']);

export function ProcurementPage() {
  const [params] = useSearchParams();
  const projectParam = params.get('project') ?? '';
  const tabParam = params.get('tab') as ProcurementTab | null;
  const selectionParam = params.get('selection') ?? undefined;
  const orderParam = params.get('order') ?? undefined;

  const initialTab: ProcurementTab = tabParam && VALID_TABS.has(tabParam) ? tabParam : 'selections';

  return (
    <Page title="Procurement" crumb="Work / Procurement">
      <ProcurementView
        initialProjectId={projectParam}
        initialTab={initialTab}
        initialSelectionId={selectionParam}
        initialOrderId={orderParam}
      />
    </Page>
  );
}
