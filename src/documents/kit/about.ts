// What every key of a document's view means, in words, for the kit's guide. The type mirrors
// DocumentViewData, so a key added to the view without words here, or words for a key it lacks,
// fails the type check. It also says what kind of value each is, and checks that: words for a
// yes/no key are `yes`, a list's are `list` with `each` for its items, a choice between kinds is
// `oneOf`, and a key that can be null needs `empty`, saying when it is.
import type { CellView, DocumentViewData } from '../view';

type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never;
type Keys<T> = string extends keyof T ? Record<string, never> : { [K in keyof T & string]-?: About<T[K]> };
type Empty<V> = null extends V ? { empty: string } : unknown;

export type About<V> = Empty<V> &
  ([NonNullable<V>] extends [(infer I)[]] ? { list: string; each: About<I> }
    : [NonNullable<V>] extends [boolean] ? { yes: string }
    : [NonNullable<V>] extends [number] ? { number: string }
    : [NonNullable<V>] extends [string] ? { text: string }
    : true extends IsUnion<NonNullable<V>> ? { oneOf: string; keys: Keys<NonNullable<V>> }
    : { group: string; keys: Keys<NonNullable<V>> });

const CELLS: About<CellView[]> = {
  list: 'One cell per column of the row, in column order (after the label, for a subtotal, total or group row).',
  each: {
    oneOf: 'One cell. Which key is set follows its column: text, a note, money, a percent, a quantity, or blank.',
    keys: {
      text: {
        group: 'A cell of words.',
        empty: 'the column is not a text column',
        keys: {
          value: { text: "The words; '' when there are none." },
          dash: { yes: 'Yes when the cell has no value at all, which Standard shows as a muted dash.' },
          sub: { text: 'A muted second line under the words, e.g. the cost code under a line item.', empty: 'there is none' },
          multiline: { yes: 'Yes when the second line preserves paragraph and list breaks.' },
        },
      },
      note: { group: 'A cell of muted words, such as a note on a line.', empty: 'the column is not a note column', keys: { value: { text: "The words; '' when there are none." } } },
      money: { group: 'An amount.', empty: 'the column is not a money column', keys: { value: { text: 'The amount with cents, e.g. $1,250.00 or -$12.50.' } } },
      percent: { group: 'A percentage.', empty: 'the column is not a percent column', keys: { value: { text: 'The percentage to one decimal, e.g. 33.3%.' } } },
      quantity: { group: 'A quantity with its unit.', empty: 'the column is not a quantity column', keys: { value: { text: "The quantity and unit, e.g. 4 ea; '' when blank." } } },
      blank: { group: 'An empty cell that keeps the columns lined up. It has no keys: `{{#blank}}…{{/blank}}` shows once.', empty: 'the column is not a blank column', keys: {} },
    },
  },
};

