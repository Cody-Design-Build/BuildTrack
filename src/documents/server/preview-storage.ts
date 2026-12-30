import type { SupabaseClient } from '@supabase/supabase-js';

// Only the preview renderer writes this namespace. Never reuse keys across renders,
// so collecting an old preview cannot invalidate a freshly signed link.
export const previewFolder = (company: string) => company + '/preview-tmp';

export async function collectPreviews(
  files: Pick<ReturnType<SupabaseClient['storage']['from']>, 'list' | 'remove'>,
  company: string,
) {
  const folder = previewFolder(company);
  const { data, error } = await files.list(folder, { limit: 100, sortBy: { column: 'name', order: 'asc' } });
  if (error || !data) return;
  const cutoff = Date.now() - 60 * 60 * 1000;
  const expired = data.flatMap(({ name, created_at }) =>
    /^\d{13}-[a-f0-9]{64}$/.test(name) &&
    Number(name.slice(0, 13)) < cutoff &&
    created_at &&
    Date.parse(created_at) < cutoff
      ? [folder + '/' + name]
      : [],
  );
  if (expired.length) await files.remove(expired);
}
