// People and accounts: built, checked and saved the same way by the contact forms
// (src/components/Forms.tsx) and agents' tools (src/plugins/contacts/tools.ts). Kernel code, like
// the forms, because several plugins open them. Pure: no React or browser, so the agent server runs it.
import { PAYMENT_METHODS, TAX_ID_TYPES, type Account, type Db, type Membership, type PaymentMethod, type Person, type TaxIdType, type TeamMember } from './data';
import { colorFor, initials, uid } from './model';

/** Common construction specialties / trades offered in contact forms. */
export const COMMON_TRADES = [
  'Architecture',
  'Cabinetry',
  'Carpentry',
  'Concrete',
  'Countertops',
  'Demolition',
  'Doors & Windows',
  'Drywall',
  'Electrical',
  'Flooring',
  'Framing',
  'Glass & Glazing',
  'HVAC',
  'Interior Design',
  'Landscaping',
  'Masonry & Stone',
  'Millwork',
  'Painting',
  'Permit Expediting',
  'Plumbing',
  'Roofing',
  'Structural Engineering',
  'Tile',
  'Wallpaper',
] as const;

/** Colours new accounts take in turn. */
export const ACCOUNT_COLORS = ['#0284c7', '#d97706', '#16a34a', '#c026d3', '#e11d48', '#ea580c', '#7c3aed', '#0d9488'];

const VENDOR_TYPES = new Set(['vendor', 'subcontractor', 'supplier']);

export const isVendorAccount = (account: Pick<Account, 'types'>): boolean =>
  account.types.some((t) => VENDOR_TYPES.has(t.trim().toLowerCase()));

export function hasAccountComplianceData(account: Partial<Account>): boolean {
  return Boolean(
    account.licenseNumber ||
      account.preferredPaymentMethod ||
      account.taxIdType ||
      account.taxId ||
      account.bankRoutingNumber ||
      account.bankAccountNumber ||
      typeof account.w9OnFile === 'boolean' ||
      account.insuranceExpiry,
  );
}

/** Masks sensitive numbers like EIN/SSN or bank account/routing numbers, keeping the last 4 digits visible. */
export function maskSensitiveNumber(value: string | undefined, visibleTail = 4): string {
  const clean = (value ?? '').trim();
  if (!clean) return '';
  if (clean.length <= visibleTail) return '•'.repeat(clean.length);
  return `${'•'.repeat(Math.min(8, Math.max(4, clean.length - visibleTail)))}${clean.slice(-visibleTail)}`;
}

function cleanOptionalText(next: string | undefined, fallback: string | undefined): string | undefined {
  if (next === undefined) return fallback;
  const trimmed = next.trim();
  return trimmed || undefined;
}

function cleanPaymentMethod(
  next: PaymentMethod | '' | undefined,
  fallback: PaymentMethod | undefined,
): PaymentMethod | undefined {
  if (next === undefined) return fallback;
  if (next === '') return undefined;
  return (PAYMENT_METHODS as readonly string[]).includes(next) ? next : fallback;
}

function cleanTaxIdType(
  next: TaxIdType | '' | undefined,
  fallback: TaxIdType | undefined,
): TaxIdType | undefined {
  if (next === undefined) return fallback;
  if (next === '') return undefined;
  return (TAX_ID_TYPES as readonly string[]).includes(next) ? next : fallback;
}

export type AccountFields = Pick<Account, 'name' | 'types'> &
  Partial<
    Pick<
      Account,
      | 'phone'
      | 'email'
      | 'address'
      | 'notes'
      | 'trade'
      | 'licenseNumber'
      | 'taxId'
      | 'bankRoutingNumber'
      | 'bankAccountNumber'
      | 'w9OnFile'
      | 'insuranceExpiry'
    >
  > & {
    preferredPaymentMethod?: PaymentMethod | '';
    taxIdType?: TaxIdType | '';
  };

