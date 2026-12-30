import { documentTitle } from '../../core/documents/title';
import { pageTitle } from '../../core/documents/pageTitle';
// Draft packages: the rules for putting one together on the package page (and, later, by agents'
// tools). A package is for one job, usually around one of its documents; its parts are records of
// their own, in the list's order, so two people adding parts to one draft keep both, and moving a
// part only changes its place (the row's sort), which history doesn't record. Each rule has a
// reason function beside it: '' when the change is allowed, else why not, in words to show; the
// rule returns the data unchanged when there's a reason. Plain code, no React: the agent server
// runs it too.
import { isLinked, type StoredFile } from '../../data';
import { meOf, partyName } from '../../model';
import { describedAs } from '../../core/history/described';
import { documentRefs, findDocument, type DocumentKind, type DocumentRef } from '../../core/documents/kinds';
import { dataAt, type DataAt, type DataSource } from '../../core/documents/data';
import { customerOf } from '../../core/documents/merge';
import { MAX_PARTS, nameAsWords, resolveParts, type Layout, type PartSpec, type ResolvedPart } from '../../core/documents/package';
import { partProblem } from '../../core/documents/layout-check';
import { localYmd } from '../../core/documents/model';
import { sendDocuments, usualRecipients, whyNotSendDocuments, type DocKey } from '../../core/documents/sent';
import type { FileUse } from '../sdk';
import type { DocPackage, DocumentsDb, PackagePart, PackageSent } from './types';

/** What the rules need to know from the features that are on: their kinds of document, their data sources and the files their records hold (fileUses/v1). */
export interface PackageContext {
  kinds: DocumentKind[];
  sources: DataSource[];
  files: FileUse[];
}

type D = DocumentsDb;

const packageOf = (db: D, id: string) => db.packages.find((p) => p.id === id);
/** A package's parts, in order. */
export const partsOf = (db: D, packageId: string): PackagePart[] => db.packageParts.filter((p) => p.packageId === packageId);

/** A document as lists show it, by kind and id. */
function refOf(db: D, kinds: DocumentKind[], doc: { kind: string; id: string }): DocumentRef | undefined {
  const found = findDocument(db, kinds, doc.kind, doc.id);
  return found && documentRefs(db, [found.kind], { jobId: found.record.jobId }).find((r) => r.id === found.record.id);
}

/** The document a package is about, as lists show it, when it's still there and its kind's feature is on. */
export const aboutRef = (db: D, kinds: DocumentKind[], pkg: DocPackage) => (pkg.about ? refOf(db, kinds, pkg.about) : undefined);

/** A part in a few words: "Proposal 12-1", "Job summary", "Cover letter", a one-off page's title, a file's name. */
export function partName(db: D, ctx: Pick<PackageContext, 'kinds' | 'sources'>, pkg: DocPackage | undefined, part: PartSpec): string {
  if ('document' in part) {
    const doc = part.document === 'this' ? pkg?.about : part.document;
    if (!doc) return 'The document it goes with';
    return refOf(db, ctx.kinds, doc)?.name ?? `${ctx.kinds.find((k) => k.id === doc.kind)?.label ?? nameAsWords(doc.kind)} ${doc.id}`;
  }
  if ('data' in part) return ctx.sources.find((s) => s.id === part.data)?.label ?? nameAsWords(part.data.replace(/_/g, '-'));
  if ('page' in part) return pageTitle(part.page);
  if ('text' in part) return part.title;
  return part.file.name;
}

/** What kind of part it is, in a word or two. */
export const partType = (part: PartSpec) =>
  'document' in part ? 'Document' : 'data' in part ? 'Data page' : 'page' in part ? 'Page' : 'text' in part ? 'One-off page' : 'File';

const otherJobFile = (ctx: PackageContext, jobId: string, fileId: string) =>
  ctx.files.some((u) => u.file.fileId === fileId && !!u.jobId && u.jobId !== jobId);

// ---------- Editing a draft ----------

/** Why the package can't change now: it's gone or it was sent. */
export function whyNotEditPackage(db: D, packageId: string): string {
  const pkg = packageOf(db, packageId);
  if (!pkg) return `There's no package "${packageId}".`;
  if (pkg.status === 'Sent') return `${pkg.name} was sent, so it can't change. Make a new package to send something else.`;
  return '';
}

