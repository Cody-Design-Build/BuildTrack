// People and accounts: built, checked and saved the same way by the contact forms
// (src/components/Forms.tsx) and agents' tools (src/plugins/contacts/tools.ts). Kernel code, like
// the forms, because several plugins open them. Pure: no React or browser, so the agent server runs it.
import type { Account, Db, Membership, Person } from './data';
import { colorFor, uid } from './model';

/** Colours new accounts take in turn. */
export const ACCOUNT_COLORS = ['#0284c7', '#d97706', '#16a34a', '#c026d3', '#e11d48', '#ea580c', '#7c3aed', '#0d9488'];

export type AccountFields = Pick<Account, 'name' | 'types'> & Partial<Pick<Account, 'phone' | 'email' | 'address' | 'notes' | 'trade'>>;

/** A new account (`account` left out) or `account` with these changes. A new one takes the next colour. */
export function buildAccount(db: Db, f: AccountFields, account?: Account): Account {
  return {
    id: account?.id ?? uid('a'),
    name: f.name.trim(),
    types: f.types,
    phone: f.phone ?? '',
    email: f.email ?? '',
    address: f.address ?? '',
    notes: f.notes ?? '',
    trade: f.trade?.trim() || undefined,
    color: account?.color ?? ACCOUNT_COLORS[db.accounts.length % ACCOUNT_COLORS.length],
  };
}

/** Why an account can't be saved with this name ('' when it can): it needs one, and no other account may have it. */
export function whyNotAccountName(db: Db, name: string, id?: string): string {
  if (!name.trim()) return 'An account needs a name.';
  const dup = db.accounts.find((a) => a.id !== id && a.name.trim().toLowerCase() === name.trim().toLowerCase());
  return dup ? `There's already an account called "${dup.name}" (id ${dup.id}).` : '';
}

/** Adds the account, or saves it over the one with its id. */
export const putAccount = (d: Db, a: Account): Db =>
  ({ ...d, accounts: d.accounts.some((x) => x.id === a.id) ? d.accounts.map((x) => (x.id === a.id ? a : x)) : [...d.accounts, a] });

/** "Maya Harper" -> first "Maya", last "Harper"; everything after the first word is the last name. */
export function splitName(name: string) {
  const [first = '', ...rest] = name.trim().split(/\s+/);
  return { firstName: first, lastName: rest.join(' ') };
}

export type PersonFields = Pick<Person, 'firstName'> & Partial<Omit<Person, 'id' | 'color' | 'firstName'>>;

/** A new person (`person` left out) or `person` with these changes, tidied. A new one gets a colour from their name. */
export function buildPerson(f: PersonFields, person?: Person): Person {
  const firstName = f.firstName.trim();
  const lastName = (f.lastName ?? '').trim();
  return {
    id: person?.id ?? uid('p'),
    firstName,
    lastName,
    email: (f.email ?? '').trim(),
    phone: (f.phone ?? '').trim(),
    address: (f.address ?? '').trim(),
    notes: f.notes ?? '',
    color: person?.color ?? colorFor(`${firstName} ${lastName}`.trim()),
  };
}

/** A new person from a typed name, e.g. "Maya Harper". */
export const newPerson = (name: string, extra: Partial<Person> = {}): Person => ({ ...buildPerson(splitName(name)), ...extra });

/**
 * Adds the person, or saves them over the one with their id. A new person can join an account
 * straight away (with their title there); they're its main contact if it has nobody yet.
 */
export function putPerson(d: Db, p: Person, join?: { accountId: string; title?: string }): Db {
  const isNew = !d.people.some((x) => x.id === p.id);
  const people = isNew ? [...d.people, p] : d.people.map((x) => (x.id === p.id ? p : x));
  if (!isNew || !join?.accountId) return { ...d, people };
  const m: Membership = { id: uid('m'), personId: p.id, accountId: join.accountId, title: (join.title ?? '').trim(), primary: !d.memberships.some((x) => x.accountId === join.accountId) };
  return { ...d, people, memberships: [...d.memberships, m] };
}
