import { lazy, Suspense } from 'react';
import { FileText } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { TemplateSettings } from './TemplateSettings';
import { DownloadPdf } from './DownloadPdf';
import { SentIn } from './SentIn';
import type { Job } from '../../data';

// Packages load when someone opens them: the page draws pages (micromark), and the list brings the package rules.
const PackagePage = lazy(() => import('./PackagePage'));
const PackageList = lazy(() => import('./PackageList').then((m) => ({ default: m.PackageList })));
const JobPackages = lazy(() => import('./PackageList').then((m) => ({ default: m.JobPackages })));
const RecordPackages = lazy(() => import('./PackageList').then((m) => ({ default: m.RecordPackages })));
const loading = <p className="px-6 text-sm text-muted-foreground" role="status">Loading…</p>;

export default definePlugin({
  ...base,
  routes: [{ path: '/packages/:id', component: () => <Suspense fallback={loading}><PackagePage /></Suspense> }],
  jobBilling: [{ id: 'packages', order: 30, component: ({ job }: { job: Job }) => <Suspense fallback={loading}><JobPackages job={job} /></Suspense> }],
  moneyTabs: [{ id: 'packages', label: 'Packages', flow: 'in', order: 35, component: () => <Suspense fallback={loading}><PackageList /></Suspense> }],
  recordActions: [{ id: 'download-pdf', order: 10, component: DownloadPdf }],
  recordSections: [
    { id: 'sent-in', order: 4, component: SentIn },
    { id: 'packages', order: 20, component: ({ collection, id }: { collection: string; id: string }) => <Suspense fallback={null}><RecordPackages collection={collection} id={id} /></Suspense> },
  ],
  settingsPages: [{ id: 'document-templates', label: 'Document templates', icon: FileText, order: 35, component: TemplateSettings }],
});
