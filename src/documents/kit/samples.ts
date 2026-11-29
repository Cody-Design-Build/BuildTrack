// Sample documents: every document the sample data makes, and made-up ones that reach what no
// sample does. The parity guard (scripts/documents-parity.mjs) draws all of them both ways, and the
// kit a company downloads carries their views, so a designer sees the same awkward cases the guard
// checks.
import type { Db } from '../../data';
import type { DocumentKind, DocumentRecord } from '../../core/documents/kinds';
import type { DocumentModel } from '../../core/documents/model';

export interface SampleDocument {
  id: string;
  kind: string;
  /** What it shows that others don't, for a made-up one; null for one from the sample data. */
  about: string | null;
  model: DocumentModel;
}

/**
 * A record drawn more ways than one: a budget prints by its own display setting, so each is drawn
 * in that and in the three others.
 */
const VARIANTS: Record<string, { id: string; record(r: DocumentRecord): DocumentRecord }[]> = {
  budgets: [
    { id: 'own', record: (b) => b },
    { id: 'lines-noqty', record: (b) => ({ ...b, display: { detail: 'lines', quantities: false } }) as DocumentRecord },
    { id: 'groups', record: (b) => ({ ...b, display: { detail: 'groups', quantities: true } }) as DocumentRecord },
    { id: 'total', record: (b) => ({ ...b, display: { detail: 'total', quantities: true } }) as DocumentRecord },
  ],
};

/** Every document of the given kinds in the data, each list's records in their own order. */
export function sampleDocuments(db: Db, kinds: DocumentKind[]): SampleDocument[] {
  const docs: SampleDocument[] = [];
  for (const collection of new Set(kinds.map((k) => k.collection))) {
    const records = ((db as unknown as Record<string, unknown>)[collection] ?? []) as DocumentRecord[];
    for (const record of records) {
      const kind = kinds.find((k) => k.collection === collection && (!k.is || k.is(record)));
      if (!kind) continue;
      for (const v of VARIANTS[collection] ?? [{ id: '', record: (r: DocumentRecord) => r }]) {
        docs.push({ id: `${kind.id}-${record.id}${v.id ? `-${v.id}` : ''}`, kind: kind.id, about: null, model: kind.build(db, v.record(record)) });
      }
    }
  }
  return docs;
}

/** Made-up documents bend the model on purpose (states no builder makes), so they edit it untyped. */
type Model = Record<string, any>;
const LONG_WORDS = 'Remove and dispose of existing finishes, frame and sheathe the new openings, set and shim windows, flash the sills and heads, insulate, hang and finish drywall to level four'.split(' ');

/**
 * Each made-up document: the first sample of one of `from`'s kinds that `where` accepts, changed
 * by `make`. Not made up: states no builder makes (no meta rows or parties, an empty scope group or
 * group row, an empty stamp, no signatures, a subtotal with a blank figure, a payment with no method).
 */
