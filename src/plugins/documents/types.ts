// The Documents plugin's records: draft packages and their parts, and the data as it sees them.
import type { Db, StoredFile } from '../../data';
import type { PartSpec } from '../../core/documents/package';
import type { DocumentViewData } from '../../documents/view';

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
  /** Once marked as sent: when, by whom (team member id), drawn with which templates, a copy per recipient (its PDF when a server made one) and the snapshot it's drawn from since. */
  sent?: PackageSent;
  /** Optional countersigned / executed copy attached after the packet was marked as sent. */
  signedCopy?: StoredFile;
}

/**
 * What marking a package as sent keeps. `bundle` is the document templates' version id it was drawn
 * with ('standard' for Standard). `copies` are one per recipient, in order, each with the PDF the PDF
 * function made for them; none where there's no server (local, previews, the demo). `snapshot` is a
 * JSON file (PackageSnapshot) of what every part showed, so the package page draws what was sent,
 * not today's data.
 */
export interface PackageSent {
  at: string; // ISO time
  by: string; // team member id
  bundle: string;
  copies: { to: string; pdf?: StoredFile }[];
  snapshot: StoredFile;
}

/** A part as it was sent: a document's view, a page's words, a data page's source, or a file; `name` and `type` as the page listed it. */
export type SnapshotPart = { name: string; type: string } & (
  | { view: DocumentViewData }
  | { text: string; title: string } // a written page (its Markdown as it was) or a one-off page
  | { data: { id: string; label: string } }
  | { file: StoredFile }
  | { missing: string[] } // it couldn't be drawn when sent: why
);

/** The frozen copy of a sent package: its parts once, and per recipient the merge fields and sources' data its pages were drawn with. Plain JSON. */
export interface PackageSnapshot {
  v: 1;
  name: string;
  numbering: boolean;
  parts: SnapshotPart[];
  copies: { to: string; fields: object; data: Record<string, object | null> }[]; // null: the source has nothing to show here
}

/** One part of a package. Its place among the package's parts is the record's place in the list, so moving it changes nothing in it. */
export interface PackagePart {
  id: string;
  packageId: string;
  part: PartSpec;
}

/** Core's lists plus the plugin's own, which only it can name. */
export type DocumentsDb = Db & { libraryFiles?: import('./file-library').Annotation[]; packages: DocPackage[]; packageParts: PackagePart[] };
