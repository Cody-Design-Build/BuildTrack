import { lazy, Suspense } from 'react';
import { Navigate } from 'react-router-dom';
import { FileText } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { TemplateSettings } from './TemplateSettings';
import { DownloadPdf } from './DownloadPdf';
import { DocumentWorkspace } from './DocumentWorkspace';
import { SentIn } from './SentIn';
import type { Job } from '../../data';

// Packets and the Documents hub load when someone opens them: the packet page draws pages
// (micromark), and the lists bring the packet rules.
const DocumentsPage = lazy(() => import('./DocumentsPage').then((m) => ({ default: m.DocumentsPage })));
const JobDocuments = lazy(() => import('./DocumentsPage').then((m) => ({ default: m.JobDocuments })));
const AttachedFilesLedger = lazy(() => import('./DocumentsPage').then((m) => ({ default: m.AttachedFilesLedger })));
const PackagePage = lazy(() => import('./PackagePage'));
const PackageList = lazy(() => import('./PackageList').then((m) => ({ default: m.PackageList })));
const JobPackages = lazy(() => import('./PackageList').then((m) => ({ default: m.JobPackages })));
const RecordPackages = lazy(() => import('./PackageList').then((m) => ({ default: m.RecordPackages })));
const loading = <p className="px-6 text-sm text-muted-foreground" role="status">Loading…</p>;

const LegacyFilesRedirect = () => <Navigate to="/documents?view=attached" replace />;

export default definePlugin({
  ...base,
  routes: [
    { path: '/documents', component: () => <Suspense fallback={loading}><DocumentsPage /></Suspense> },
    { path: '/files', component: LegacyFilesRedirect },
    { path: '/packages/:id', component: () => <Suspense fallback={loading}><PackagePage /></Suspense> },
  ],
  jobTabs: [{ id: 'documents', label: 'Documents', order: 85, component: ({ job }: { job: Job }) => <Suspense fallback={loading}><JobDocuments job={job} /></Suspense> }],
  jobBilling: [{ id: 'packages', order: 30, component: ({ job }: { job: Job }) => <Suspense fallback={loading}><JobPackages job={job} /></Suspense> }],
  moneyTabs: [
    { id: 'packages', label: 'Packets', flow: 'in', order: 35, component: () => <Suspense fallback={loading}><PackageList /></Suspense> },
    { id: 'attached', label: 'Files', flow: 'in', order: 38, component: () => <Suspense fallback={loading}><div className="b-wrap"><AttachedFilesLedger /></div></Suspense> },
  ],
  recordActions: [{ id: 'download-pdf', order: 10, component: DownloadPdf }],
  documentWorkspace: [{ id: 'document-workspace', order: 10, component: DocumentWorkspace }],
  recordSections: [
    { id: 'sent-in', order: 4, component: SentIn },
    { id: 'packages', order: 20, component: ({ collection, id }: { collection: string; id: string }) => <Suspense fallback={null}><RecordPackages collection={collection} id={id} /></Suspense> },
  ],
  settingsPages: [{ id: 'document-templates', label: 'Document templates', icon: FileText, order: 35, component: TemplateSettings }],
});
