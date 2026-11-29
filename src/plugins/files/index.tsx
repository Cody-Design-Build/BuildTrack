import { Folder } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { FilesPage } from './FilesPage';

export default definePlugin({
  ...base,
  nav: [{ to: '/files', label: 'Files', icon: Folder, group: 'records', order: 50 }],
  routes: [{ path: '/files', component: FilesPage }],
});
