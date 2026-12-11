// Small helpers used everywhere: by the screens, by the plugins' rules and by the agent server
// (src/agent/). Plain TypeScript with no browser or React dependencies, so it runs anywhere.
import { AVATAR_COLORS, type Account, type Db, type TeamMember } from './data';
import { signedInAccount } from './session';

/** The local date and time as "yyyy-mm-ddThh:mm:ss" (no time zone), the format all stored dates use. */
export const localIso = (d = new Date()) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

/** The yyyy-mm-dd date `n` days after another (or before, when negative). */
export function addDays(ymd: string, n: number) {
  const d = new Date(`${ymd}T12:00:00`);
  d.setDate(d.getDate() + n);
  return localIso(d).slice(0, 10);
}

/** Rounded to the cent. */
export const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Money, exactly: the product of `numbers` and of each of `percents` / 100, in whole cents, half a
 * cent rounded away from zero. The exact money rule (src/core/money-in/rules.ts) rounds here.
 *
 * Each number is read as the decimal it stands for: rounded to 15 significant digits, which is
 * exactly what was typed whenever that had 15 digits or fewer (every such decimal comes back
 * unchanged from a double), and drops the binary noise arithmetic leaves, so 0.1 + 0.2, stored as
 * 0.30000000000000004, reads as 0.3. The product of those decimals is then worked out in whole
 * numbers, so $0.10 at 15% is exactly $0.115 and always $0.12. Infinity and NaN stay as they are.
 */
export function cents(numbers: number[], percents: number[] = []): number {
  const all = [...numbers, ...percents];
  if (!all.every(Number.isFinite)) return all.reduce((p, n) => p * n, 100) / 100 ** percents.length;
  // Most inputs have few decimals, and their product fits in a double's 53 bits: work in plain numbers.
  let product = 1, scale = 2 * percents.length - 2; // the result in cents is product / 10^scale
  for (const n of all) {
    const d = smallDecimal(n);
    if (!d || Math.abs(product * d[0]) > Number.MAX_SAFE_INTEGER) return bigCents(numbers, percents);
    product *= d[0];
    scale += d[1];
  }
  if (scale < 0) return Math.abs(product * 10 ** -scale) > Number.MAX_SAFE_INTEGER ? bigCents(numbers, percents) : product * 10 ** -scale + 0;
  if (scale > 15) return bigCents(numbers, percents);
  const den = 10 ** scale, a = Math.abs(product), rest = a % den; // % is exact on whole numbers
  const c = (a - rest) / den + (2 * rest >= den ? 1 : 0);
  return product < 0 && c ? -c : c;
}

/** `n` as [digits, decimals] in plain numbers when it has at most 6 decimals and 15 digits (most money inputs). */
function smallDecimal(n: number): [number, number] | undefined {
  for (let k = 0; k <= 6; k++) {
    const digits = Math.round(n * 10 ** k);
    if (digits / 10 ** k === n) return Math.abs(digits) < 1e15 ? [digits, k] : undefined;
  }
}

/** `n` as [digits, decimals]: rounded to 15 significant digits (see cents). */
export function decimal(n: number): [bigint, number] {
  const [mantissa, exp = '0'] = Math.abs(n).toPrecision(15).split('e');
  const [whole, frac = ''] = mantissa.split('.');
  const digits = BigInt(whole + frac), decimals = frac.length - Number(exp);
  const d = decimals < 0 ? digits * 10n ** BigInt(-decimals) : digits;
  return [n < 0 ? -d : d, Math.max(decimals, 0)];
}

/** cents() for inputs too big or too fine for plain numbers. */
function bigCents(numbers: number[], percents: number[]): number {
  let product = 1n, scale = 2 * percents.length - 2;
  for (const n of [...numbers, ...percents]) {
    const [d, k] = decimal(n);
    product *= d;
    scale += k;
  }
  if (scale <= 0) return Number(product * 10n ** BigInt(-scale)) + 0;
  const den = 10n ** BigInt(scale), a = product < 0n ? -product : product, rest = a % den;
  const c = Number(a / den + (2n * rest >= den ? 1n : 0n));
  return product < 0n && c ? -c : c;
}

export const uid = (p: string) => p + Math.random().toString(36).slice(2, 9);

export const money = (n: number, cents = false) =>
  (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });

/** A percentage to one decimal place, or a dash when there isn't one (e.g. margin on $0). */
export const pct = (n: number) => (Number.isFinite(n) ? `${Math.round(n * 10) / 10}%` : '—');

/**
 * The person using the app: on shared data, the team member whose email is the signed-in
 * account's (CloudGate adds one on first sign-in); otherwise the first team member, as the
 * sample data and the demo expect.
 */
export function meOf(db: Pick<Db, 'team'>): TeamMember | undefined {
  const account = signedInAccount();
  if (!account) return db.team[0];
  const email = account.email.trim().toLowerCase();
  return db.team.find((t) => t.email?.trim().toLowerCase() === email);
}

/** True when a record has no `privateFor` owner, or belongs to `meId`. */
export function isVisibleToMe(record: { privateFor?: string } | null | undefined, meId?: string): boolean {
  const owner = typeof record?.privateFor === 'string' ? record.privateFor.trim() : '';
  return !owner || (Boolean(meId) && owner === meId);
}

export function sameDayLabel(iso: string, now = new Date()) {
  const d = new Date(iso);
  const days = Math.floor((new Date(now.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86400000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

export const timeLabel = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

export const initials = (name: string) => {
  const words = name.replace(/[^A-Za-z& ]/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 1).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
};

/** A steady avatar colour for a name. */
export const colorFor = (s: string) => {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
};

/** Today as "yyyy-mm-dd". */
export const todayYmd = () => localIso().slice(0, 10);

/** A date ("yyyy-mm-dd", or a stored date and time) as "Nov 28, 2026"; '' for none. */
export const fmtDate = (ymd: string) => (ymd ? new Date(`${ymd.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');

/** "1 bill", "3 bills". */
/** A person's or account's name by id, or '' when neither has it. */
export function partyName(db: Pick<Db, 'people' | 'accounts'>, id: string) {
  const p = db.people.find((x) => x.id === id);
  return p ? `${p.firstName} ${p.lastName}`.trim() : db.accounts.find((a) => a.id === id)?.name ?? '';
}

export const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/**
 * The next number for a job's document (budget, invoice, bill, bid package…), e.g. "12-3": the
 * job's number, then one more than the highest count so far among `docs`.
 */
export function nextDocNumber(docs: { jobId: string; number: string }[], jobId: string) {
  const prefix = `${jobId.replace(/\D/g, '') || '1'}-`;
  const seqs = docs.filter((x) => x.jobId === jobId && x.number.startsWith(prefix)).map((x) => Number(x.number.slice(prefix.length)));
  return prefix + (Math.max(0, ...seqs.filter(Number.isFinite)) + 1);
}

const VENDOR_TYPES = ['Vendor', 'Subcontractor', 'Supplier'];
/** A company we buy from: a vendor, subcontractor or supplier. */
export const isVendor = (a: Account) => a.types.some((t) => VENDOR_TYPES.includes(t));
