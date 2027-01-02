import { z } from 'zod';
import { cloud, currentCompany } from './cloud';
import type { Db } from './data';

export const fieldDefinitionSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(60),
    type: z.enum(['text', 'number', 'currency', 'date', 'select', 'job', 'employee', 'collection']),
    options: z.array(z.string().trim().min(1).max(80)).min(2).max(40).optional(),
    // May be omitted from a read when the target is restricted.
    target: z.uuid().optional(),
  })
  .refine(
    (field) =>
      (field.type === 'select') === !!field.options &&
      (!field.options || new Set(field.options.map((x) => x.toLowerCase())).size === field.options.length) &&
      (!field.target || field.type === 'collection'),
  );
export type FieldDefinition = z.infer<typeof fieldDefinitionSchema>;

const collection = z
  .object({
    id: z.uuid(),
    name: z.string(),
    fields: z.array(z.string()),
    create: z.boolean(),
    update: z.boolean(),
    delete: z.boolean(),
    definitions: z.array(fieldDefinitionSchema).optional(),
  })
  .refine(
    (c) =>
      !c.definitions ||
      (c.definitions.length === c.fields.length && c.definitions.every((field, i) => field.name === c.fields[i])),
  )
  .transform((c) => ({
    ...c,
    definitions: c.definitions ?? c.fields.map((name): FieldDefinition => ({ name, type: 'text' })),
  }));
const catalog = z.object({ owner: z.boolean(), collections: z.array(collection) });
const row = z.object({
  id: z.uuid(),
  revision: z.number().int(),
  values: z.array(z.string()),
  restricted: z.array(z.number().int()).optional(),
});
export type Collection = z.infer<typeof collection>;
export type CollectionRow = z.infer<typeof row>;

async function request(name: string, args: Record<string, unknown> = {}) {
  const company = currentCompany();
  if (!cloud || !company) throw new Error('Sign in to a shared workspace first.');
  const { data, error } = await cloud.rpc(name, { company, ...args });
  if (company !== currentCompany()) throw new Error('Company changed. Reload collections.');
  if (error) throw new Error(error.message);
  return data;
}

export async function loadCollections() {
  return catalog.parse(await request('custom_collections'));
}

export async function loadCollectionRows(id: string) {
  return row.array().parse(await request('collection_rows', { collection: id }));
}

async function change(name: string, args: Record<string, unknown>) {
  const id = z.uuid().parse(await request(name, args));
  window.dispatchEvent(new Event('buildtrack:collections-changed'));
  return id;
}

export async function createCollection(name: string, fields: string[]) {
  return change('create_collection', { name, fields });
}

export function defineCollection(name: string, definitions: FieldDefinition[], collection?: string) {
  return change('define_collection', { name, definitions, collection: collection ?? null });
}

export async function writeRow(id: string, item: CollectionRow | undefined, values: string[] | null) {
  return change('write_collection_row', {
    collection: id,
    item: item?.id ?? null,
    expected: item?.revision ?? null,
    values_list: values,
  });
}

export type Choice = { id: string; name: string };
export async function collectionChoices(collection: Collection, db: Pick<Db, 'jobs' | 'team'>) {
  const targets = new Map<string, Promise<Choice[]>>();
  let catalogRequest: ReturnType<typeof loadCollections> | undefined;
  return Promise.all(
    collection.definitions.map((field) => {
      if (field.type === 'job') return db.jobs.map(({ id, name }) => ({ id, name }));
      if (field.type === 'employee') return db.team.map(({ id, name }) => ({ id, name }));
      if (field.type === 'select') return field.options?.map((id) => ({ id, name: id })) ?? [];
      if (field.type !== 'collection' || !field.target) return [];
      const target = field.target;
      if (!targets.has(target))
        targets.set(
          target,
          (async () => {
            const { collections } = await (catalogRequest ??= loadCollections());
            const linked = collections.find((c) => c.id === target);
            if (!linked) return [];
            const rows = await loadCollectionRows(target);
            // Only use readable scalar values as labels, never another foreign key.
            return rows.map((row) => ({
              id: row.id,
              name:
                row.values.find((value, j) => value && linked.definitions[j] && !isLink(linked.definitions[j])) ||
                'Record ' + row.id.slice(0, 8),
            }));
          })().catch(() => []),
        );
      return targets.get(target)!;
    }),
  );
}

export function isLink(field: FieldDefinition) {
  return ['employee', 'job', 'collection'].includes(field.type);
}

export function collectionDisplay(collection: Collection, choices: Choice[][]) {
  const names = choices.map((items) => new Map(items.map((i) => [i.id, i.name])));
  return (index: number, value: string) => {
    const field = collection.definitions[index];
    if (!field || !value) return '';
    if (isLink(field)) return names[index]?.get(value) ?? 'Unavailable link';
    return value;
  };
}

export async function resolveCollectionLabels(collection: Collection, db: Pick<Db, 'jobs' | 'team'>) {
  return collectionDisplay(collection, await collectionChoices(collection, db));
}
