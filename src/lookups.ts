// Lookups over the data: people, accounts and jobs by id, and the "party" view of a person or an
// account that job links, documents and tasks point at.
import { useMemo } from 'react';
import type { Account, Db, JobLink, Membership, Person } from './data';
import { colorFor } from './model';
import { useStore } from './store';

export const personName = (p?: Pick<Person, 'firstName' | 'lastName'>) => (p ? `${p.firstName} ${p.lastName}`.trim() : '');

/** A person or an account, seen the same way wherever either can appear (job links, documents, tasks). */
export interface Party {
  id: string;
  kind: 'person' | 'account';
  name: string;
  color: string;
  href: string;
  person?: Person;
  account?: Account;
}

export const partyHref = (kind: Party['kind'], id: string) => (kind === 'person' ? `/people?id=${id}` : `/accounts?id=${id}`);

export function buildLookups(db: Db) {
  const person = new Map(db.people.map((p) => [p.id, p] as const));
  const account = new Map(db.accounts.map((a) => [a.id, a] as const));
  const job = new Map(db.jobs.map((j) => [j.id, j] as const));
  const team = new Map(db.team.map((t) => [t.id, t] as const));
  const party = new Map<string, Party>();
  for (const p of db.people) {
    const name = personName(p);
    party.set(p.id, { id: p.id, kind: 'person', name, color: p.color ?? colorFor(name), href: partyHref('person', p.id), person: p });
  }
  for (const a of db.accounts) party.set(a.id, { id: a.id, kind: 'account', name: a.name, color: a.color, href: partyHref('account', a.id), account: a });

  const linksByJob = new Map<string, JobLink[]>();
  const linksByParty = new Map<string, JobLink[]>();
  for (const l of db.jobLinks) {
    linksByJob.set(l.jobId, [...(linksByJob.get(l.jobId) ?? []), l]);
    linksByParty.set(l.partyId, [...(linksByParty.get(l.partyId) ?? []), l]);
  }
  const membersOf = new Map<string, Membership[]>();
  const accountsOf = new Map<string, Membership[]>();
  for (const m of db.memberships) {
    membersOf.set(m.accountId, [...(membersOf.get(m.accountId) ?? []), m]);
    accountsOf.set(m.personId, [...(accountsOf.get(m.personId) ?? []), m]);
  }

  /** The job's customers: accounts first, then people, so a household or company reads as the customer. */
  const customers = (jobId: string) =>
    (linksByJob.get(jobId) ?? [])
      .filter((l) => l.role === 'Customer')
      .map((l) => party.get(l.partyId))
      .filter((p): p is Party => !!p)
      .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'account' ? -1 : 1));
  /** One name to show for a job's customer, e.g. "Harper Household" or "Maya Harper". */
  const customerName = (jobId: string) => customers(jobId)[0]?.name ?? '';

  return { person, account, job, team, party, linksByJob, linksByParty, membersOf, accountsOf, customers, customerName };
}

export type Lookups = ReturnType<typeof buildLookups>;

export function useLookups(): Lookups {
  const { db } = useStore();
  return useMemo(() => buildLookups(db), [db]);
}
