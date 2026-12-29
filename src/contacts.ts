// People and accounts: built, checked and saved the same way by the contact forms
// (src/components/Forms.tsx) and agents' tools (src/plugins/contacts/tools.ts). Kernel code, like
// the forms, because several plugins open them. Pure: no React or browser, so the agent server runs it.
import { PAYMENT_METHODS, TAX_ID_TYPES, VENDOR_STANDINGS, type Account, type Db, type Membership, type PaymentMethod, type Person, type TaxIdType, type TeamMember, type VendorStanding } from './data';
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

export const isPreferredVendor = (account: Pick<Account, 'vendorStanding'>): boolean =>
  account.vendorStanding === 'Preferred';

export const isDoNotUseVendor = (account: Pick<Account, 'vendorStanding'>): boolean =>
  account.vendorStanding === 'Do Not Use';

/** Sort rank for vendor lists and pickers: Preferred (0) → Standard (1) → Do Not Use (2). */
export const vendorStandingRank = (account: Pick<Account, 'vendorStanding'>): number =>
  account.vendorStanding === 'Preferred' ? 0 : account.vendorStanding === 'Do Not Use' ? 2 : 1;

export const compareVendorsByStanding = (
  a: Pick<Account, 'name' | 'vendorStanding'>,
  b: Pick<Account, 'name' | 'vendorStanding'>,
): number => vendorStandingRank(a) - vendorStandingRank(b) || a.name.localeCompare(b.name);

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

function cleanVendorStanding(
  next: VendorStanding | '' | undefined,
  fallback: VendorStanding | undefined,
): VendorStanding | undefined {
  if (next === undefined) return fallback;
  if (next === '') return undefined;
  return (VENDOR_STANDINGS as readonly string[]).includes(next) ? next : fallback;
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
    vendorStanding?: VendorStanding | '';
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

  const vendorStanding = cleanVendorStanding(f.vendorStanding, account?.vendorStanding);
  const licenseNumber = cleanOptionalText(f.licenseNumber, account?.licenseNumber);
  const preferredPaymentMethod = cleanPaymentMethod(f.preferredPaymentMethod, account?.preferredPaymentMethod);
  const taxIdType = cleanTaxIdType(f.taxIdType, account?.taxIdType);
  const taxId = cleanOptionalText(f.taxId, account?.taxId);
  const bankRoutingNumber = cleanOptionalText(f.bankRoutingNumber, account?.bankRoutingNumber);
  const bankAccountNumber = cleanOptionalText(f.bankAccountNumber, account?.bankAccountNumber);
  const w9OnFile = f.w9OnFile !== undefined ? f.w9OnFile : account?.w9OnFile;
  const insuranceExpiry = cleanOptionalText(f.insuranceExpiry, account?.insuranceExpiry);

  if (vendorStanding !== undefined) next.vendorStanding = vendorStanding;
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
    isEmployee: f.isEmployee ?? person?.isEmployee ?? false,
    employeeTitle: (f.employeeTitle ?? person?.employeeTitle)?.trim() || undefined,
    teamMemberId: (f.teamMemberId ?? person?.teamMemberId) || undefined,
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
  if (!p.isEmployee || !p.teamMemberId) {
    if (p.teamMemberId !== undefined) p = { ...p, teamMemberId: undefined };
  } else {
    const member = d.team.find(t => t.id === p.teamMemberId);
    if (!member?.email || member.email.trim().toLowerCase() !== p.email.trim().toLowerCase())
      throw Error('The employee and teammate need the same work email.');
    if (d.people.some(other => other.id !== p.id && other.teamMemberId === member.id))
      throw Error('That teammate already has an employee profile.');
    if (d.people.find(other => other.id === p.id)?.teamMemberId !== member.id) {
      p = { ...p, phone: p.phone || member.phone || '', employeeTitle: p.employeeTitle || member.title };
    }
    const name = [p.firstName,p.lastName].filter(Boolean).join(' ').trim();
    const updated = buildTeamMember({ name, phone: p.phone, title: p.employeeTitle ?? '' }, member);
    d = { ...d, team: d.team.map(t => t.id === member.id ? updated : t) };
  }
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
export function putTeamMember(d: Db, member: TeamMember): Db {
  const employee = d.people.find(p => p.teamMemberId === member.id);
  if (employee) {
    if (employee.email.trim().toLowerCase() !== member.email?.trim().toLowerCase())
      throw Error('Disconnect the employee before changing the sign-in email.');
    const name = [employee.firstName, employee.lastName].filter(Boolean).join(' ');
    const fields = member.name === name ? {} : splitName(member.name);
    d = { ...d, people: d.people.map(p => p.id === employee.id
      ? { ...p, ...fields, employeeTitle: member.title, phone: member.phone ?? '' } : p) };
  }
  return {
  ...d,
  team: d.team.some((t) => t.id === member.id)
    ? d.team.map((t) => (t.id === member.id ? member : t))
    : [...d.team, member],
  };
}

/** A team member for an account signing in for the first time, if the team doesn't have one. */
export function withTeamMember(db: Db, account: { email: string; name: string } | null): Db {
  if (!account) return db;
  const email = account.email.trim().toLowerCase();
  if (db.team.some((t) => t.email?.trim().toLowerCase() === email)) return db;
  const name = account.name.trim();
  const member: TeamMember = { id: uid('t'), name, initials: initials(name), color: colorFor(name), email };
  return { ...db, team: [...db.team, member] };
}

/** Consumer/ISP email domains that shouldn't be used to auto-match a company by domain. */
export const GENERIC_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'ymail.com',
  'aol.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'proton.me',
  'protonmail.com',
  'comcast.net',
  'sbcglobal.net',
  'att.net',
  'verizon.net',
  'cox.net',
  'charter.net',
  'fastmail.com',
]);

