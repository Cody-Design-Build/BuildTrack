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
  collections: ['fileTags', 'fileTaggings', 'fileLinks', 'fileRefs', 'recordFolders', 'folderTemplates', 'folderIgnores'],
  collectionNotes: [
    { key: 'fileTags', label: 'file tags', what: "The company's tags for files: name, colour and what each is for" },
    { key: 'fileTaggings', label: 'tags on files', one: 'tag on a file', what: 'Each tag on each file', after: 'fileTags' },
    { key: 'fileLinks', label: 'file links', what: 'Each link from a file to a job, person, company or document', after: 'fileTaggings' },
    { key: 'fileRefs', label: 'outside file details', what: 'The last-known name, folder, size and date of files kept outside BuildTrack, such as in Dropbox', after: 'fileLinks' },
    { key: 'folderTemplates', label: 'folder templates', what: "How a job's Dropbox folder is named, and the subfolders made inside it", after: 'fileRefs' },
    { key: 'recordFolders', label: 'job folders', what: "Each job's Dropbox folder and its subfolders, by Dropbox id", after: 'folderTemplates' },
    { key: 'folderIgnores', label: 'ignored folder check findings', one: 'ignored folder check finding', what: "What the job folder check was told to leave as it is, such as a loose file or a job that doesn't need a folder", after: 'recordFolders' },
  ],
  removeParty: (d, id) => unlinkParty(d, id),
});
