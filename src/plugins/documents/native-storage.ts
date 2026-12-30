import { z } from 'zod';
import { cloud, currentCompany } from '../../cloud';
import { MAX_FILE_BYTES } from '../../files';

const identity = z.object({ id: z.string().uuid(), revision: z.number().int().positive() });
const details = identity.extend({
  name: z.string(),
  parent: z.string().uuid().nullable(),
  changed: z.string(),
  trash: z.boolean(),
});
const entries = z.array(
  z.discriminatedUnion('kind', [
    details.extend({ kind: z.literal('folder'), bytes: z.null() }),
    details.extend({ kind: z.literal('file'), bytes: z.number().positive() }),
  ]),
);
export type NativeEntry = z.infer<typeof entries>[number];
type Identity = z.infer<typeof identity>;
type Command =
  | { op: 'status' | 'list' }
  | { op: 'folder' | 'reserve'; name: string; parent: string | null }
  | ({ op: 'trash' | 'restore' | 'finish' | 'cancel' } & Identity)
  | ({ op: 'move'; parent: string | null } & Identity)
  | ({ op: 'rename'; name: string } & Identity);

export function nativeStorage(pilot: boolean) {
  const company = currentCompany();
  const bucket = cloud?.storage?.from('native-files');
  function check() {
    if (!company || currentCompany() !== company) throw Error('Workspace changed. Reload Files.');
  }
  async function invoke(command: Command) {
    check();
    if (!cloud) throw Error('Sign in to use server storage.');
    const { data, error } = await cloud.rpc('native_files', {
      company,
      command: { ...command, scope: pilot ? 'pilot' : 'team' },
    });
    check();
    if (error)
      throw Error(error.code === 'P0001' ? error.message : 'Storage unavailable. Refresh and check access.');
    const result: unknown = data;
    return result;
  }
  async function upload(parent: string | null, file: File) {
    if (!file.size || file.size > MAX_FILE_BYTES) throw Error('Choose a nonempty file up to 25 MiB.');
    if (!bucket) throw Error('Missing storage.');
    const entry = identity.parse(await invoke({ op: 'reserve', name: file.name, parent }));
    try {
      check();
      const result = await bucket.upload(company + '/' + entry.id, file, {
        upsert: false,
        contentType: 'application/octet-stream',
      });
      if (result.error) throw result.error;
    } catch {
      await invoke({ op: 'cancel', ...entry }).catch(() => {});
      throw Error('Upload interrupted. Refresh and check before trying again.');
    }
    try {
      await invoke({ op: 'finish', ...entry });
    } catch {
      throw Error('Could not confirm upload. Refresh and check before trying again.');
    }
  }
  async function download(id: string) {
    check();
    const result = await bucket?.download(company + '/' + id);
    check();
    if (!result?.data || result.error) throw Error('File unavailable. Refresh and check access.');
    return result.data;
  }
  return {
    enabled: async () => (await invoke({ op: 'status' })) === true,
    list: async () => entries.parse(await invoke({ op: 'list' })),
    change: invoke,
    upload,
    download,
  };
}
export type NativeStorage = ReturnType<typeof nativeStorage>;

export function saveDownload(blob: Blob, name: string) {
  const anchor = document.createElement('a');
  anchor.href = URL.createObjectURL(blob.slice(0, blob.size, 'application/octet-stream'));
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 60000);
}
