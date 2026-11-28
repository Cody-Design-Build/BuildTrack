// Sample notes: a log on 2243 Lincoln and 538 Market (calls, a site visit, a decision, notes on an
// invoice and a bill, one entry an agent wrote from an email) and an About on each job. A note is
// skipped when any record it's linked to isn't there, so a company's own data gets none. Each
// note's links are already rolled up (a note on an invoice also names its job and customer).
import type { Db } from '../../data';
import type { About, Note, RecordRef } from './types';

const job = (id: string): RecordRef => ({ collection: 'jobs', id });
const person = (id: string): RecordRef => ({ collection: 'people', id });
const account = (id: string): RecordRef => ({ collection: 'accounts', id });
const doc = (collection: 'invoices' | 'bills', id: string): RecordRef => ({ collection, id });

type SampleNote = Omit<Note, 'created' | 'updated'> & { created?: string };

const NOTES: SampleNote[] = [
  { id: 'n-j12-1', kind: 'call', date: '2026-11-16', author: 'u1', about: [job('j12'), person('p1'), account('c1')],
    body: 'Maya called: they want to keep the original oak floor in the hall. Asked for a price to refinish it instead of replacing it.' },
  { id: 'n-j12-2', kind: 'site visit', date: '2026-11-19', author: 'u4', about: [job('j12'), person('p30'), account('a1')],
    body: 'Walked the job with Iris Okafor. Kitchen opening framed and ready for inspection; she confirmed the header size against S-2.' },
  { id: 'n-j12-3', kind: 'decision', date: '2026-11-21', author: 'u1', about: [job('j12'), person('p1'), account('c1')],
    body: 'The Harpers chose the zellige tile for the primary shower (option B, about $1,400 over the allowance). Goes on change order 12-3.',
    decision: { status: 'decided', decidedBy: 'Maya Harper' } },
  { id: 'n-j12-4', kind: 'note', date: '2026-11-25', author: 'u3', about: [doc('bills', 'bill-j12-3'), job('j12'), account('v3')],
    body: "Bayline's square footage includes the garage, which isn't in their scope. Asked Owen to send a corrected bill before we approve it." },
  { id: 'n-j12-5', kind: 'email', date: '2026-11-25', author: 'u1', byAgent: true, about: [job('j12'), account('v1'), person('p20')],
    body: 'Stoneworks Tile says the zellige for the primary shower ships December 9, so tile can start December 14.',
    source: { kind: 'email', ref: 'sample-email-stoneworks-1125', label: 'Email from Ana Mendes, Nov 25' }, created: '2026-11-25T17:42:00' },
  { id: 'n-j8-1', kind: 'call', date: '2026-11-20', author: 'u2', about: [job('j8'), person('p8'), account('c6')],
    body: 'Sam asked to move the vanity light 6 inches left to center it on the new mirror. Small change, no charge; told the electrician.' },
  { id: 'n-j8-2', kind: 'meeting', date: '2026-11-24', author: 'u2', about: [doc('invoices', 'inv-j8-2'), job('j8'), account('c6')],
    body: 'Went over the tile invoice with Sam on site. He is paying by ACH this week and wants the final invoice after the punch walk.' },
];

const ABOUTS: Omit<About, 'version'>[] = [
  { id: 'jobs:j12', about: job('j12'), updated: '2026-11-25T18:00:00', updatedBy: "Dana Cole's agent", byAgent: true,
    from: ['n-j12-1', 'n-j12-2', 'n-j12-3', 'n-j12-4', 'n-j12-5'],
    body: [
      'Whole-house remodel for Maya and Jon Harper, with Lumen Architecture.',
      '- Framing is done; kitchen opening ready for inspection.',
      '- Primary shower: zellige tile chosen, ships Dec 9, tile starts Dec 14. Change order 12-3 is out for signature.',
      '- Open: refinish price for the hall oak floor; Bayline drywall bill held for a corrected square footage.',
    ].join('\n') },
  { id: 'jobs:j8', about: job('j8'), updated: '2026-11-24T16:30:00', updatedBy: 'Dana Cole',
    from: ['n-j8-1', 'n-j8-2'],
    body: [
      'Bathroom remodel for Sam Ortiz, 60% done.',
      '- Tile is in and invoiced; Sam is paying by ACH this week.',
      '- Vanity light moving 6 inches left, no charge.',
      '- Final invoice after the punch walk.',
    ].join('\n') },
];

export function sampleNotes(db: Db): Pick<Db, 'notes' | 'abouts'> {
  const has = (r: RecordRef) => ((db as unknown as Record<string, { id: string }[] | undefined>)[r.collection] ?? []).some((x) => x.id === r.id);
  const notes: Note[] = NOTES.filter((n) => n.about.every(has)).map(({ created, ...n }) => {
    const at = created ?? `${n.date}T12:00:00`;
    return { ...n, created: at, updated: at };
  });
  const kept = new Set(notes.map((n) => n.id));
  const abouts: About[] = ABOUTS.filter((a) => has(a.about)).map((a) => ({ ...a, version: 1, from: a.from.filter((id) => kept.has(id)) }));
  return { notes, abouts };
}
