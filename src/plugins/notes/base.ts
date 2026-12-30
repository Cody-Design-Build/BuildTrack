import { definePluginBase } from '../sdk';
import { fmtDate } from '../../model';
import type { Note } from '../../core/notes/types';

// The Log on jobs, people and companies. Notes' data and rules are core (src/core/notes/); this
// plugin is their screens, so switching it off hides every Log and keeps the notes.
export default definePluginBase({
  id: 'buildtrack.notes',
  name: 'Notes',
  core: true,
  description: 'A running log of calls, emails, meetings, site visits, decisions and notes on jobs, people and companies, beside what happened to their documents, and a small log on each document.',
  collections: ['notes', 'abouts'],
  // a note has no name: say which entry it is, e.g. "Logged a call dated Nov 27, 2026"
  describe: (e) => {
    if (e.collection !== 'notes') return undefined;
    const n = (e.after ?? e.before) as Note;
    const which = `${n.kind} dated ${fmtDate(n.date)}`;
    return e.op === 'insert' ? `Logged a ${which}` : e.op === 'delete' ? `Deleted the ${which}` : `Edited the ${which}`;
  },
});
