// How often one person may browse Dropbox, so that one member's loop can't use up the connected
// account's rate limit, which the whole company shares. A token bucket per person, kept in this
// function instance's memory: best-effort, since each instance counts on its own.
//
// 60 at once covers opening a folder of 1,400 images (its listing, then every thumbnail batch of 25
// at the same moment). One more every 2 seconds (30 a minute) is more than a person clicking
// through folders asks for, and holds a loop of thumbnails of ids never listed (27 Dropbox calls
// each with one chosen folder) to about 800 Dropbox calls a minute. Dropbox doesn't publish its
// own limit.
export const BURST = 60;
export const PER_SECOND = 0.5;
/** Past this many people, those whose buckets are full again are forgotten. */
const KEPT = 10_000;

export class Throttle {
  private buckets = new Map<string, { tokens: number; at: number }>();

  constructor(private burst = BURST, private perSecond = PER_SECOND) {}

  /** Counts one request for `who`: 0 when it may go ahead, else the whole seconds until one may. */
  take(who: string, now: number): number {
    const held = this.buckets.get(who);
    const tokens = held ? this.refilled(held, now) : this.burst;
    if (this.buckets.size > KEPT) for (const [k, b] of this.buckets) if (this.refilled(b, now) >= this.burst) this.buckets.delete(k);
    this.buckets.set(who, { tokens: tokens >= 1 ? tokens - 1 : tokens, at: now });
    return tokens >= 1 ? 0 : Math.ceil((1 - tokens) / this.perSecond);
  }

  private refilled(b: { tokens: number; at: number }, now: number) {
    return Math.min(this.burst, b.tokens + (Math.max(0, now - b.at) / 1000) * this.perSecond);
  }
}

export const slowDown = (seconds: number) =>
  `You've asked for Dropbox files more often than BuildTrack allows for one person. Try again in ${seconds} second${seconds === 1 ? '' : 's'}.`;
