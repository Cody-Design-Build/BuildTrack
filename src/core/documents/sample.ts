// The sample data's one version of document templates: Standard with the company's name, the
// document's heading, its rules and the grand total in a colour of its own. Not active, so the
// sample documents look as Standard does until someone activates it, and Settings → Document
// templates has a version to preview. Text only (its fonts are Standard's Inter, by hash), so it
// needs nothing in the files bucket. Skipped when the sample team isn't there, so a company's own
// data gets no versions.
import type { Db } from '../../data';
import { STANDARD } from '../../documents/standard';
import { bundleFiles as kitTextFiles, fontFiles, KIT } from '../../documents/kit/layout';
import type { BundleFile, BundleVersion } from './bundle';
import { bundleVersionId } from './ids';
import { STANDARD_FONT_FILES } from './fonts';
import { sha256 } from './sha256';

/** Added to Standard's stylesheet: the sample look. */
export const SAMPLE_LOOK = `
/* The sample look: Acme's blue for the name, the heading, the rules and the grand total. */
.bd-company, .bd-kind { color: #1d4f91; }
.bd-head { border-bottom: 3px solid #1d4f91; padding-bottom: 14px; }
.bd-lines thead th { color: #1d4f91; border-bottom-color: #1d4f91; }
.bd-grand th, .bd-grand td { color: #1d4f91; }
`;

export function sampleBundles(db: Pick<Db, 'team'>): Pick<Db, 'documentBundles' | 'bundleFiles'> {
  if (!db.team.some((t) => t.id === 'u1')) return { documentBundles: [], bundleFiles: [] };
  const text = kitTextFiles(STANDARD);
  text[KIT.css] += SAMPLE_LOOK;
  const fontIds = Object.fromEntries(Object.entries(STANDARD_FONT_FILES).map(([id, f]) => [f.name, id]));
  const files: Record<string, string> = {};
  const records: BundleFile[] = [];
  for (const [path, content] of Object.entries(text)) {
    const id = sha256(content);
    files[path] = id;
    records.push({ id, text: content });
  }
  for (const name of fontFiles(STANDARD)) files[`${KIT.assets}${name}`] = fontIds[name];
  const version: BundleVersion = { id: bundleVersionId(files), number: 1, note: 'Sample look: the company name, headings and grand total in blue', files, problems: [], created: '2026-11-20T10:00:00', createdBy: 'u1' };
  return { documentBundles: [version], bundleFiles: records };
}
