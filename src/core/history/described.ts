// Words a rule or screen gives its own change ("Tagged 3 files Permit"), which history uses in
// place of working them out (describeChange in describe.ts). Its own module, importing nothing, so
// a plugin's rules can name their changes without importing every plugin's base through seed.ts.

const given = new WeakMap<object, string>();

/** Gives the change that makes `db` its own words: the save that sends `db` uses them. Returns `db`. */
export function describedAs<T extends object>(db: T, description: string): T {
  given.set(db, description);
  return db;
}

/** The words given to this version of the data, if any. */
export const givenDescription = (db: object) => given.get(db);
