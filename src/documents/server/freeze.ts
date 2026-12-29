// Freezing a sent package for agents (mark_sent in src/plugins/documents/tools.ts), done in the
// PDF function so /mcp stays without micromark, Standard's templates/pages, documentView, Chromium
// or pdf-lib. Stores the PackageSnapshot JSON (same v1 shape src/plugins/documents/snapshot.ts
// writes) and each recipient's PDF in the company's folder of the `files` bucket as the signed-in
// person, returning PackageSent for the tool to save through sendPackage().
import { createHash } from 'node:crypto';
import type { Db, StoredFile } from '../../data';
import type { PluginBase } from '../../plugins/sdk';
import { documentRefs, findDocument, type DocumentKind, type DocumentRef } from '../../core/documents/kinds';
import { dataAt, dataSources } from '../../core/documents/data';
import { mergeFields } from '../../core/documents/merge';
import { MAX_PARTS, nameAsWords, resolveParts, type PartSpec } from '../../core/documents/package';
import { partProblem } from '../../core/documents/layout-check';
import { json, loadCompany, type SignedIn } from '../../agent/signin';
import type { PdfReply } from '../../agent/sdk';
import type { Bundle } from '../render';
import { documentView } from '../view';
import { pageFiles, pageTitle } from '../pages';

const BUCKET = 'files';

interface FreezeAsk {
  name: string;
  jobId: string;
  about?: { kind: string; id: string };
  to: string[];
  parts: PartSpec[];
  numbering: boolean;
  by: string;
  at: string;
}

const partType = (part: PartSpec) =>
  'document' in part ? 'Document' : 'data' in part ? 'Data page' : 'page' in part ? 'Page' : 'text' in part ? 'One-off page' : 'File';

function partLabel(db: Db, kinds: DocumentKind[], sources: ReturnType<typeof dataSources>, about: DocumentRef | undefined, part: PartSpec): string {
  if ('document' in part) {
    const doc = part.document === 'this' ? about : part.document;
    if (!doc) return 'The document it goes with';
    const found = findDocument(db, kinds, doc.kind, doc.id);
    const ref = found && documentRefs(db, [found.kind], { jobId: found.record.jobId }).find((r) => r.id === found.record.id);
    return ref?.name ?? `${kinds.find((k) => k.id === doc.kind)?.label ?? nameAsWords(doc.kind)} ${doc.id}`;
  }
  if ('data' in part) return sources.find((s) => s.id === part.data)?.label ?? nameAsWords(part.data.replace(/_/g, '-'));
  if ('page' in part) return nameAsWords(part.page);
  if ('text' in part) return part.title;
  return part.file.name;
}

function parseFreeze(raw: unknown): FreezeAsk | string {
  const b = (raw ?? {}) as Record<string, unknown>;
  if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 200) return 'Send "name" (1 to 200 characters).';
  if (typeof b.jobId !== 'string' || !b.jobId) return 'Send "jobId".';
  if (!Array.isArray(b.to) || !b.to.length || b.to.some((x) => typeof x !== 'string' || !x)) return 'Send "to" as a non-empty list of recipient ids.';
  if (!Array.isArray(b.parts) || !b.parts.length || b.parts.length > MAX_PARTS) return `Send "parts" as a list of 1 to ${MAX_PARTS} parts.`;
  const why = b.parts.map((p) => partProblem(p, false)).find(Boolean);
  if (why) return why;
  let about: { kind: string; id: string } | undefined;
  if (b.about !== undefined) {
    const a = b.about as Record<string, unknown> | null;
    if (!a || typeof a.kind !== 'string' || !a.kind || typeof a.id !== 'string' || !a.id) return '"about" must be {"kind", "id"}.';
    about = { kind: a.kind, id: a.id };
  }
  const numbering = b.numbering === undefined ? true : b.numbering;
  if (typeof numbering !== 'boolean') return '"numbering" must be true or false.';
  const by = typeof b.by === 'string' ? b.by : '';
  const at = typeof b.at === 'string' && b.at ? b.at : new Date().toISOString();
  return { name: b.name.trim(), jobId: b.jobId, about, to: b.to as string[], parts: b.parts as PartSpec[], numbering, by, at };
}

export interface FreezeDeps {
  companyBundle(sb: SignedIn['sb'], companyId: string, db: Db): Promise<{ bundle: Bundle; bytes: number; look: string }>;
  renderPartsPdf(
    signedIn: SignedIn,
    loaded: { db: Db; plugins: PluginBase[] },
    loadedBundle: { bundle: Bundle; bytes: number; look: string },
    opts: { jobId: string; ref?: DocumentRef; parts: PartSpec[]; numbering: boolean; to?: string; date: string; name: string },
  ): Promise<PdfReply | Response>;
}

/**
 * Handles `{ freeze: { name, jobId, about?, to, parts, numbering?, by, at } }` on /api/pdf.
 * Returns undefined for any other body.
 */
