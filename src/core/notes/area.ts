// Notes' core records (see src/core/areas.ts): the log and the About summaries.
import type { CoreArea } from '../areas';
import { partyName } from '../../model';
import { sampleNotes } from './sample';
import type { About } from './types';

/** After invoices and bills: sample notes are on their sample documents. */
export const notesArea: CoreArea = {
  id: 'core.notes',
  sample: sampleNotes,
  // an About has no name: say whose it is, e.g. "Updated the About for 2243 Lincoln - Remodel"
  describe: (e, db) => {
    if (e.collection !== 'abouts') return undefined;
    const { about } = (e.after ?? e.before) as About;
    const whose = (about.collection === 'jobs' ? db.jobs.find((j) => j.id === about.id)?.name : partyName(db, about.id)) || about.id;
    return `${e.op === 'insert' ? 'Wrote' : e.op === 'delete' ? 'Deleted' : 'Updated'} the About for ${whose}`;
  },
};
