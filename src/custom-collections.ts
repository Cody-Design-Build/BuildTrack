import { z } from 'zod';
import { cloud, currentCompany } from './cloud';

const collection = z.object({
  id: z.uuid(), name: z.string(), fields: z.array(z.string()),
  create: z.boolean(), update: z.boolean(), delete: z.boolean(),
});
const catalog = z.object({ owner: z.boolean(), collections: z.array(collection) });
const row = z.object({ id: z.uuid(), revision: z.number().int(), values: z.array(z.string()) });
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

export async function createCollection(name: string, fields: string[]) {
  return z.uuid().parse(await request('create_collection', { name, fields }));
}

export async function writeRow(id: string, item: CollectionRow | undefined, values: string[] | null) {
  return z.uuid().parse(await request('write_collection_row', {
    collection: id, item: item?.id ?? null, expected: item?.revision ?? null, values_list: values,
  }));
}