/** Why `to` can't be who a package goes to: each is a person or company in the data. */
export function whyNotRecipients(db: D, to: string[]): string {
  const unknown = to.filter((id) => !db.people.some((p) => p.id === id) && !db.accounts.some((a) => a.id === id));
  return unknown.length ? `There's no person or company "${unknown[0]}".` : '';
}

/** Why `part` can't go in `pkg`: its shape, or that it's from another job, a kind no feature that's on offers, or not one of the job's files. */
function whyNotPart(db: D, ctx: PackageContext, pkg: DocPackage, part: PartSpec): string {
  const shape = partProblem(part, false);
  if (shape) return shape;
  if ('document' in part) {
    if (part.document === 'this') return pkg.about ? '' : `${pkg.name} isn't about one document, so it has no {"document": "this"}: name the document, {"kind", "id"}.`;
    const { kind, id } = part.document;
    const k = ctx.kinds.find((x) => x.id === kind);
    if (!k) return `No feature that's on offers documents of the kind "${kind}"${ctx.kinds.length ? ` (kinds: ${ctx.kinds.map((x) => x.id).join(', ')})` : ''}.`;
    const ref = refOf(db, ctx.kinds, part.document);
    if (!ref) return `There's no ${k.label.toLowerCase()} "${id}".`;
    if (ref.jobId !== pkg.jobId) return `${ref.name} is for another job: a package's parts come from one job.`;
    return '';
  }
  if ('data' in part) return ctx.sources.some((s) => s.id === part.data) ? '' : `No feature that's on offers the data "${part.data}".`;
  if ('file' in part) {
    if (isLinked(part.file.fileId)) return `Can't include ${part.file.name}: Dropbox sync is disabled; re-attach this file from Local Files.`;
    if (otherJobFile(ctx, pkg.jobId, part.file.fileId)) return `${part.file.name} isn't a file of this job's records: a package's parts come from one job.`;
  }
  return '';
}

/** A new draft: its id is chosen by the caller (so a screen can open it), `by` is a team member id, `at` an ISO time. */
export interface NewPackage {
  id: string;
  jobId: string;
  name?: string;
  about?: { kind: string; id: string };
  to?: string[];
  by: string;
  at: string;
}

/** Why a draft can't be made: the job or the document is missing, the document is of another job, or a recipient isn't known. */
export function whyNotNewPackage(db: D, ctx: Pick<PackageContext, 'kinds'>, input: NewPackage): string {
  if (db.packages.some((p) => p.id === input.id)) return `There's a package "${input.id}" already.`;
  if (!db.jobs.some((j) => j.id === input.jobId)) return `There's no job "${input.jobId}".`;
  if (input.about) {
    const k = ctx.kinds.find((x) => x.id === input.about!.kind);
    if (!k) return `No feature that's on offers documents of the kind "${input.about.kind}".`;
    const ref = refOf(db, ctx.kinds, input.about);
    if (!ref) return `There's no ${k.label.toLowerCase()} "${input.about.id}".`;
    if (ref.jobId !== input.jobId) return `${ref.name} is for another job: a package's parts come from one job.`;
  }
  return whyNotRecipients(db, input.to ?? []);
}

/**
 * Makes an empty draft for a job, about one of its documents or none. It goes to `to`, else the
 * document's party, else the job's customer; it's named `name`, else after the document.
 */
export function newPackage(db: D, ctx: Pick<PackageContext, 'kinds'>, input: NewPackage): D {
  if (whyNotNewPackage(db, ctx, input)) return db;
  const ref = input.about && refOf(db, ctx.kinds, input.about);
  const kind = ctx.kinds.find((k) => k.id === ref?.kind);
  // its kind's usual recipients (a bid package's vendors), else the document's party, else the job's customer
  const usual = ref && usualRecipients(db, ctx.kinds, ref);
  const party = ref?.partyId || customerOf(db, input.jobId);
  const pkg: DocPackage = {
    id: input.id,
    jobId: input.jobId,
    name: input.name?.trim() || documentTitle(db, input.jobId, kind ? kind.label + ' package' : 'Package', ref?.number || input.id),
    ...(ref ? { about: { kind: ref.kind, id: ref.id } } : {}),
    to: input.to ?? (usual?.length ? usual : party ? [party] : []),
    status: 'Draft',
    created: input.at,
    createdBy: input.by,
    updated: input.at,
  };
  return describedAs({ ...db, packages: [...db.packages, pkg] }, `Created package ${pkg.name}`);
}

