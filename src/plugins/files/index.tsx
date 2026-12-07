import { Folder } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { FilesPage } from './FilesPage';
import { LocalFilesPage } from './LocalFilesPage';
import { FileSettings } from './FileSettings';
import { DocFiles, JobFiles, PartyFiles } from './RecordFiles';

export default definePlugin({
  ...base,
  nav: [{ to: '/files', label: 'Files', icon: Folder, group: 'records', order: 30 }],
  routes: [
    { path: '/files', component: FilesPage },
    { path: '/local-files', component: LocalFilesPage },
  ],
  jobTabs: [{ id: 'files', label: 'Files', order: 95, component: JobFiles }],
  partySections: [{ id: 'files', order: 5, component: PartyFiles }],
  recordSections: [{ id: 'files', order: 5, component: DocFiles }],
  settingsPages: [{ id: 'files', label: 'Files', icon: Folder, order: 45, component: FileSettings }],
});