export const VIEW_ABOUT: { [K in keyof DocumentViewData]-?: About<DocumentViewData[K]> } = {
  kind: { text: 'Which kind of document this is: proposal, change-order, invoice, bill or bid-package.' },
  name: { text: 'Its name, e.g. Invoice 12-3. Also the page title.' },
  type: { text: 'The word printed as its heading, e.g. Invoice, Proposal, Change Order.' },
  stamp: { text: 'A status printed across the corner, e.g. Declined, Paid, Void.', empty: 'it has no stamp' },
  stamp_paid: { yes: 'Yes when the stamp is Paid, which Standard prints in green.' },
  company: {
    group: 'Your company, as Settings → General has it.',
    keys: {
      name: { text: "The company's name." },
      license: { text: 'Its contractor licence number.', empty: 'none is set' },
    },
  },
  meta: {
    list: 'The rows beside the heading: number, dates, terms. Dates are written out, e.g. March 3, 2027.',
    each: { group: 'One row.', keys: { label: { text: 'e.g. Date, Due, Job.' }, text: { text: "What it says; '' when blank." } } },
  },
  parties: {
    list: 'Who it is from and to: the customer, the vendor, the job site.',
    each: {
      group: 'One party.',
      keys: {
        label: { text: 'e.g. Bill to, Vendor, Project.' },
        name: { text: 'Their name.' },
        address: { text: 'Their address.', empty: 'none is known' },
        note: { list: 'A muted line under the name, in parts: print each part and put `<!---->` between them.', empty: 'there is none', each: { text: 'One part.' } },
      },
    },
  },
  title: { text: 'What it is about, e.g. Kitchen remodel.', empty: 'it has no title' },
  notes: { text: 'Notes written on it, with their line breaks (Standard keeps them with `white-space: pre-wrap`).', empty: 'there are none' },
  notes_missing: { text: 'What to print where notes would be, when a kind always shows them.', empty: 'nothing takes their place' },
  body: {
    oneOf: 'What the document lists: a table of lines, a scope of work, or a sentence saying there is nothing.',
    empty: 'it has no body',
    keys: {
      table: {
        group: 'A table of lines, in sections.',
        empty: 'the body is not a table',
        keys: {
          invoice: { yes: 'Yes for an invoice, whose table Standard styles a little differently.' },
          columns: {
            list: 'The column headings, in order.',
            each: { group: 'One column.', keys: { label: { text: 'Its heading.' }, numeric: { yes: 'Yes when it holds figures, which Standard aligns right.' } } },
          },
          sections: {
            list: 'Groups of rows, each its own `<tbody>`.',
            each: {
              group: 'One section.',
              keys: {
                rows: {
                  list: 'Its rows, in order.',
                  each: {
                    oneOf: 'One row: a line, a heading, a subheading, a subtotal, a total, or a group shown as one row.',
                    keys: {
                      line: { group: 'A line item.', empty: 'the row is not a line', keys: { cells: CELLS } },
                      heading: {
                        group: 'A heading across the table, e.g. an area of the job.',
                        empty: 'the row is not a heading',
                        keys: { span: { number: 'How many columns it spans: all of them.' }, text: { text: 'The heading.' }, title: { text: 'A second part after a dot.', empty: 'there is none' } },
                      },
                      subheading: {
                        group: 'A smaller heading across the table.',
                        empty: 'the row is not a subheading',
                        keys: { span: { number: 'How many columns it spans: all of them.' }, text: { text: 'The subheading.' } },
                      },
                      subtotal: {
                        group: 'A subtotal of the rows above it.',
                        empty: 'the row is not a subtotal',
                        keys: {
                          span: { number: 'How many columns its label spans, when more than one.', empty: 'the label takes one column' },
                          of: { text: 'What it totals; Standard prints "<of> subtotal".' },
                          cells: CELLS,
                        },
                      },
                      total: {
                        group: 'A total row inside the table.',
                        empty: 'the row is not a total',
                        keys: {
                          span: { number: 'How many columns its label spans, when more than one.', empty: 'the label takes one column' },
                          label: { text: 'Its label.' },
                          cells: CELLS,
                        },
                      },
                      group: {
                        group: 'A whole group of lines shown as one row, when a proposal shows groups only.',
                        empty: 'the row is not a group',
                        keys: { name: { text: "The group's name." }, items: { text: 'Its lines, joined with " · ".' }, cells: CELLS },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      scope: {
        group: 'A scope of work: groups of items, without prices.',
        empty: 'the body is not a scope',
        keys: {
          groups: {
            list: 'The groups, in order.',
            each: {
              group: 'One group.',
              keys: {
                name: { text: "The group's name." },
                items: {
                  list: 'Its items.',
                  each: {
                    group: 'One item.',
                    keys: {
                      name: { text: 'What the item is.' },
                      has_quantity: { yes: 'Yes when the item shows a quantity, even a blank one.' },
                      quantity: { text: "The quantity and unit; '' when blank or not shown." },
                      description: { text: 'More about it, with line breaks.', empty: 'there is none' },
                      multiline: { yes: 'Yes when the description preserves paragraph and list breaks.' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      empty: { group: 'Nothing to list.', empty: 'the body is not empty', keys: { text: { text: 'What to say instead, e.g. Nothing billed yet.' } } },
    },
  },
  files: { list: 'Names of the files that come with it.', empty: 'none do', each: { text: 'A file name.' } },
  totals: {
    list: 'The totals under the body, top to bottom.',
    empty: 'there are none',
    each: {
      group: 'One total.',
      keys: {
        label: { text: 'e.g. Subtotal, Paid, Balance due.' },
        amount: { text: 'The amount with cents.' },
        grand: { yes: 'Yes for the total that matters most, which Standard prints large under a rule.' },
        payment: {
          group: 'A payment taken off the total: Standard prints it with a minus sign.',
          empty: 'the total is not a payment',
          keys: { date: { text: 'When it was paid.' }, method: { text: "How, e.g. Check; '' when not recorded." }, reference: { text: 'Its reference, e.g. a check number.', empty: 'there is none' } },
        },
      },
    },
  },
  closing: { list: 'The sentence under the totals, in parts: print each part and put `<!---->` between them. Empty when there is no sentence.', each: { text: 'One part.' } },
  approval: { group: 'Who approved it, and when.', empty: 'it is not approved', keys: { by: { text: 'Who approved it.' }, date: { text: 'When.' } } },
  signatures: {
    list: 'Signature lines.',
    empty: 'the kind has none',
    each: {
      group: 'One signature line.',
      keys: {
        caption: { text: 'Under the line, e.g. Customer signature.' },
        has_name: { yes: 'Yes when a name goes with the caption.' },
        name: { text: "Who signs; '' when not known." },
        date: { text: 'When it was signed, printed on the line.', empty: 'not signed yet' },
      },
    },
  },
  keep: { yes: 'Yes when the totals and closing should stay together on one printed page: every kind but proposals and change orders.' },
};
