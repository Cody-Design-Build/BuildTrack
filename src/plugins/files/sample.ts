// Starter tags and a starter job folder template, which every company gets when its data has none
// yet (like the default cost codes); both are the company's to change in Settings → Files. The
// sample data stores no files (a stored file needs its bytes), so there are no sample tagged or
// linked files, and no job folders (there is no Dropbox in the sample data).
import type { FileTag, FilesDb, FolderTemplate } from './types';

const TAGS: FileTag[] = [
  { id: 'tag-plans', name: 'Plans', color: 'blue', description: 'Drawings and plan sets: architectural, structural and engineering, any revision.' },
  { id: 'tag-permit', name: 'Permit', color: 'amber', description: 'Permit applications, issued permits, inspection cards and correspondence with the building department.' },
  { id: 'tag-contract', name: 'Contract', color: 'purple', description: 'Signed agreements: customer contracts, subcontracts and change orders.' },
  { id: 'tag-insurance', name: 'Insurance', color: 'teal', description: "Certificates of insurance and endorsements, usually a vendor's." },
  { id: 'tag-photo', name: 'Photo', color: 'green', description: 'Site photos: progress, conditions before work, and problems found.' },
];

const JOB_FOLDERS: FolderTemplate = {
  id: 'jobs',
  name: '{address}',
  subfolders: [
    { id: 'plans', name: 'Plans', holds: 'Drawings and plan sets, every revision.' },
    { id: 'photos', name: 'Photos', holds: 'Site photos: before work, progress and problems found.' },
    { id: 'contracts', name: 'Contracts', holds: 'Signed contracts, subcontracts and change orders.' },
    { id: 'invoices', name: 'Invoices', holds: "Bills from vendors and the company's invoices to the customer." },
    { id: 'bids', name: 'Bids', holds: 'Bid packages sent and the quotes that came back.' },
  ],
  uploads: { bills: 'invoices', bidPackages: 'bids', bids: 'bids' },
};

/** Where the starter template sends each kind of attachment: also what a template saved before `uploads` existed is read as. */
export const STARTER_UPLOADS: Readonly<Record<string, string>> = JOB_FOLDERS.uploads!;

export const sampleFiles = (): Pick<FilesDb, 'fileTags' | 'folderTemplates'> => ({ fileTags: TAGS, folderTemplates: [JOB_FOLDERS] });
