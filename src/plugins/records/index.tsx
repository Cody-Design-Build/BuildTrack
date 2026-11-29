import { Book, ChartPie, FileText } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { Placeholder } from '../../components/Placeholder';
import { Documents, JobDocuments } from './Documents';
import { Reports } from './Reports';

export default definePlugin({
  ...base,
  nav: [
    { to: '/documents', label: 'Documents', icon: FileText, group: 'records', order: 10 },
    { to: '/catalog', label: 'Catalog', icon: Book, group: 'records', order: 40 },
    { to: '/reports', label: 'Reports', icon: ChartPie, group: 'insights', order: 10 },
  ],
  routes: [
    { path: '/documents', component: Documents },
    { path: '/reports', component: Reports },
    { path: '/catalog', component: () => <Placeholder title="Catalog" text="Your saved cost items and assemblies will live here." /> },
  ],
  jobTabs: [{ id: 'documents', label: 'Documents', order: 90, component: JobDocuments }],
});
