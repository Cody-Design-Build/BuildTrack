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
export function meOf(db: Db): TeamMember | undefined {
  const account = signedInAccount();
  if (!account) return db.team[0];
  return db.team.find((t) => t.email?.toLowerCase() === account.email);
}

/** Cost and price of one budget line. */
export const lineCost = (i: { quantity: number; unitCost: number }) => i.quantity * i.unitCost;
export const linePrice = (i: { quantity: number; unitCost: number; markup: number }) => lineCost(i) * (1 + i.markup / 100);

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
