import { definePluginBase } from '../sdk';

// The Files page: every file BuildTrack stores, under the record that holds it. The records'
// own plugins say which files they hold (the fileUses/v1 contract); this one reads no list.
export default definePluginBase({
  id: 'buildtrack.files',
  name: 'Files',
  description: 'One place for every stored file: bill and bid package attachments, bid quotes and signed proposals, each under the record it belongs to.',
  role: { id: 'files', label: 'Files' },
});
