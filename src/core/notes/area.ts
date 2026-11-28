// Notes' core records (see src/core/areas.ts): the log and the About summaries.
import type { CoreArea } from '../areas';
import { sampleNotes } from './sample';

/** After invoices and bills: sample notes are on their sample documents. */
export const notesArea: CoreArea = { id: 'core.notes', sample: sampleNotes };
