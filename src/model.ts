// Small helpers used everywhere: by the screens, by the plugins' rules and by the agent server
// (src/agent/). Plain TypeScript with no browser or React dependencies, so it runs anywhere.
import { AVATAR_COLORS, type Db, type TeamMember } from './data';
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
