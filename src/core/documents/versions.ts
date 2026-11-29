// A version of the document templates as agents name it (src/plugins/documents/bundle-tools.ts):
// its number or id, "active" or "standard". The PDF function finds it (src/documents/server/).
import type { BundleDb, BundleVersion } from './bundle';

export type VersionName = string | number;

export function findVersion(db: Pick<BundleDb, 'documentBundles' | 'documentBundle'>, name: VersionName = 'active'): BundleVersion | 'standard' {
  const said = String(name).trim().toLowerCase();
  if (said === 'standard') return 'standard';
  const versions = db.documentBundles ?? [];
  if (said === 'active') return versions.find((v) => v.id === db.documentBundle) ?? 'standard';
  const v = versions.find((x) => x.id === String(name) || String(x.number) === said.replace(/^v(ersion)?\s*/, ''));
  if (!v) throw new Error(`No version "${name}". Versions: ${versions.map((x) => x.number).join(', ') || 'none'}, or "standard".`);
  return v;
}