/** Why `part` can't be added to the draft. */
export function whyNotAddPart(db: D, ctx: PackageContext, packageId: string, part: PartSpec): string {
  const locked = whyNotEditPackage(db, packageId);
  if (locked) return locked;
  const pkg = packageOf(db, packageId)!;
  if (partsOf(db, packageId).length >= MAX_PARTS) return `${pkg.name} has ${MAX_PARTS} parts, the most a package can have.`;
  return whyNotPart(db, ctx, pkg, part);
}

/**
 * Adds a part at the end of the draft. `id` is the new part's (a caller that needs it chooses it).
 * Only the part is written, so two people adding parts at once never touch the same record.
 */
export function addPart(db: D, ctx: PackageContext, packageId: string, part: PartSpec, id = `pp${Math.random().toString(36).slice(2, 9)}`): D {
  if (whyNotAddPart(db, ctx, packageId, part) || db.packageParts.some((p) => p.id === id)) return db;
  const pkg = packageOf(db, packageId)!;
  return describedAs(
    { ...db, packageParts: [...db.packageParts, { id, packageId, part }] },
    `Added ${partName(db, ctx, pkg, part)} to ${pkg.name}`,
  );
}

/** Why a part can't be taken out: it's gone, or its package was sent. */
export function whyNotRemovePart(db: D, partId: string): string {
  const part = db.packageParts.find((p) => p.id === partId);
  return part ? whyNotEditPackage(db, part.packageId) : `There's no part "${partId}".`;
}

/** Takes a part out of its draft. */
export function removePart(db: D, ctx: Pick<PackageContext, 'kinds' | 'sources'>, partId: string): D {
  if (whyNotRemovePart(db, partId)) return db;
  const part = db.packageParts.find((p) => p.id === partId)!;
  const pkg = packageOf(db, part.packageId)!;
  return describedAs(
    { ...db, packageParts: db.packageParts.filter((p) => p.id !== partId) },
    `Removed ${partName(db, ctx, pkg, part.part)} from ${pkg.name}`,
  );
}

/** Why a written (one-off) page part can't be edited: missing, not a written page, sent packet, or invalid title/text. */
export function whyNotUpdateTextPart(db: D, partId: string, title: string, text: string): string {
  const existing = db.packageParts.find((p) => p.id === partId);
  if (!existing) return `There's no part "${partId}".`;
  const locked = whyNotEditPackage(db, existing.packageId);
  if (locked) return locked;
  if (!('text' in existing.part)) return `That part isn't a written page and can't be edited here.`;
  const cleanTitle = title.trim();
  if (!cleanTitle) return 'Give the page a title.';
  if (cleanTitle.length > 200) return 'A page title is at most 200 characters.';
  if (text.length > 20000) return 'A written page is at most 20,000 characters.';
  return '';
}

/** Updates a draft written page's title and Markdown body immutably. */
export function updateTextPart(db: D, partId: string, title: string, text: string): D {
  if (whyNotUpdateTextPart(db, partId, title, text)) return db;
  const existing = db.packageParts.find((p) => p.id === partId)!;
  const pkg = packageOf(db, existing.packageId)!;
  const nextPart: PartSpec = { title: title.trim(), text };
  if ('text' in existing.part && existing.part.title === nextPart.title && existing.part.text === nextPart.text) return db;
  return describedAs(
    { ...db, packageParts: db.packageParts.map((p) => (p.id === partId ? { ...p, part: nextPart } : p)) },
    `Edited ${nextPart.title} in ${pkg.name}`,
  );
}

