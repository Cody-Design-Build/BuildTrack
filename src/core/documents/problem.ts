// What the checks of a company's document templates say (./bundle-check.ts), and how a problem
// reads in a sentence. Its own module, so a document page can show one without loading the checks.

/** Something wrong with a file of a bundle. One that `stops` means the bundle can't be kept or drawn. */
export interface BundleProblem {
  path: string; // the file, as the kit names it ('' for the bundle as a whole)
  line?: number;
  what: string;
  stops: boolean;
}

/** A problem in a sentence: "documents/invoice.mustache, line 4: …". */
export const problemText = (p: BundleProblem) => `${p.path ? `${p.path}${p.line ? `, line ${p.line}` : ''}: ` : ''}${p.what}`;
