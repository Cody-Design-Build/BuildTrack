import { cancellationDeadline, contractProblem } from '../money-in/contract';
// Merge fields: the facts any written page can name ({{customer.name}}, {{job.about}}, {{today}}),
// every one a string formatted as documents format it. MERGE_FIELDS describes them, as a source's
// `fields` does (src/core/documents/data.ts), so a page is checked against it.
import type { Db } from '../../data';
import { meOf, todayYmd } from '../../model';
import { signedInAccount } from '../../session';
import { aboutId } from '../notes/notes';
import { amount, group, text, type DataAt, type DataOf, type FieldSchema } from './data';
import { longDate, partyOf } from './model';

const PARTY = {
  name: text('Their name, e.g. Harper Household or Maya Harper'),
  address: text('Their address'),
  email: text('Their email'),
  phone: text('Their phone'),
};

export const MERGE_FIELDS = {
  contract: group('Proposal contract details', {
    electronic: text('Electronic signature fields replace paper lines'), transaction: text('Buyer signing date'), deadline: text('Cancellation deadline'), period: text('Three, Five or Seven'),
    ordinal: text('third, fifth or seventh'), start: text('Start date'), end: text('Completion date'),
    commencement: text('Substantial commencement'), subcontractors: text('Use of subcontractors'),
    salesperson: text('Salesperson and registration'), progress: text('Weekly billing selected'),
    completion: text('Payment on completion selected'), milestone: text('Milestone billing selected'),
    problem: text('Internal readiness warning'),
  }),
  company: group('The company sending it', { name: text('Its name'), license: text("Its contractor's licence number") }),
  customer: group("The job's customer, as the job's page shows it: an account linked as Customer before a person. The same on every document of the job", PARTY),
  party: group("Who this document is addressed to: the one named for this copy, else the document's own customer or vendor, else the job's customer", PARTY),
  job: group('The job', {
    name: text('Its name'),
    address: text('The job site'),
    status: text('e.g. In Progress'),
    start: text('When it starts, e.g. March 3, 2027'),
    end: text('When it ends'),
    about: text("The job's About: a short summary of where things stand, in Markdown"),
  }),
  document: group('The document it goes with; every field is empty when there is none', {
    name: text('e.g. Proposal 12-3'),
    type: text('What it is, as printed on it, e.g. Change Order'),
    title: text('What it is about, e.g. Kitchen remodel'),
    number: text('e.g. 12-3'),
    status: text('Where it stands, e.g. Sent'),
    date: text('The date it shows, e.g. March 3, 2027'),
    amount: text('What it is for, e.g. $64,713.00; empty when it has no amount'),
  }),
  today: text("Today's date, e.g. March 3, 2027"),
  sender: group('Who is sending it: the person signed in', { name: text('Their name'), email: text('Their email') }),
} satisfies FieldSchema;

/** A person's or company's name and contact details ('' for each when there's nobody). */
export function partyFields(db: Db, id: string): DataOf<typeof PARTY> {
  const c = db.accounts.find((x) => x.id === id) ?? db.people.find((x) => x.id === id);
  return { name: partyOf(db, id)?.name ?? '', address: c?.address ?? '', email: c?.email ?? '', phone: c?.phone ?? '' };
}

/** The job's customer, as on the job's page: an account linked as Customer before a person, so a household or company reads as the customer, skipping links to anyone deleted. */
export function customerOf(db: Db, jobId: string): string {
  const ids = db.jobLinks.filter((l) => l.jobId === jobId && l.role === 'Customer').map((l) => l.partyId);
  return ids.find((id) => db.accounts.some((a) => a.id === id)) ?? ids.find((id) => db.people.some((p) => p.id === id)) ?? '';
}

/** Every merge field for a page drawn here. */
export function mergeFields(db: Db, at: DataAt): DataOf<typeof MERGE_FIELDS> {
  const job = db.jobs.find((j) => j.id === at.jobId);
  const customer = customerOf(db, at.jobId);
  const ref = at.document?.ref;
  const proposal = ref?.kind === 'proposal' ? db.budgets.find(b => b.id === ref.id) : undefined;
  const c = proposal?.contract;
  const days = c?.days;
  const deadline = cancellationDeadline(c?.receipt, days);
  const me = meOf(db) ?? signedInAccount();
  return {
    contract: {
      electronic: '', transaction: longDate(c?.transaction), deadline: longDate(deadline),
      period: days ? ({3:'Three',5:'Five',7:'Seven'})[days] : '',
      ordinal: days ? ({3:'third',5:'fifth',7:'seventh'})[days] : '',
      start: longDate(c?.start ?? job?.start), end: longDate(c?.end ?? job?.end),
      commencement: c?.commencement ?? '', subcontractors: c?.subcontractors === 'yes' ? '[X] Yes   [ ] No' : c?.subcontractors === 'no' ? '[ ] Yes   [X] No' : '',
      salesperson: c?.salesperson?.trim() || 'N/A', progress: c?.billing === 'progress' ? 'yes' : '',
      completion: c?.billing === 'completion' ? 'yes' : '', milestone: c?.billing === 'milestone' ? 'yes' : '',
      problem: proposal ? contractProblem(db,proposal) : 'Choose a proposal for the contract.',
    },
    company: { name: db.companyName, license: db.companyLicense ?? '' },
    customer: partyFields(db, customer),
    party: partyFields(db, at.partyId || ref?.partyId || customer),
    job: {
      name: job?.name ?? '',
      address: job?.address ?? '',
      status: job?.status ?? '',
      start: longDate(job?.start),
      end: longDate(job?.end),
      about: db.abouts.find((a) => a.id === aboutId({ collection: 'jobs', id: at.jobId }))?.body ?? '',
    },
    document: {
      name: ref?.name ?? '',
      type: at.document?.model.type ?? '',
      title: ref?.title ?? '',
      number: ref?.number ?? '',
      status: ref?.status ?? '',
      date: longDate(ref?.date),
      amount: ref?.amount === undefined ? '' : amount(ref.amount),
    },
    today: longDate(todayYmd()),
    sender: { name: me?.name ?? '', email: me?.email ?? '' },
  };
}