/** Why a part can't move to place `to` (0 is first) among its package's parts. */
export function whyNotMovePart(db: D, partId: string, to: number): string {
  const why = whyNotRemovePart(db, partId);
  if (why) return why;
  const count = partsOf(db, db.packageParts.find((p) => p.id === partId)!.packageId).length;
  return Number.isInteger(to) && to >= 0 && to < count ? '' : `A part's place is from 1 to ${count}.`;
}

/**
 * Moves a part to place `to` among its package's parts. Only the order of the list changes: every
 * record stays as it was (the same objects), so the save writes their new places and nothing else,
 * and history records nothing. Other packages' parts keep their places.
 */
export function movePart(db: D, partId: string, to: number): D {
  if (whyNotMovePart(db, partId, to)) return db;
  const packageId = db.packageParts.find((p) => p.id === partId)!.packageId;
  const mine = partsOf(db, packageId);
  const from = mine.findIndex((p) => p.id === partId);
  if (from === to) return db;
  const order = [...mine];
  order.splice(to, 0, ...order.splice(from, 1));
  let i = 0;
  return { ...db, packageParts: db.packageParts.map((p) => (p.packageId === packageId ? order[i++] : p)) };
}

/** Why the draft can't go to `to`. */
export function whyNotSetRecipients(db: D, packageId: string, to: string[]): string {
  return whyNotEditPackage(db, packageId) || whyNotRecipients(db, to);
}

/** Who the draft goes to (party ids, in order; the first is who its pages address). */
export function setRecipients(db: D, packageId: string, to: string[], at: string): D {
  if (whyNotSetRecipients(db, packageId, to)) return db;
  const pkg = packageOf(db, packageId)!;
  return describedAs({ ...db, packages: db.packages.map((p) => (p.id === packageId ? { ...p, to: [...new Set(to)], updated: at } : p)) }, `Changed who ${pkg.name} goes to`);
}

/** Why the draft can't start over from `layout`: it's not about a document of the layout's kinds. */
export function whyNotFromLayout(db: D, ctx: Pick<PackageContext, 'kinds'>, packageId: string, layout: Layout): string {
  const locked = whyNotEditPackage(db, packageId);
  if (locked) return locked;
  const pkg = packageOf(db, packageId)!;
  const usesThis = layout.parts.some((p) => 'document' in p && p.document === 'this');
  const ref = aboutRef(db, ctx.kinds, pkg);
  if (usesThis && !ref) return `${layout.label} is for one document, and ${pkg.name} isn't about one.`;
  if (ref && !layout.for.includes(ref.kind)) return `${layout.label} is for ${layout.for.join(', ')}, not ${ref.name}.`;
  if (layout.parts.length > MAX_PARTS) return `${layout.label} has more than ${MAX_PARTS} parts.`;
  return '';
}

/**
 * The draft's parts become the layout's, in its order (its pages, data pages and the document it's
 * about), and it keeps the layout's name for its numbering. Parts from a source no feature that's on
 * offers are kept, as a layout's download keeps them, and warned about when drawn.
 */
export function fromLayout(db: D, ctx: Pick<PackageContext, 'kinds'>, packageId: string, layout: Layout, at: string): D {
  if (whyNotFromLayout(db, ctx, packageId, layout)) return db;
  const pkg = packageOf(db, packageId)!;
  const parts: PackagePart[] = layout.parts.map((part) => ({ id: `pp${Math.random().toString(36).slice(2, 9)}`, packageId, part }));
  return describedAs(
    {
      ...db,
      packages: db.packages.map((p) => (p.id === packageId ? { ...p, layout: layout.name, updated: at } : p)),
      packageParts: [...db.packageParts.filter((p) => p.packageId !== packageId), ...parts],
    },
    `Started ${pkg.name} from ${layout.label}`,
  );
}

/** Why the package can't be deleted. */
export function whyNotDeletePackage(db: D, packageId: string): string {
  const pkg = packageOf(db, packageId);
  if (!pkg) return `There's no package "${packageId}".`;
  if (pkg.status === 'Sent') return `${pkg.name} was sent, and is kept as the record of what was sent.`;
  return '';
}

