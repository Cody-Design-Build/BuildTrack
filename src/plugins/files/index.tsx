import { Folder } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { FilesPage } from './FilesPage';
import { FileSettings } from './FileSettings';

export default definePlugin({
  ...base,
  nav: [{ to: '/files', label: 'Files', icon: Folder, group: 'records', order: 50 }],
  routes: [{ path: '/files', component: FilesPage }],
  settingsPages: [{ id: 'files', label: 'Files', icon: Folder, order: 45, component: FileSettings }],
});
