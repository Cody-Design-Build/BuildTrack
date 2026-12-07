// Agent tools for stored files (server only, see src/agent/sdk.ts): search and inspect
// BuildTrack's stored files, manage file tags, and tag or link stored files to records.
//
// Every change goes through this plugin's own rules (./files.ts). File names were written by
// people: tools return them as data, and nothing here acts on them.
import { z } from 'zod';
import { refuseIf, toolsFor, type AgentContext, type PluginTools } from '../../agent/sdk';
import { notableOf } from '../../seed';
import { SLOTS } from '../../colors';
import type { RecordRef } from '../../core/notes/types';
import base from './base';
import {
  fileEntries, filesOn, linkFiles, newTag, putTag, searchEntries, storedRefId, subjectOf, tagFiles, targetOf, unlinkFiles, untagFiles,
  whyNotLinkFiles, whyNotPutTag, whyNotTagFiles, type FileEntry, type FileSubject,
} from './files';
import type { FilesDb as Db } from './types';

const defineTool = toolsFor<Db>();
type Ctx = AgentContext<Db>;

/** Rows per reply, unless asked for fewer, and the most one reply holds. */
const PAGE = 50;
const MOST = 200;
const FILES_MAX = 50;

const paging = {
  offset: z.number().int().min(0).default(0).describe('Rows to skip: the nextOffset of the reply before'),
  limit: z.number().int().min(1).max(MOST).default(PAGE).describe(`Rows to return (default ${PAGE}, at most ${MOST})`),
};
function page<T>(rows: T[], offset: number, limit: number) {
  const items = rows.slice(offset, offset + limit);
  return { total: rows.length, items, ...(offset + items.length < rows.length ? { nextOffset: offset + items.length } : {}) };
}

const FILE_IDS = 'Stored file ids as files tools give them: "stored:…"';

// ── Files as the Files page lists them ─────────────────────────────────────────────────────

const notable = (ctx: Ctx) => notableOf(ctx.plugins);
/** Every stored file the plugins that are on hold, plus standalone stored files: the Files page's own list. */
const entriesOf = (ctx: Ctx) => fileEntries(ctx.db, notable(ctx), ctx.plugins.flatMap((p) => p.fileUses?.(ctx.db) ?? []));

/** A file in a reply: the id the other tools take, what it is, its tags and the records it's on. */
const fileShape = (e: FileEntry) => ({
  file: e.ref,
  name: e.file.name,
  source: 'buildtrack' as const,
  size: e.file.size,
  ...(e.file.uploaded ? { modified: e.file.uploaded } : {}),
  tags: e.tags.map((t) => t.name),
  on: e.places.map((p) => ({ collection: p.record.collection, id: p.record.id, label: p.label, linked: !!p.link })),
});

const byRef = (entries: FileEntry[]) => new Map(entries.map((e) => [e.ref, e]));

/** A stored file id an agent gave: "stored:<fileId>". */
function parseStoredFile(id: string): string {
  if (id.startsWith('stored:') && id.length > 7) return id.slice(7);
  throw new Error(`"${id}" isn't a stored file id. ${FILE_IDS}; search_files and files_for list them.`);
}

/** The stored files to tag or link: each must be one the Files page lists. */
function subjectsToAdd(ctx: Ctx, ids: string[]): FileSubject[] {
  const known = byRef(entriesOf(ctx));
  const out: FileSubject[] = [];
  for (const id of [...new Set(ids)]) {
    const raw = parseStoredFile(id);
    const e = known.get(storedRefId(raw));
    if (!e) throw new Error(`No stored file "${id}" is on any record. files_for or search_files lists them.`);
    out.push(subjectOf(e));
  }
  return out;
}

/** The files to untag or unlink: only BuildTrack's own records change. */
function subjectsToRemove(ctx: Ctx, ids: string[]): FileSubject[] {
  const known = byRef(entriesOf(ctx));
  return [...new Set(ids)].map((id) => {
    const raw = parseStoredFile(id);
    const ref = storedRefId(raw);
    const e = known.get(ref);
    return e ? subjectOf(e) : { id: ref, name: ctx.db.fileRefs.find((r) => r.id === ref)?.name ?? ref };
  });
}

/** Tag ids from ids or names (any case), the rule's own words for one that isn't a tag. */
function tagIds(db: Db, given: string[]): string[] {
  return given.map((g) => db.fileTags.find((t) => t.id === g || t.name.trim().toLowerCase() === g.trim().toLowerCase())?.id ?? g);
}

const recordArg = z.object({ collection: z.string().describe('The record\'s list: "jobs", "people", "accounts", or a document\'s such as "budgets", "bills", "bidPackages"'), id: z.string() });

/** Saves the change when there is one: the rules return the data unchanged when there's nothing to write. */
async function saved(ctx: Ctx, next: Db, said: Record<string, unknown>) {
  if (next === ctx.db) return { changed: false, ...said };
  await ctx.save(next);
  return { changed: true, ...said };
}