/** Deletes the package and its parts, in one change. */
export function deletePackage(db: D, packageId: string): D {
  if (whyNotDeletePackage(db, packageId)) return db;
  const pkg = packageOf(db, packageId)!;
  return describedAs(
    { ...db, packages: db.packages.filter((p) => p.id !== packageId), packageParts: db.packageParts.filter((p) => p.packageId !== packageId) },
    `Deleted package ${pkg.name}`,
  );
}

/**
 * Customize… on a document's Download PDF: a draft about it, from its kind's first layout (or just
 * the document when its kind has none). Also the package Mark as sent saves after a one-click
 * download, named `name` (the document's name for the document alone).
 */
export function customize(db: D, ctx: PackageContext, doc: DocumentRef, layout: Layout | undefined, id: string, at: string, name = layout && documentTitle(db, doc.jobId, layout.label, doc.number || doc.id)): D {
  const by = meOf(db)?.id ?? '';
  const made = newPackage(db, ctx, { id, jobId: doc.jobId, about: { kind: doc.kind, id: doc.id }, name, by, at });
  if (made === db) return db;
  const next = layout ? fromLayout(made, ctx, id, layout, at) : addPart(made, ctx, id, { document: 'this' });
  const pkg = packageOf(next, id)!;
  return describedAs(next, `Created package ${pkg.name}`);
}

// ---------- Marking as sent ----------

/** The documents a package sends: the one it's about, then each document part, once each, as they are now (a document gone is left out). */
export function sentDocuments(db: D, ctx: Pick<PackageContext, 'kinds'>, pkg: DocPackage): DocKey[] {
  const keys = [...(pkg.about ? [pkg.about] : []), ...partsOf(db, pkg.id).flatMap(({ part }) => ('document' in part && part.document !== 'this' ? [part.document] : []))];
  const seen = new Set<string>();
  return keys.filter((k) => {
    const key = `${k.kind}:${k.id}`;
    if (seen.has(key) || !refOf(db, ctx.kinds, k)) return false;
    seen.add(key);
    return true;
  });
}

