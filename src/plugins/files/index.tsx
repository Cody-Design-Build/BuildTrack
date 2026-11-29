import { Folder } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { FilesPage } from './FilesPage';
import { FileSettings } from './FileSettings';
import { DocFiles, JobFiles, PartyFiles } from './RecordFiles';

export default definePlugin({
  ...base,
  nav: [{ to: '/files', label: 'Files', icon: Folder, group: 'records', order: 50 }],
  routes: [{ path: '/files', component: FilesPage }],
  jobTabs: [{ id: 'files', label: 'Files', order: 95, component: JobFiles }],
  partySections: [{ id: 'files', order: 5, component: PartyFiles }],
  recordSections: [{ id: 'files', order: 5, component: DocFiles }],
  settingsPages: [{ id: 'files', label: 'Files', icon: Folder, order: 45, component: FileSettings }],
});
