import { definePluginBase } from '../sdk';
import { unlinkParty } from './files';
import { sampleFiles } from './sample';
import type { FilesDb } from './types';

// The Files page: every stored file, under the record that holds it, with the company's tags and
// links to any record. The records' own plugins say which files they hold (the fileUses/v1
// contract); this one reads no other plugin's list.
export default definePluginBase<FilesDb>({
  id: 'buildtrack.files',
  name: 'Files',
  description: 'One place for every stored file: bill and bid package attachments, bid quotes and signed proposals, each under the record it belongs to, with your own tags and links to any job, person, company or document.',
  role: { id: 'files', label: 'Files' },
  sample: sampleFiles,
  collections: ['fileRefs', 'fileLinks', 'fileTags'],
  collectionNotes: [
    { key: 'fileTags', label: 'file tags', what: "The company's tags for files: name, colour and what each is for" },
    { key: 'fileRefs', label: 'tagged files', what: 'Each file with tags or links: its name, size and date, and its tags', after: 'fileTags' },
    { key: 'fileLinks', label: 'file links', what: 'Each link from a file to a job, person, company or document', after: 'fileRefs' },
  ],
  removeParty: (d, id) => unlinkParty(d, id),
});