export interface ContactEmailMatch {
  kind: 'account' | 'person';
  id: string;
  label: string;
  subtitle: string;
  email?: string;
  reason: string;
}

const alnum = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const normSpaces = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ');

function bareLowerEmail(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  const angled = trimmed.match(/<([^<>\s]+@[^<>\s]+)>/);
  const candidate = (angled ? angled[1] : trimmed).trim().toLowerCase();
  return candidate.includes('@') ? candidate : '';
}

function cleanDisplayName(raw: string | undefined): string {
  let s = (raw ?? '').trim();
  while (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    s = s.slice(1, -1).trim();
  }
  return s.replace(/\s+/g, ' ');
}

/**
 * Finds existing accounts and people in BuildTrack that likely correspond to an incoming email
 * address and optional display name, helping avoid duplicate CRM records.
 */
export function findContactMatchesForEmail(
  db: Db,
  email: string,
  displayName?: string,
): ContactEmailMatch[] {
  const cleanEmail = bareLowerEmail(email);
  const at = cleanEmail.indexOf('@');
  const local = at > 0 ? cleanEmail.slice(0, at) : '';
  const domain = at > 0 ? cleanEmail.slice(at + 1) : '';
  const isNonGenericDomain = Boolean(domain) && !GENERIC_EMAIL_DOMAINS.has(domain);
  const domainStem = isNonGenericDomain ? alnum(domain.split('.')[0] ?? '') : '';
  const localAlnum = alnum(local);

  const cleanName = cleanDisplayName(displayName);
  const normName = normSpaces(cleanName);
  const nameAlnum = alnum(cleanName);
  const nameIsEmail = !cleanName || cleanName.includes('@') || normName === cleanEmail;

  const accountById = new Map(db.accounts.map((a) => [a.id, a] as const));
  const best = new Map<string, { score: number; match: ContactEmailMatch }>();
  const domainMatchedAccountIds = new Set<string>();

  const record = (score: number, match: ContactEmailMatch) => {
    const key = `${match.kind}:${match.id}`;
    const prev = best.get(key);
    if (!prev || score > prev.score) {
      best.set(key, { score, match });
    }
  };

  for (const account of db.accounts) {
    const accName = account.name.trim();
    if (!accName) continue;
    const accNorm = normSpaces(accName);
    const accAlnum = alnum(accName);
    const accEmail = bareLowerEmail(account.email);
    const accDomain = accEmail.includes('@') ? accEmail.slice(accEmail.indexOf('@') + 1) : '';
    const subtitle = [...account.types, account.trade].filter(Boolean).join(' · ');

    let matchedScore = 0;
    let reason = '';

    if (cleanEmail && accEmail && cleanEmail === accEmail) {
      matchedScore = 100;
      reason = 'Matches company email';
    }

    if (!nameIsEmail && (normName === accNorm || (nameAlnum.length >= 3 && nameAlnum === accAlnum))) {
      if (95 > matchedScore) {
        matchedScore = 95;
        reason = 'Matches company name';
      }
    }

    if (isNonGenericDomain && accDomain && accDomain === domain) {
      domainMatchedAccountIds.add(account.id);
      if (90 > matchedScore) {
        matchedScore = 90;
        reason = `Same domain (@${domain})`;
      }
    }

    if (
      isNonGenericDomain &&
      domainStem.length >= 4 &&
      accAlnum.length >= 4 &&
      (accAlnum === domainStem || accAlnum.includes(domainStem) || domainStem.includes(accAlnum))
    ) {
      domainMatchedAccountIds.add(account.id);
      const stemScore = accAlnum === domainStem ? 88 : 82;
      if (stemScore > matchedScore) {
        matchedScore = stemScore;
        reason = `Matches domain (@${domain})`;
      }
    }

    if (localAlnum.length >= 5 && accAlnum && localAlnum === accAlnum) {
      if (75 > matchedScore) {
        matchedScore = 75;
        reason = 'Matches email address';
      }
    }

    if (matchedScore > 0) {
      record(matchedScore, {
        kind: 'account',
        id: account.id,
        label: accName,
        subtitle,
        ...(account.email.trim() ? { email: account.email.trim() } : {}),
        reason,
      });
    }
  }

  for (const person of db.people) {
    const fullName = `${person.firstName} ${person.lastName}`.trim();
    if (!fullName) continue;
    const personNorm = normSpaces(fullName);
    const personEmail = bareLowerEmail(person.email);

    const memberships = db.memberships.filter((m) => m.personId === person.id);
    const primaryMem = memberships.find((m) => m.primary) ?? memberships[0];
    const primaryAccount = primaryMem ? accountById.get(primaryMem.accountId) : undefined;
    const subtitle = [primaryAccount?.name, primaryMem?.title].filter(Boolean).join(' · ');

    let matchedScore = 0;
    let reason = '';

    if (cleanEmail && personEmail && cleanEmail === personEmail) {
      matchedScore = 98;
      reason = 'Matches contact email';
    }

    if (!nameIsEmail && normName === personNorm) {
      if (85 > matchedScore) {
        matchedScore = 85;
        reason = 'Matches contact name';
      }
    }

    if (domainMatchedAccountIds.size > 0) {
      const domainMem = memberships.find((m) => domainMatchedAccountIds.has(m.accountId));
      if (domainMem) {
        const first = person.firstName.trim().toLowerCase();
        const last = person.lastName.trim().toLowerCase();
        const localLower = local.toLowerCase();
        const nameLower = nameIsEmail ? '' : cleanName.toLowerCase();
        const nameHit =
          (first.length >= 2 && (localLower.includes(first) || nameLower.includes(first))) ||
          (last.length >= 2 && (localLower.includes(last) || nameLower.includes(last)));
        if (nameHit && 70 > matchedScore) {
          const matchedAcc = accountById.get(domainMem.accountId);
          matchedScore = 70;
          reason = matchedAcc ? `At ${matchedAcc.name}` : 'At matched company';
        }
      }
    }

    if (matchedScore > 0) {
      record(matchedScore, {
        kind: 'person',
        id: person.id,
        label: fullName,
        subtitle,
        ...(person.email.trim() ? { email: person.email.trim() } : {}),
        reason,
      });
    }
  }

  return [...best.values()]
    .sort((a, b) => {
      if (a.match.kind !== b.match.kind) return a.match.kind === 'account' ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      return a.match.label.localeCompare(b.match.label);
    })
    .slice(0, 5)
    .map((entry) => entry.match);
}