export async function freezeWork(signedIn: SignedIn, body: unknown, deps: FreezeDeps): Promise<Response | undefined> {
  const b = (body ?? {}) as { freeze?: unknown };
  if (!b.freeze) return undefined;
  const ask = parseFreeze(b.freeze);
  if (typeof ask === 'string') return json(400, { error: 'invalid_request', error_description: ask });

  const { sb, company, user } = signedIn;
  const loaded = await loadCompany(sb, company.id);
  const { db, plugins } = loaded;
  if (!db.jobs.some((j) => j.id === ask.jobId)) return json(404, { error: 'not_found', error_description: `No job "${ask.jobId}" in ${company.name}.` });
  const badTo = ask.to.find((id) => !db.people.some((p) => p.id === id) && !db.accounts.some((a) => a.id === id));
  if (badTo) return json(404, { error: 'not_found', error_description: `No person or company "${badTo}" in ${company.name}.` });

  const kinds = plugins.flatMap((p) => p.documentKinds ?? []);
  const sources = dataSources(plugins);
  const foundAbout = ask.about ? findDocument(db, kinds, ask.about.kind, ask.about.id) : undefined;
  const aboutRef = foundAbout && foundAbout.record.jobId === ask.jobId
    ? documentRefs(db, [foundAbout.kind], { jobId: ask.jobId }).find((r) => r.id === foundAbout.record.id)
    : undefined;

  const loadedBundle = await deps.companyBundle(sb, company.id, db);
  const { bundle } = loadedBundle;
  const written = pageFiles(bundle).written;
  const at0 = dataAt(db, kinds, ask.jobId, aboutRef);
  const me = db.team.find((t) => t.email?.toLowerCase() === user.email);
  const sender = { name: me?.name ?? user.name, email: me?.email ?? user.email };

  // Build PackageSnapshot v1 (matches src/plugins/documents/snapshot.ts)
  const snapshotParts = ask.parts.map((part) => {
    const name = partLabel(db, kinds, sources, aboutRef, part);
    const type = partType(part);
    const found = resolveParts(db, kinds, sources, at0, [part], ask.parts);
    const resolved = found.pages[0];
    if (!resolved) return { name, type, missing: found.warnings };
    if ('document' in resolved) return { name, type, view: documentView(resolved.document.model) };
    if ('page' in resolved) {
      const text = written[resolved.page];
      return text === undefined
        ? { name, type, missing: [`There's no page "${resolved.page}" (pages/${resolved.page}.md).`] }
        : { name, type, text, title: pageTitle(resolved.page) };
    }
    if ('data' in resolved) return { name, type, data: { id: resolved.data.id, label: resolved.data.label } };
    if ('text' in resolved) return { name, type, text: resolved.text, title: resolved.title };
    return { name, type, file: resolved.file };
  });

  const snapshotCopies = ask.to.map((to) => {
    const at = { ...at0, partyId: to };
    return {
      to,
      fields: { ...mergeFields(db, at), sender },
      data: Object.fromEntries(sources.map((s) => [s.id, s.build(db, at) ?? null])),
    };
  });

  const snapshot = { v: 1 as const, name: ask.name, numbering: ask.numbering, parts: snapshotParts, copies: snapshotCopies };
  const snapBytes = new TextEncoder().encode(JSON.stringify(snapshot));
  const snapHash = createHash('sha256').update(snapBytes).digest('hex');
  const snapFileId = `snap-${snapHash}`;
  const up = await sb.storage.from(BUCKET).upload(`${company.id}/${snapFileId}`, snapBytes, { contentType: 'application/json', upsert: true });
  if (up.error) return json(500, { error: 'server_error', error_description: `The sent copy couldn't be stored: ${up.error.message}` });

  // Render and store each recipient's PDF copy
  const copies: { to: string; pdf?: StoredFile }[] = [];
  const pdfName = `${ask.name}.pdf`;
  const date = aboutRef?.date ?? ask.at.slice(0, 10);
  for (const to of ask.to) {
    const made = await deps.renderPartsPdf(signedIn, loaded, loadedBundle, {
      jobId: ask.jobId,
      ref: aboutRef,
      parts: ask.parts,
      numbering: ask.numbering,
      to,
      date,
      name: pdfName,
    });
    if (made instanceof Response) return made;
    copies.push({
      to,
      pdf: { fileId: made.fileId, name: made.name, type: 'application/pdf', size: made.bytes, uploaded: ask.at },
    });
  }

  return json(200, {
    at: ask.at,
    by: ask.by,
    bundle: bundle.version?.id ?? 'standard',
    copies,
    snapshot: { fileId: snapFileId, name: `${ask.name} (as sent).json`, type: 'application/json', size: snapBytes.length, uploaded: ask.at },
  });
}
