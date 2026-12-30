import { z } from 'zod';

const title = z.string().trim().min(1).max(80);
const source = z.enum(['jobs', 'tasks', 'overdue', 'lookahead']);
const block = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), text: z.string().trim().min(1).max(2000) }),
  z.strictObject({ kind: z.literal('card'), title, source }),
  z.strictObject({ kind: z.literal('table'), title, source }),
  z.strictObject({ kind: z.literal('link'), title, to: z.enum(['/jobs', '/tasks', '/schedule']) }),
]);
const page = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,60}$/), title, blocks: z.array(block).max(20),
});
const definition = z.strictObject({
  name: title,
  pages: z.array(page).min(1).max(20).refine(pages => new Set(pages.map(p => p.id)).size === pages.length, 'Use unique page IDs'),
});
export type Surface = z.infer<typeof definition>;
export type SurfacePage = z.infer<typeof page>;
export type Block = z.infer<typeof block>;

export function parseSurface(json: string): Surface {
  if (json.length > 50000) throw new Error('Keep the definition under 50,000 characters.');
  const result = definition.safeParse(JSON.parse(json));
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error([issue.path.join('.'), issue.message].filter(Boolean).join(': '));
  }
  return result.data;
}

const library = z.array(z.object({ id: z.uuid(), revision: z.uuid().optional(), versions: z.array(definition).min(1).max(10) }));
export type Library = z.infer<typeof library>;
export function readLibrary(raw: string | null): Library {
  return raw === null ? [] : library.parse(JSON.parse(raw));
}

export function revise(items: Library, id: string, next: Surface): Library {
  const value = parseSurface(JSON.stringify(next));
  const old = items.find(item => item.id === id);
  if (!old) return [...items, { id, revision: crypto.randomUUID(), versions: [value] }];
  return items.map(item => item === old ? { id, revision: crypto.randomUUID(), versions: [value, ...old.versions.slice(0, 9)] } : item);
}
