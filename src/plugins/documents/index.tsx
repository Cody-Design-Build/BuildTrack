import { lazy, Suspense } from 'react';
import { FolderOpen } from 'lucide-react';
import { FileText } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { TemplateSettings } from './TemplateSettings';
import { DownloadPdf } from './DownloadPdf';
import { DocumentWorkspace } from './DocumentWorkspace';
import { SentIn } from './SentIn';
import type { Job } from '../../data';

// Keep packet lists available across releases. Keep the
// full packet editor and Documents hub lazy, including their Markdown renderer.
import { JobPackages, PackageList, RecordPackages } from './PackageList';
const DocumentsPage = lazy(() => import('./DocumentsPage').then((m) => ({ default: m.DocumentsPage })));
const JobDocuments = lazy(() => import('./DocumentsPage').then((m) => ({ default: m.JobDocuments })));
const AttachedFilesLedger = lazy(() => import('./DocumentsPage').then((m) => ({ default: m.AttachedFilesLedger })));
const PackagePage = lazy(() => import('./PackagePage'));
const loading = <p className="px-6 text-sm text-muted-foreground" role="status">Loading…</p>;

const Files = lazy(() => import('./Files'));

export default definePlugin({
  ...base,
  nav: [{ to: '/files', label: 'Files', icon: FolderOpen, group: 'operations', order: 55 }],
  routes: [
    { path: '/documents', component: () => <Suspense fallback={loading}><DocumentsPage /></Suspense> },
    { path: '/files', component: () => <Suspense fallback={loading}><Files /></Suspense> },
    { path: '/packages/:id', component: () => <Suspense fallback={loading}><PackagePage /></Suspense> },
  ],
  jobTabs: [
    { id: 'documents', label: 'All documents', order: 85, component: ({ job }: { job: Job }) => <Suspense fallback={loading}><JobDocuments job={job} /></Suspense> },
    { id: 'packets', label: 'Packets', order: 86, component: JobPackages },
    { id: 'attached', label: 'Signed & attached', order: 87, component: ({ job }) => <Suspense fallback={loading}><AttachedFilesLedger job={job} /></Suspense> },
  ],

  moneyTabs: [
    { id: 'packages', label: 'Packets', flow: 'in', order: 35, component: PackageList },
    { id: 'attached', label: 'Files', flow: 'in', order: 38, component: () => <Suspense fallback={loading}><div className="b-wrap"><AttachedFilesLedger /></div></Suspense> },
  ],
  recordActions: [{ id: 'download-pdf', order: 10, component: DownloadPdf }],
  documentWorkspace: [{ id: 'document-workspace', order: 10, component: DocumentWorkspace }],
  recordSections: [
    { id: 'sent-in', order: 4, component: SentIn },
    { id: 'packages', order: 20, component: RecordPackages },
  ],
  settingsPages: [{ id: 'document-templates', label: 'Document templates', icon: FileText, order: 35, component: TemplateSettings }],
});
