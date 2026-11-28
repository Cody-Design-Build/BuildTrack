import { useSlot } from '../plugins/registry';
import type { PageRecord } from './Layout';

/** What the plugins that are on add to a document's page (`recordSections`, e.g. Notes' log). Draw it outside the Document view. */
export function RecordSections(record: PageRecord) {
  return useSlot('recordSections').map(({ id, component: C }) => <C key={id} {...record} />);
}