/** Who a package goes to, in words: "Maya Harper", "Summit Electric and Ridge Plumbing". */
export function recipientWords(db: D, to: string[]): string {
  const names = to.map((id) => partyName(db, id) || 'someone deleted');
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * Why the package can't be marked as sent: it's gone or sent already, it goes to nobody, it has no
 * parts, or a document in it can't move, in its kind's own words (src/core/documents/sent.ts).
 */
export function whyNotSend(db: D, ctx: Pick<PackageContext, 'kinds'>, pkg: DocPackage): string {
  const locked = whyNotEditPackage(db, pkg.id);
  if (locked) return locked;
  if (!pkg.to.length) return `Choose who ${pkg.name} goes to before marking it as sent.`;
  if (!partsOf(db, pkg.id).length) return `${pkg.name} has no parts to send.`;
  return whyNotSendDocuments(db, ctx.kinds, sentDocuments(db, ctx, pkg), pkg.to);
}

/** Marks the package as sent, in one change: each document in it moves by its kind's rule (a draft
 * proposal reads Sent, a bid package records its vendors and goes Out for bid; a bill never
 * changes), and the package is locked with what `sent` keeps (who, when, the copies and the
 * snapshot). One undo takes it all back. Unchanged when anything refuses.
 */
export function sendPackage(db: D, ctx: Pick<PackageContext, 'kinds'>, packageId: string, sent: PackageSent): D {
  const pkg = packageOf(db, packageId);
  if (!pkg || whyNotSend(db, ctx, pkg)) return db;
  const moved = sendDocuments(db, ctx.kinds, sentDocuments(db, ctx, pkg), pkg.to, localYmd(sent.at)) as D;
  return describedAs(
    { ...moved, packages: moved.packages.map((p) => (p.id === packageId ? { ...p, status: 'Sent' as const, sent, updated: sent.at } : p)) },
    `Sent ${pkg.name} to ${recipientWords(db, pkg.to)}`,
  );
}

/** Why an executed / signed copy can't be set on this packet: missing or not sent yet. */
export function whyNotSetPackageSignedCopy(db: D, packageId: string): string {
  const pkg = packageOf(db, packageId);
  if (!pkg) return `There's no package "${packageId}".`;
  if (pkg.status !== 'Sent') return `Mark ${pkg.name} as sent before attaching an executed copy.`;
  return '';
}

/** Attaches, replaces, or clears the optional executed / signed copy on a sent packet. */
export function setPackageSignedCopy(db: D, packageId: string, file: StoredFile | undefined): D {
  if (whyNotSetPackageSignedCopy(db, packageId)) return db;
  const pkg = packageOf(db, packageId)!;
  if (!file && !pkg.signedCopy) return db;
  const nextPkg: DocPackage = file
    ? { ...pkg, signedCopy: file }
    : (({ signedCopy: _old, ...rest }) => rest)(pkg);
  return describedAs(
    { ...db, packages: db.packages.map((p) => (p.id === packageId ? nextPkg : p)) },
    file ? `Attached executed copy ${file.name} to ${pkg.name}` : `Removed executed copy from ${pkg.name}`,
  );
}

// ---------- Drawing and downloading ----------

/** A part as found to draw: what it is (undefined when it can't be drawn) and what to know about it. */
export interface PackagePartState {
  record: PackagePart;
  name: string;
  resolved?: ResolvedPart;
  warnings: string[];
}

/**
 * Where a package's pages are drawn (its job, with the document it's about) and each of its parts
 * found, in order. A part that can't be found (a document deleted or of another job, a source whose
 * feature is off) is left out with a warning, so the rest still draws; a stored file no record of
 * the job holds any more is warned about. `warnings` are the package's own: its job or document
 * gone.
 */
export function resolvePackage(db: D, ctx: PackageContext, pkg: DocPackage): { at: DataAt; parts: PackagePartState[]; warnings: string[] } {
  const warnings: string[] = [];
  if (!db.jobs.some((j) => j.id === pkg.jobId)) warnings.push("The job this package is for was deleted, so its parts can't be drawn. Delete the package.");
  const ref = aboutRef(db, ctx.kinds, pkg);
  if (pkg.about && !ref) warnings.push(`The document this package is about (${pkg.about.kind} ${pkg.about.id}) isn't there any more, or the feature that makes it is off.`);
  const at = dataAt(db, ctx.kinds, pkg.jobId, ref);
  const records = partsOf(db, pkg.id);
  const packet = records.map(record => record.part);
  const parts = records.map((record): PackagePartState => {
    const found = resolveParts(db, ctx.kinds, ctx.sources, at, [record.part], packet);
    const extra = 'file' in record.part && isLinked(record.part.file.fileId)
      ? [`${record.part.file.name}: Dropbox sync is disabled; re-attach this file from Local Files.`]
      : 'file' in record.part && otherJobFile(ctx, pkg.jobId, record.part.file.fileId)
      ? [`${record.part.file.name} belongs to another job's record.`] : [];
    return { record, name: partName(db, ctx, pkg, record.part), resolved: found.pages[0], warnings: [...found.warnings, ...extra] };
  });
  return { at, parts, warnings };
}

/** What the PDF function is asked for (src/documents/server/http.ts): a document of the package's job, and the parts in order. */
export interface PackageAsk {
  document: { kind: string; id: string };
  parts: PartSpec[];
  numbering: boolean;
}

/**
 * The PDF request for a draft, or why there can't be one. The server draws its own copy of the data,
 * so the parts go as they are, with the document the package is about named outright (and left out
 * when it's gone, as the page warns); the request's document is that one, else the first document
 * part, since every package request names one of the job's documents.
 */
export function packageAsk(db: D, ctx: PackageContext, pkg: DocPackage, numbering: boolean): PackageAsk | string {
  const ref = aboutRef(db, ctx.kinds, pkg);
  const parts = partsOf(db, pkg.id).flatMap(({ part }): PartSpec[] =>
    'document' in part && part.document === 'this' ? (ref ? [{ document: { kind: ref.kind, id: ref.id } }] : []) : [part]);
  if (!parts.length) return 'Add a part to download the package.';
  const first = parts.find((p): p is { document: { kind: string; id: string } } => 'document' in p && p.document !== 'this');
  const document = ref ? { kind: ref.kind, id: ref.id } : first?.document;
  if (!document) return 'Add one of the job\'s documents to download the package: the PDF is made around one.';
  return { document, parts, numbering };
}
