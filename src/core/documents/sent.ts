// Marking documents as sent, kind by kind (documents/v1): a package marked as sent moves each
// document in it the way its own kind says (a proposal or change order Draft → Sent, an invoice
// Draft → Sent, which freezes what was billed before, a bid package records the vendors it went to
// and goes Out for bid). Each kind's rule is its own existing status rules, so there is no new
// status logic here: this only asks every document's kind, in order, and applies them all. A kind
// with no rule (a bill: there's nobody to send it to) never changes when sent. A document already
// sent, or further along, is left as it is: its kind's rule says '' and changes nothing.
import type { Db } from '../../data';
import { findDocument, type DocumentKind } from './kinds';

/**
 * How a kind of document is marked as sent to `to` (party ids). `whyNot` is '' when it can be, else
 * the reason in its own rule's words; `apply` returns the data unchanged when there's a reason.
 * `recipients` is who a document of this kind usually goes to, when that isn't its own party (a bid
 * package's invited vendors).
 */
export interface SentRule<D extends Db = Db> {
  whyNot(db: D, id: string, to: string[]): string;
  apply(db: D, id: string, to: string[], date: string): D;
  recipients?(db: D, id: string): string[];
}

/** A document, by kind and id. */
export type DocKey = { kind: string; id: string };

const ruleOf = (db: Db, kinds: DocumentKind[], doc: DocKey) => {
  const found = findDocument(db, kinds, doc.kind, doc.id);
  return found && { id: found.record.id, sent: found.kind.sent };
};

/** Why these documents can't all be marked as sent to `to`: the first refusal, in its kind's own words; '' when they can. */
export function whyNotSendDocuments(db: Db, kinds: DocumentKind[], docs: DocKey[], to: string[]): string {
  for (const doc of docs) {
    const found = ruleOf(db, kinds, doc);
    if (!found) return `There's no ${kinds.find((k) => k.id === doc.kind)?.label.toLowerCase() ?? doc.kind} "${doc.id}" any more.`;
    const why = found.sent?.whyNot(db, found.id, to);
    if (why) return why;
  }
  return '';
}

/** Marks each document as sent to `to` on `date` (yyyy-mm-dd), each by its kind's rule; unchanged when any refuses. */
export function sendDocuments(db: Db, kinds: DocumentKind[], docs: DocKey[], to: string[], date: string): Db {
  if (whyNotSendDocuments(db, kinds, docs, to)) return db;
  return docs.reduce((d, doc) => {
    const found = ruleOf(d, kinds, doc)!;
    return found.sent ? found.sent.apply(d, found.id, to, date) : d;
  }, db);
}

/** Whether a document of this kind changes when it's sent (it has a rule): Mark as sent is offered after its download. */
export const sendable = (kind: DocumentKind) => !!kind.sent;

/** Who a document usually goes to, by its kind's rule, when the kind says (a bid package's vendors). */
export function usualRecipients(db: Db, kinds: DocumentKind[], doc: DocKey): string[] | undefined {
  const found = ruleOf(db, kinds, doc);
  return found?.sent?.recipients?.(db, found.id);
}
