// The Documents plugin's records: draft packages and their parts, and the data as it sees them.
import type { Db } from '../../data';
import type { PartSpec } from '../../core/documents/package';

/**
 * A package being put together: one PDF of parts from one job (src/core/documents/package.ts),
 * usually around one of the job's documents (`about`). `to` are the people or companies it goes
 * to (party ids), the document's party by default. `layout` names the layout it was started from,
 * whose numbering it keeps. Its parts are records of their own (PackagePart), so two people can add
 * parts to one draft at once without losing either's.
 */
export interface DocPackage {
  id: string;
  jobId: string;
  name: string;
  about?: { kind: string; id: string };
  to: string[];
  layout?: string;
  status: 'Draft' | 'Sent';
  created: string; // ISO time
  createdBy: string; // team member id
  updated: string; // ISO time: the package itself last changed (who it goes to, its layout); a part is a change of its own
}

/** One part of a package. Its place among the package's parts is the record's place in the list, so moving it changes nothing in it. */
export interface PackagePart {
  id: string;
  packageId: string;
  part: PartSpec;
}

/** Core's lists plus the plugin's own, which only it can name. */
export type DocumentsDb = Db & { packages: DocPackage[]; packageParts: PackagePart[] };
