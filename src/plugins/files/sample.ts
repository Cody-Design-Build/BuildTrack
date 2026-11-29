// Starter tags, which every company gets when its data has none yet (like the default cost codes).
// The sample data stores no files (a stored file needs its bytes), so there are no sample tagged
// or linked files: tag a file once one is attached.
import type { FileTag, FilesDb } from './types';

const TAGS: FileTag[] = [
  { id: 'tag-plans', name: 'Plans', color: 'blue', description: 'Drawings and plan sets: architectural, structural and engineering, any revision.' },
  { id: 'tag-permit', name: 'Permit', color: 'amber', description: 'Permit applications, issued permits, inspection cards and correspondence with the building department.' },
  { id: 'tag-contract', name: 'Contract', color: 'purple', description: 'Signed agreements: customer contracts, subcontracts and change orders.' },
  { id: 'tag-insurance', name: 'Insurance', color: 'teal', description: "Certificates of insurance and endorsements, usually a vendor's." },
  { id: 'tag-photo', name: 'Photo', color: 'green', description: 'Site photos: progress, conditions before work, and problems found.' },
];

export const sampleFiles = (): Pick<FilesDb, 'fileTags'> => ({ fileTags: TAGS });
