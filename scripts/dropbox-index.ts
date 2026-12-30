import { createHash } from 'node:crypto';
import { z } from 'zod';
import { CursorReset, dropboxApi } from './file-publishing';

const path = z
  .string()
  .regex(/^\/[^\x00-\x1f]+$/)
  .refine((p) =>
    p
      .slice(1)
      .split('/')
      .every((c) => c && c !== '.' && c !== '..'),
  );
const id = z.string().regex(/^id:.+$/);
export const indexConfig = z
  .object({
    path,
    id,
    allowRename: z.boolean().default(false),
    rules: z
      .array(
        z
          .object({
            folder: path,
            job: z.string().min(1).optional(),
            tags: z
              .array(
                z
                  .string()
                  .trim()
                  .min(1)
                  .max(48)
                  .regex(/^[^,]+$/),
              )
              .max(30)
              .default([]),
          })
          .strict(),
      )
      .default([]),
  })
  .strict()
  .refine((v) => new Set(v.rules.map((r) => r.folder.toLowerCase())).size === v.rules.length);

const base = z.object({ path_lower: path });
const pageSchema = z.object({
  cursor: z.string().min(1),
  has_more: z.boolean(),
  entries: z.array(
    z.discriminatedUnion('.tag', [
      base.extend({
        '.tag': z.literal('file'),
        path_display: path,
        id,
        rev: z.string().min(1),
        size: z.number().int().nonnegative(),
        server_modified: z.string().datetime(),
      }),
      base.extend({ '.tag': z.literal('folder') }),
      base.extend({ '.tag': z.literal('deleted') }),
    ]),
  ),
});
const checkpoint = z.object({
  generation: z.number().int(),
  cursor: z.string().nullable(),
  binding: z.string(),
});
type Store = (command: Record<string, unknown>) => Promise<unknown>;
export async function disableIndex(store: Store) {
  const { generation } = checkpoint.parse(await store({ op: 'checkpoint' }));
  await store({ op: 'disable', generation });
}

const renameRequest = z.object({
  request_id: z.string().uuid(),
  file_id: id,
  old_path: path,
  revision: z.string().min(1),
  new_name: z.string().min(1).max(180),
});
async function applyRename(
  api: Awaited<ReturnType<typeof dropboxApi>>,
  root: string,
  item: z.infer<typeof renameRequest>,
) {
  const { file_id, old_path, revision, new_name } = item;
  if (!old_path.startsWith(root + '/') || new_name.startsWith('.') || /[\\/\x00-\x1f]/.test(new_name))
    return false;
  const target = old_path.slice(0, old_path.lastIndexOf('/') + 1) + new_name;
  const current = await api.metadata(file_id);
  if (current['.tag'] !== 'file' || current.id !== file_id || current.rev !== revision) return false;
  if (current.path_display === target) return true;
  if (current.path_display !== old_path) return false;
  const result = await api.rename(file_id, target);
  return result.id === file_id && result.path_display === target && result.rev === revision;
}
export async function syncIndex(
  config: { account: string; root: string; index: z.infer<typeof indexConfig> },
  token: string,
  store: Store,
  request = fetch,
  applyRenames = false,
): Promise<{ pages: number; changes: number; renamed?: number; blocked?: number }> {
  const { index, account, root } = config;
  const binding = createHash('sha256')
    .update(JSON.stringify([account, root, index]))
    .digest('hex');
  const state = checkpoint.parse(await store({ op: 'checkpoint' }));
  let generation = state.generation;
  let cursor = state.binding === binding ? state.cursor : null;
  let pages = 0,
    changes = 0;
  const rules = [...index.rules].sort((a, b) => b.folder.length - a.folder.length);
  const api = await dropboxApi(token, account, root, request);
  const folder = await api.metadata(index.id);
  if (
    folder['.tag'] !== 'folder' ||
    folder.id !== index.id ||
    folder.path_display !== index.path ||
    !folder.path_lower
  ) {
    await store({ op: 'disable', generation });
    throw Error('Index root changed');
  }
  for (;;) {
    let page;
    try {
      page = pageSchema.parse(await api.list(index.id, cursor));
    } catch (e) {
      if (!(e instanceof CursorReset) || !cursor || pages) throw e;
      cursor = null;
      continue;
    }
    const items = page.entries.flatMap((entry): Record<string, unknown>[] => {
      const key = entry.path_lower;
      // Recursive Dropbox listings can repeat the selected folder itself.
      if (entry[".tag"] === "folder" && key === folder.path_lower) return [];
      if (!key.startsWith(folder.path_lower + '/')) throw Error('Entry outside indexed root');
      if (entry['.tag'] === 'folder') return [];
      if (entry['.tag'] === 'deleted') return [{ type: 'deleted', key }];
      if (!entry.path_display.toLowerCase().startsWith(index.path.toLowerCase() + '/'))
        throw Error('Unexpected path');
      const relative = key.slice(folder.path_lower.length);
      const matching = rules.filter((r) => relative.startsWith(r.folder.toLowerCase() + '/'));
      return [
        {
          type: 'file',
          key,
          id: entry.id,
          path: entry.path_display,
          rev: entry.rev,
          size: entry.size,
          modified: entry.server_modified,
          job: matching.find((r) => r.job)?.job,
          autoTags: [...new Set(matching.flatMap((r) => r.tags.map((t) => t.toLowerCase())))],
        },
      ];
    });
    if (page.has_more && page.cursor === cursor) throw Error('Stalled Dropbox cursor');
    await store({
      op: 'page',
      generation,
      binding,
      allowRename: index.allowRename,
      reset: !cursor,
      cursor: page.cursor,
      complete: !page.has_more,
      items,
    });
    generation++;
    pages++;
    changes += items.length;
    cursor = page.cursor;
    if (page.has_more) continue;
    if (index.allowRename && applyRenames) {
      const queue = z.array(renameRequest).parse(await store({ op: 'renames', generation, binding }));
      let renamed = 0;
      for (const item of queue) {
        const ok = await applyRename(api, index.path, item).catch(() => false);
        if (ok) renamed++;
        await store({ op: 'finish', generation, binding, request_id: item.request_id, ok });
      }
      if (renamed) await syncIndex(config, token, store, request);
      return { pages, changes, renamed, blocked: queue.length - renamed };
    }
    return { pages, changes };
  }
}
