// Document templates' core records (see src/core/areas.ts): a company's versions of its document
// templates and their files (./bundle.ts). Core's, because documents on screen, in print and in the
// server's PDFs all draw with the active one.
import type { CoreArea } from '../areas';
import { META } from '../../records';
import type { BundleVersion } from './bundle';
import { sampleBundles } from './sample';

export const documentBundlesArea: CoreArea = {
  id: 'core.document-bundles',
  sample: sampleBundles,
  // the images and fonts versions keep in the files bucket
  filesInUse: (db) => (db.bundleFiles ?? []).flatMap((f) => (f.file ? [f.file.fileId] : [])),
  describe: (e, db) => {
    if (e.collection === META && e.recordId === 'documentBundle') {
      if (e.op === 'delete' || !e.after) return 'Went back to the Standard document templates';
      const number = db.documentBundles.find((v) => v.id === e.after)?.number;
      return `Activated document templates${number ? ` version ${number}` : ''}`;
    }
    if (e.collection === 'documentBundles' && e.op === 'insert') return `Uploaded document templates version ${(e.after as BundleVersion).number}`;
    return undefined;
  },
};