/** A new account (`account` left out) or `account` with these changes. A new one takes the next colour. */
export function buildAccount(db: Db, f: AccountFields, account?: Account): Account {
  const next: Account = {
    id: account?.id ?? uid('a'),
    name: f.name.trim(),
    types: f.types,
    phone: f.phone !== undefined ? f.phone : (account?.phone ?? ''),
    email: f.email !== undefined ? f.email : (account?.email ?? ''),
    address: f.address !== undefined ? f.address : (account?.address ?? ''),
    notes: f.notes !== undefined ? f.notes : (account?.notes ?? ''),
    trade: cleanOptionalText(f.trade, account?.trade),
    color: account?.color ?? ACCOUNT_COLORS[db.accounts.length % ACCOUNT_COLORS.length],
  };

  const licenseNumber = cleanOptionalText(f.licenseNumber, account?.licenseNumber);
  const preferredPaymentMethod = cleanPaymentMethod(f.preferredPaymentMethod, account?.preferredPaymentMethod);
  const taxIdType = cleanTaxIdType(f.taxIdType, account?.taxIdType);
  const taxId = cleanOptionalText(f.taxId, account?.taxId);
  const bankRoutingNumber = cleanOptionalText(f.bankRoutingNumber, account?.bankRoutingNumber);
  const bankAccountNumber = cleanOptionalText(f.bankAccountNumber, account?.bankAccountNumber);
  const w9OnFile = f.w9OnFile !== undefined ? f.w9OnFile : account?.w9OnFile;
  const insuranceExpiry = cleanOptionalText(f.insuranceExpiry, account?.insuranceExpiry);

  if (licenseNumber !== undefined) next.licenseNumber = licenseNumber;
  if (preferredPaymentMethod !== undefined) next.preferredPaymentMethod = preferredPaymentMethod;
  if (taxIdType !== undefined) next.taxIdType = taxIdType;
  if (taxId !== undefined) next.taxId = taxId;
  if (bankRoutingNumber !== undefined) next.bankRoutingNumber = bankRoutingNumber;
  if (bankAccountNumber !== undefined) next.bankAccountNumber = bankAccountNumber;
  if (w9OnFile !== undefined) next.w9OnFile = w9OnFile;
  if (insuranceExpiry !== undefined) next.insuranceExpiry = insuranceExpiry;

  return next;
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

export interface TeamMemberFields {
  name: string;
  email?: string;
  title?: string;
  phone?: string;
  initials?: string;
  color?: string;
}

/** A new team member (`existing` left out) or `existing` with these changes, tidied. */
export function buildTeamMember(f: TeamMemberFields, existing?: TeamMember): TeamMember {
  const name = f.name.trim();
  const email = cleanOptionalText(f.email, existing?.email);
  const title = cleanOptionalText(f.title, existing?.title);
  const phone = cleanOptionalText(f.phone, existing?.phone);
  const suppliedInitials = f.initials?.trim();
  const memberInitials = suppliedInitials
    ? suppliedInitials
    : existing && existing.name.trim() === name
      ? existing.initials
      : initials(name);
  const next: TeamMember = {
    id: existing?.id ?? uid('t'),
    name,
    initials: memberInitials,
    color: f.color?.trim() || existing?.color || colorFor(name),
  };
  if (email !== undefined) next.email = email;
  if (title !== undefined) next.title = title;
  if (phone !== undefined) next.phone = phone;
  return next;
}

/** Why a team member can't be saved ('' when it can): needs a name, valid email if given, and unique email. */
export function whyNotTeamMember(db: Db, f: Pick<TeamMemberFields, 'name' | 'email'>, id?: string): string {
  if (!f.name.trim()) return 'A team member needs a name.';
  const email = (f.email ?? '').trim().toLowerCase();
  if (email) {
    if (!email.includes('@')) return 'Enter a valid email address.';
    const dup = db.team.find((t) => t.id !== id && t.email?.trim().toLowerCase() === email);
    if (dup) return `There's already a team member called "${dup.name}" with this email.`;
  }
  return '';
}

/** Adds the team member, or saves them over the one with their id. */
export const putTeamMember = (d: Db, member: TeamMember): Db => ({
  ...d,
  team: d.team.some((t) => t.id === member.id)
    ? d.team.map((t) => (t.id === member.id ? member : t))
    : [...d.team, member],
});

/** A team member for an account signing in for the first time, if the team doesn't have one. */
export function withTeamMember(db: Db, account: { email: string; name: string } | null): Db {
  if (!account) return db;
  const email = account.email.trim().toLowerCase();
  if (db.team.some((t) => t.email?.trim().toLowerCase() === email)) return db;
  const name = account.name.trim();
  const member: TeamMember = { id: uid('t'), name, initials: initials(name), color: colorFor(name), email };
  return { ...db, team: [...db.team, member] };
}
