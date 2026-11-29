// Files this function instance recently showed a member as inside the chosen folders, by
// connection (Session.cacheKey, which names the company) and Dropbox id, for 2 minutes. Thumbnails
// sends those ids to Dropbox without looking each one up first, so opening a folder costs the
// chosen folders and one batch. It only decides which ids are worth asking Dropbox about: what
// comes back is still checked against the chosen folders read in that request.
export const KEEP_MS = 2 * 60_000;
export const MAX = 20_000;

export class Remembered {
  private until = new Map<string, number>();

  constructor(private max = MAX, private keepMs = KEEP_MS, private now: () => number = Date.now) {}

  add(connection: string, ids: Iterable<string>) {
    const until = this.now() + this.keepMs;
    for (const id of ids) {
      const key = `${connection}\u0000${id}`;
      this.until.delete(key); // to the newest end, so the oldest go first
      this.until.set(key, until);
    }
    for (const key of this.until.keys()) {
      if (this.until.size <= this.max) break;
      this.until.delete(key);
    }
  }

  has(connection: string, id: string): boolean {
    const key = `${connection}\u0000${id}`;
    const until = this.until.get(key);
    if (until === undefined) return false;
    if (until > this.now()) return true;
    this.until.delete(key);
    return false;
  }

  get size() {
    return this.until.size;
  }
}
