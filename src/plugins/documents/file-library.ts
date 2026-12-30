import type { StoredFile } from '../../data';
import type { FileUse } from '../sdk';
import type { DocumentsDb } from './types';
import type { DocumentRef } from '../../core/documents/kinds';

export type Annotation = { id: string; tags: string[]; links: string[]; alias?: string; upload?: StoredFile };
export type Target = {
  document?: { kind: string; id: string };
  key: string;
  label: string;
  href: string;
  jobId?: string;
};
export type LibraryItem = Annotation & {
  name: string;
  source: 'dropbox' | 'buildtrack';
  file?: StoredFile;
  records: Target[];
  folders: string[];
};
export const recordKey = (collection: string, id: string) => collection + ':' + id;

export function targets(db: DocumentsDb, docs: DocumentRef[]): Target[] {
  return [
    ...db.jobs.map((j) => ({
      key: recordKey('jobs', j.id),
      label: j.name,
      href: '/jobs/' + encodeURIComponent(j.id),
      jobId: j.id,
    })),
    ...docs.map((d) => ({
      key: recordKey(d.collection, d.id),
      document: { kind: d.kind, id: d.id },
      label: [d.name, d.title].filter(Boolean).join(' · '),
      href: d.href,
      jobId: d.jobId,
    })),
    ...db.packages.map((p) => ({
      key: recordKey('packages', p.id),
      label: p.name,
      href: '/packages/' + encodeURIComponent(p.id),
      jobId: p.jobId,
    })),
    ...db.accounts.map((a) => ({
      key: recordKey('accounts', a.id),
      label: a.name,
      href: '/contacts/companies/' + encodeURIComponent(a.id),
    })),
  ];
}

const clean = (v: string) =>
  v
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 120);
export function filedName(
  file: StoredFile,
  date: string,
  label: string,
  stage: 'Issued' | 'Signed' | 'Certificate',
) {
  const extension = file.name.match(/\.[a-z0-9]{1,10}$/i)?.[0] ?? '';
  return (
    [date.slice(0, 10), clean(label), stage, clean(file.fileId).slice(-10)].filter(Boolean).join(' - ') +
    extension
  );
}

export function filing(db: DocumentsDb, use: FileUse) {
  const job = db.jobs.find((j) => j.id === use.jobId);
  const pkg =
    use.record.collection === 'packages' ? db.packages.find((p) => p.id === use.record.id) : undefined;
  const budget =
    use.record.collection === 'budgets' ? db.budgets.find((b) => b.id === use.record.id) : undefined;
  const kind = pkg?.about?.kind ?? budget?.kind;
  const category =
    kind === 'proposal' || kind === 'Proposal'
      ? 'Proposals'
      : kind === 'change-order' || kind === 'Change Order'
        ? 'Change orders'
        : kind || use.kind;
  const folder = [job ? clean(job.name) || job.id : 'Company', clean(category) || 'General'].join(' / ');
  const issued = !!pkg?.sent?.copies.some((c) => c.pdf?.fileId === use.file.fileId);
  const signed =
    pkg?.signedCopy?.fileId === use.file.fileId || budget?.signedCopy?.fileId === use.file.fileId;
  const certificate = budget?.signatureRequest?.certificate?.fileId === use.file.fileId;
  const stage = signed ? 'Signed' : issued ? 'Issued' : certificate ? 'Certificate' : undefined;
  const date = issued && pkg?.sent ? pkg.sent.at : use.file.uploaded;
  const name = stage ? filedName(use.file, date, use.label, stage) : use.file.name;
  return { folder, name };
}

export function library(db: DocumentsDb, uses: FileUse[], choices: Target[]) {
  const rows = new Map<string, LibraryItem>();
  const annotations = new Map((db.libraryFiles ?? []).map((m) => [m.id, m]));
  const available = new Map(choices.map((t) => [t.key, t]));
  for (const u of uses) {
    const id = u.file.fileId;
    const { name, folder } = filing(db, u);
    const item: LibraryItem = rows.get(id) ?? {
      id,
      name,
      file: u.file,
      source: id.startsWith('dropbox:') ? 'dropbox' : 'buildtrack',
      tags: [],
      links: [],
      records: [],
      folders: [],
    };
    const key = recordKey(u.record.collection, u.record.id);
    if (u.record.collection === 'packages') {
      const about = db.packages.find((p) => p.id === u.record.id)?.about;
      const doc =
        about &&
        choices.find(
          (t) => t.document?.id === about.id && t.document.kind === about.kind && t.jobId === u.jobId,
        );
      if (doc && !item.records.some((r) => r.key === doc.key)) item.records.push(doc);
    }
    if (!item.records.some((r) => r.key === key))
      item.records.push({ key, label: u.label, href: u.href, jobId: u.jobId });
    if (!item.folders.includes(folder)) item.folders.push(folder);
    rows.set(id, item);
  }
  for (const m of annotations.values()) {
    if (m.upload && m.upload.fileId === m.id && !rows.has(m.id))
      rows.set(m.id, {
        id: m.id,
        name: m.upload.name,
        file: m.upload,
        source: 'buildtrack',
        tags: [],
        links: [],
        folders: ['Uploads'],
        records: [],
      });
    if (!rows.has(m.id) && m.id.startsWith('dropbox:id:') && m.alias)
      rows.set(m.id, {
        id: m.id,
        name: m.alias,
        source: 'dropbox',
        tags: [],
        links: [],
        folders: [],
        records: [],
      });
    const row = rows.get(m.id);
    if (!row) continue;
    if (row.source === 'dropbox' && m.alias) {
      row.name = m.alias;
      row.alias = m.alias;
    }
    row.tags = m.tags;
    row.links = m.links;
    for (const key of m.links) {
      const target = available.get(key);
      if (target && !row.records.some((r) => r.key === key)) row.records.push(target);
    }
  }
  return [...rows.values()];
}

export function annotate(
  db: DocumentsDb,
  row: LibraryItem,
  tags: string[],
  links: string[],
  choices: Target[],
): DocumentsDb {
  const cleanTags = [...new Set(tags.map((t) => t.trim().toLowerCase()).filter(Boolean))];
  if (cleanTags.length > 30 || cleanTags.some((t) => t.length > 48 || t.includes(',')))
    throw Error('Use up to 30 tags of 48 characters each.');
  if (
    links.length > 100 ||
    links.some((key) => !row.links.includes(key) && !choices.some((t) => t.key === key))
  )
    throw Error('Choose available records.');
  const current = db.libraryFiles ?? [];
  const previous = current.find((m) => m.id === row.id);
  if (
    previous?.alias !== row.alias ||
    JSON.stringify(previous?.tags ?? []) !== JSON.stringify(row.tags) ||
    JSON.stringify(previous?.links ?? []) !== JSON.stringify(row.links)
  )
    throw Error('File changed. Reopen it before saving.');
  const next: Annotation = {
    ...(previous?.upload ? { upload: previous.upload } : {}),
    id: row.id,
    tags: cleanTags,
    links: [...new Set(links)],
  };
  if (row.source === 'dropbox') {
    const alias = clean(row.name);
    if (!row.id.startsWith('dropbox:id:') || !alias) throw Error('Enter a team label.');
    next.alias = alias;
  }
  const rest = current.filter((m) => m.id !== row.id);
  return {
    ...db,
    libraryFiles: next.tags.length || next.links.length || next.alias || next.upload ? [...rest, next] : rest,
  };
}