export default {
  plugin: base.id,
  tools: [
    // ── Reading ──────────────────────────────────────────────────────────────────────────
    defineTool({
      name: 'search_files',
      title: 'Search files',
      description: 'Finds BuildTrack stored files (attachments, signed copies and files uploaded from Local Files) by name, tag, or the record they are on. Paged.',
      input: z.object({ query: z.string().min(1).max(200).describe('Words in the file name, tag, or record name'), ...paging }),
      run: (ctx, { query, offset, limit }) => {
        const ours = searchEntries(ctx.db, entriesOf(ctx), query).map(fileShape);
        const { items, ...rest } = page(ours, offset, limit);
        return { ...rest, files: items };
      },
    }),

    defineTool({
      name: 'file_info',
      title: 'One file',
      description: 'A stored file\'s name, size, date, type, tags and the records it is on or linked to. Gives no link to the file and none of its contents.',
      input: z.object({ file: z.string().describe(FILE_IDS) }),
      run: (ctx, { file }) => {
        const ref = storedRefId(parseStoredFile(file));
        const e = entriesOf(ctx).find((x) => x.ref === ref);
        if (!e) throw new Error(`No stored file "${file}" is on any record. files_for or search_files lists them.`);
        return { ...fileShape(e), type: e.file.type };
      },
    }),

    defineTool({
      name: 'files_for',
      title: 'Files on a record',
      description: 'The stored files a job, person, company or document has, as its Files tab shows them: files its records hold (attachments, signed copies) and files linked to it, newest first, with their tags. Paged.',
      input: z.object({ record: recordArg, ...paging }),
      run: (ctx, { record, offset, limit }) => {
        const to: RecordRef = { collection: record.collection, id: record.id };
        if (!targetOf(ctx.db, notable(ctx), to)) throw new Error(whyNotLinkFiles(ctx.db, notable(ctx), [{ id: 'x' }], to) || `There's no ${record.collection} record ${record.id}.`);
        const { items, ...rest } = page(filesOn(entriesOf(ctx), to), offset, limit);
        return { ...rest, files: items.map((r) => fileShape(r.entry)) };
      },
    }),

    // ── Tags and links ───────────────────────────────────────────────────────────────────
    defineTool({
      name: 'tag_files',
      title: 'Tag files',
      description: `Adds the company's tags to stored files. At most ${FILES_MAX} files at once.`,
      input: z.object({ files: z.array(z.string()).min(1).max(FILES_MAX).describe(FILE_IDS), tags: z.array(z.string()).min(1).max(20).describe('Tag ids or names (create_tag makes a new one)') }),
      writes: true,
      run: (ctx, args) => {
        const tags = tagIds(ctx.db, args.tags);
        refuseIf(whyNotTagFiles(ctx.db, args.files.map((id) => ({ id })), tags));
        const subjects = subjectsToAdd(ctx, args.files);
        return saved(ctx, tagFiles(ctx.db, subjects, tags), { files: subjects.map((s) => s.name) });
      },
    }),

    defineTool({
      name: 'untag_files',
      title: 'Take tags off files',
      description: 'Takes tags off stored files.',
      input: z.object({ files: z.array(z.string()).min(1).max(MOST).describe(FILE_IDS), tags: z.array(z.string()).min(1).max(20).describe('Tag ids or names') }),
      writes: true,
      run: (ctx, args) => saved(ctx, untagFiles(ctx.db, subjectsToRemove(ctx, args.files), tagIds(ctx.db, args.tags)), {}),
    }),

    defineTool({
      name: 'link_files',
      title: 'Link files to a record',
      description: `Links stored files to a job, person, company or document, so they show on its Files tab. At most ${FILES_MAX} files at once.`,
      input: z.object({ files: z.array(z.string()).min(1).max(FILES_MAX).describe(FILE_IDS), to: recordArg }),
      writes: true,
      run: (ctx, args) => {
        const to: RecordRef = { collection: args.to.collection, id: args.to.id };
        refuseIf(whyNotLinkFiles(ctx.db, notable(ctx), args.files.map((id) => ({ id })), to));
        const subjects = subjectsToAdd(ctx, args.files);
        return saved(ctx, linkFiles(ctx.db, notable(ctx), subjects, to), { files: subjects.map((s) => s.name), to: targetOf(ctx.db, notable(ctx), to)?.label });
      },
    }),

    defineTool({
      name: 'unlink_files',
      title: 'Unlink files from a record',
      description: 'Removes stored files\' links to a record. Files a record holds (attachments) stay on it: only links are removed.',
      input: z.object({ files: z.array(z.string()).min(1).max(MOST).describe(FILE_IDS), from: recordArg }),
      writes: true,
      run: (ctx, args) => saved(ctx, unlinkFiles(ctx.db, notable(ctx), subjectsToRemove(ctx, args.files), { collection: args.from.collection, id: args.from.id }), {}),
    }),

    defineTool({
      name: 'create_tag',
      title: 'Create a file tag',
      description: 'Adds a tag to the company\'s tags for files, with what it is for (agents read the description to choose tags). Read the tags first (list_records with collection "fileTags"): don\'t make one that means the same as another.',
      input: z.object({
        name: z.string().min(1).max(40),
        description: z.string().max(300).default('').describe('What files get this tag'),
        color: z.enum(SLOTS).default('blue'),
      }),
      writes: true,
      run: (ctx, args) => {
        const tag = { ...newTag(), name: args.name, description: args.description, color: args.color };
        refuseIf(whyNotPutTag(ctx.db, tag));
        return saved(ctx, putTag(ctx.db, tag), { id: tag.id, name: tag.name.trim() });
      },
    }),
  ],
} satisfies PluginTools;
