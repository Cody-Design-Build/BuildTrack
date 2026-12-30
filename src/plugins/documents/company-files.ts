import { z } from 'zod';

const file = z.object({
  id: z.string().startsWith('id:'),
  version: z.number().int().positive(),
  path: z.string().startsWith('/'),
  rev: z.string(),
  size: z.number().nonnegative(),
  modified: z.string(),
  rename: z.object({ name: z.string(), status: z.enum(['queued', 'completed', 'blocked']) }).nullish(),
  job: z.string().optional(),
  autoTags: z.array(z.string()),
  tags: z.array(z.string()),
  links: z.array(z.string()),
});
export type CompanyFile = z.infer<typeof file>;
const page = z.discriminatedUnion('ready', [
  z.object({ ready: z.literal(false), files: z.array(file).max(0) }),
  z.object({
    ready: z.literal(true),
    checked: z.string(),
    canRename: z.boolean().optional(),
    files: z.array(file),
  }),
]);
export const companySearch = z.object({
  query: z.string().max(256).default(''),
  job: z.string().optional(),
  after: z.string().optional(),
});
export const companyEdit = file.pick({ id: true, version: true }).extend({
  tags: z.array(z.string().trim().min(1).max(48)).max(30),
  links: z.array(z.string().min(1).max(200)).max(100),
});
type Invoke = (command: Record<string, unknown>) => Promise<unknown>;
export async function searchCompanyFiles(invoke: Invoke, params: z.input<typeof companySearch>) {
  const data = page.parse(await invoke({ op: 'search', ...companySearch.parse(params) }));
  const files = data.files.slice(0, 30);
  return { ...data, files, next: data.files.length > files.length ? files[files.length - 1]?.id : undefined };
}
export async function editCompanyFile(invoke: Invoke, params: z.input<typeof companyEdit>) {
  return companyEdit.parse(await invoke({ op: 'edit', ...companyEdit.parse(params) }));
}

export const companyRename = file.pick({ id: true, version: true }).extend({
  name: z
    .string()
    .trim()
    .min(1)
    .max(180)
    .regex(/^[^.\\/\x00-\x1f][^\\/\x00-\x1f]*$/),
});
export async function renameCompanyFile(invoke: Invoke, params: z.input<typeof companyRename>) {
  return z
    .object({ status: z.literal('queued'), name: z.string() })
    .parse(await invoke({ op: 'rename', ...companyRename.parse(params) }));
}
