// How often one person may browse Dropbox, so that one member's loop can't use up the connected
// account's rate limit, which the whole company shares. A token bucket per person, kept in this
// function instance's memory: best-effort, since each instance counts on its own.
//
// 60 at once covers opening a folder of 1,400 images (its listing, then every thumbnail batch of 25
// at the same moment). One more every 2 seconds (30 a minute) is more than a person clicking
// through folders asks for, and holds a loop of thumbnails of ids never listed (27 Dropbox calls
// each with one chosen folder) to about 800 Dropbox calls a minute. Dropbox doesn't publish its
// own limit.
//
// A `changes` request is one of those 30, which pays for its chosen folders and the change feed
// (read at most once a minute per connection). It may also look up to 100 files by id, each with one
// more call for the file now at a gone one's path; those lookups come out of a second allowance
// per person (`grant`): LOOKUP_BURST at once, then LOOKUPS_PER_SECOND. A request with fewer left
// looks up what it may and leaves the rest for a later one (`more`), so it is never refused. 300
// at once is three cold requests' worth, and 300 a minute three times what one open browser asks
// for (one request a minute). It holds a loop of made-up ids to about 600 lookup calls a minute,
// plus each request's few for the chosen folders: under the 800 above. The folders `jobFolder`
// makes have an allowance of their own (./folders.ts), and so do the job folders `check` reads
// (./check.ts); nothing else draws on this one.
export const BURST = 60;
export const PER_SECOND = 0.5;
export const LOOKUP_BURST = 300;
export const LOOKUPS_PER_SECOND = 5;
/** Past this many people, those whose buckets are full again are forgotten. */
const KEPT = 10_000;

export class Throttle {
  private buckets = new Map<string, { tokens: number; at: number }>();

  constructor(private burst = BURST, private perSecond = PER_SECOND) {}

  /** Counts `n` (one request, or all of a request's work) for `who`, all or none: 0 when it may go ahead, else the whole seconds until it may. */
  take(who: string, now: number, n = 1): number {
    const held = this.buckets.get(who);
    const tokens = held ? this.refilled(held, now) : this.burst;
    return tokens >= n ? (this.grant(who, now, n), 0) : Math.ceil((n - tokens) / this.perSecond);
  }

  /** Takes up to `wanted` of what `who` has left: how much of the work may go ahead now (0 when none). */
  grant(who: string, now: number, wanted: number): number {
    const held = this.buckets.get(who);
    const tokens = held ? this.refilled(held, now) : this.burst;
    const granted = Math.max(0, Math.min(wanted, Math.floor(tokens)));
    if (this.buckets.size > KEPT) for (const [k, b] of this.buckets) if (this.refilled(b, now) >= this.burst) this.buckets.delete(k);
    this.buckets.set(who, { tokens: tokens - granted, at: now });
    return granted;
  }

  private refilled(b: { tokens: number; at: number }, now: number) {
    return Math.min(this.burst, b.tokens + (Math.max(0, now - b.at) / 1000) * this.perSecond);
  }
}

export const slowDown = (seconds: number) =>
  `You've asked for Dropbox files more often than BuildTrack allows for one person. Try again in ${seconds} second${seconds === 1 ? '' : 's'}.`;