const MADE_UP: { id: string; about: string; from: string[]; where?(m: Model): boolean; make(m: Model): void }[] = [
  {
    id: 'approved', about: 'Approved by the customer, with signed signature lines', from: ['proposal', 'change-order'], where: (m) => !!m.signatures,
    make(m) {
      m.approval = { by: 'Maya Harper', date: '2026-10-03' };
      m.signatures = [{ caption: 'Customer signature', name: 'Maya Harper', date: '2026-10-03' }, { caption: 'Date', name: '' }];
    },
  },
  {
    id: 'files', about: 'Attached files, one with markup in its name, and a payment with no reference', from: ['bill'],
    make(m) {
      m.files = ['plans.pdf', 'insurance <cert> & "W-9".pdf'];
      m.totals = m.totals.map((t: Model) => (t.payment ? { ...t, payment: { ...t.payment, reference: undefined } } : t));
    },
  },
  {
    id: 'empty', about: 'Nothing billed: an empty body, missing notes, no totals and no stamp', from: ['invoice'],
    make(m) {
      m.body = { kind: 'empty', text: 'Nothing billed yet.' };
      m.notes = { missing: 'No notes on this invoice.' };
      m.totals = [];
      m.stamp = undefined;
    },
  },
  {
    id: 'awkward', about: 'Awkward text: markup and braces in names, a long word, blank and negative cells', from: ['bill'], where: (m) => m.body?.kind === 'table',
    make(m) {
      m.company = { name: 'Kim & Lee "Builders" <b>Co</b>', license: '' };
      m.title = 'Title with {{ customer.name }} and {% raw %} and <script>alert(1)</script>';
      m.notes = 'Line one\n  indented line two\n\nLine four with a verylongwordthatdoesnotbreakanywhereatallinthisnotefield';
      m.parties[0].note = ['Part one, ', '', 'part three'];
      const table = m.body;
      const cols = table.columns as { type: string }[];
      table.sections[0].push({ kind: 'line', cells: [null, ...cols.slice(1).map((c) => (c.type === 'money' ? -12.5 : c.type === 'text' || c.type === 'note' ? '' : '3'))], sub: '' });
      table.sections[0].push({ kind: 'line', cells: ['', ...cols.slice(1).map((c) => (c.type === 'money' ? 0 : c.type === 'text' || c.type === 'note' ? null : ''))] });
      table.sections[0].push({ kind: 'heading', text: 'A heading', title: 'with a title' });
      table.sections[0].push({ kind: 'total', label: 'Grand <total>', cells: [1234567.891] });
    },
  },
  {
    id: 'scope', about: 'A scope with a blank quantity and a two-line description', from: ['proposal', 'change-order'], where: (m) => m.body?.kind === 'scope',
    make(m) {
      m.body.groups[0].items.push({ name: 'Blank quantity', quantity: '' }, { name: 'With description', description: 'Two\nlines' });
    },
  },
  {
    id: 'percent', about: 'Percentages with decimals', from: ['invoice'], where: (m) => m.body?.kind === 'table',
    make(m) {
      for (const r of m.body.sections.flat()) if (r.kind === 'line') r.cells = r.cells.map((v: unknown, i: number) => (m.body.columns[i].type === 'percent' ? 33.333 + i : v));
    },
  },
  {
    id: 'no-body', about: 'No body at all and a closing with no words', from: ['bill'],
    make(m) {
      delete m.body;
      m.closing = [];
    },
  },
  {
    // A table with a quantity column: a line whose quantity is null, then a subtotal and a total
    // whose figures fill every column but the first (a span of 1), and every column (no span).
    id: 'spans', about: 'Subtotals and totals spanning one column or none, and a blank quantity', from: ['proposal', 'change-order'],
    where: (m) => m.body?.kind === 'table' && m.body.columns.some((c: Model) => c.type === 'quantity'),
    make(m) {
      const columns = m.body.columns as { type: string }[];
      const q = columns.findIndex((c) => c.type === 'quantity');
      const line = m.body.sections.flat().find((r: { kind: string }) => r.kind === 'line');
      m.body.sections[0].push({ ...line, cells: line.cells.map((v: unknown, i: number) => (i === q ? null : v)) });
      const figure = (c: { type: string }) => ({ money: 1250.5, percent: 12.5, quantity: '4 ea', blank: null } as Record<string, unknown>)[c.type] ?? 'Text';
      m.body.sections.push([
        { kind: 'subtotal', of: 'One column short', cells: columns.slice(1).map(figure) },
        { kind: 'subtotal', of: 'Every column', cells: columns.map(figure) },
        { kind: 'total', label: 'One column short', cells: columns.slice(1).map(figure) },
        { kind: 'total', label: 'Every column', cells: columns.map(figure) },
      ]);
      m.closing = '';
    },
  },
  {
    // Long enough to print on several pages, with descriptions that wrap to between two and eight
    // lines (Chromium splits a row only at four lines or more), so page breaks fall inside rows.
    id: 'long', about: 'Several printed pages, with rows that wrap across page breaks', from: ['bill'], where: (m) => m.body?.kind === 'table',
    make(m) {
      m.body.sections = [Array.from({ length: 24 }, (_, i) => ({
        kind: 'line',
        cells: [`${i + 1}. ${Array.from({ length: 12 + ((i * 17) % 70) }, (_, w) => LONG_WORDS[(i + w) % LONG_WORDS.length]).join(' ')}`, `0${(i % 9) + 1}-100 Rough carpentry`, 250 + ((i * 137) % 4000)],
      }))];
    },
  },
  {
    id: 'deduct', about: 'Takes work out: negative lines, subtotals and totals', from: ['change-order'], where: (m) => m.body?.kind === 'table',
    make(m) {
      const negate = (cells: unknown[]) => cells.map((v) => (typeof v === 'number' ? -Math.abs(v) - 0.25 : v));
      for (const r of m.body.sections.flat()) if (r.cells) r.cells = negate(r.cells);
      const before = m.totals[0].amount;
      m.totals = [{ label: 'Previously approved', amount: before }, { label: 'This change order', amount: -1840.5 }, { label: 'New approved total', amount: before - 1840.5, grand: true }];
    },
  },
  {
    // Saved by an older version or left half filled in.
    id: 'sparse', about: 'Half filled in: no lines, title, notes, licence or due date', from: ['bill'], where: (m) => m.body?.kind === 'table',
    make(m) {
      m.body.sections = [[]];
      delete m.title;
      delete m.notes;
      delete m.company.license;
      m.meta = m.meta.map((r: Model) => (r.label === 'Due' ? { label: 'Due', date: '' } : r));
      m.parties[0].note = '';
      m.totals = [{ label: 'Bill total', amount: 0 }, { label: 'Balance owed', amount: 0, grand: true }];
      m.closing = '$0.00 due .';
    },
  },
];

/** The made-up documents, each from the first sample that suits it; `samples` must hold every kind they start from. */
export function madeUpDocuments(samples: SampleDocument[]): SampleDocument[] {
  return MADE_UP.map((d) => {
    const base = samples.find((s) => d.from.includes(s.kind) && (!d.where || d.where(s.model)));
    if (!base) throw new Error(`made-up-${d.id} needs a sample ${d.from.join(' or ')}`);
    const model: Model = structuredClone(base.model);
    d.make(model);
    return { id: `made-up-${d.id}`, kind: base.kind, about: d.about, model: model as DocumentModel };
  });
}

/** The sample data's documents of every kind, then the made-up ones; `kinds` must be every kind there is. */
export const allSamples = (db: Db, kinds: DocumentKind[]): SampleDocument[] => {
  const samples = sampleDocuments(db, kinds);
  return [...samples, ...madeUpDocuments(samples)];
};
