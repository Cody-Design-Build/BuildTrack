import { lazy, Suspense } from 'react';
import { FileText } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { TemplateSettings } from './TemplateSettings';
import { DownloadPdf } from './DownloadPdf';
import type { Job } from '../../data';

// Packages load when someone opens them: the page draws pages (micromark), and the list brings the package rules.
const PackagePage = lazy(() => import('./PackagePage'));
const PackageList = lazy(() => import('./PackageList').then((m) => ({ default: m.PackageList })));
const loading = <p className="px-6 text-sm text-muted-foreground" role="status">Loading…</p>;

export default definePlugin({
  ...base,
  routes: [{ path: '/packages/:id', component: () => <Suspense fallback={loading}><PackagePage /></Suspense> }],
  documentViews: [{ id: 'packages', label: 'Packages', order: 10, component: ({ job }: { job?: Job }) => <Suspense fallback={loading}><PackageList job={job} /></Suspense> }],
  recordActions: [{ id: 'download-pdf', order: 10, component: DownloadPdf }],
  settingsPages: [{ id: 'document-templates', label: 'Document templates', icon: FileText, order: 35, component: TemplateSettings }],
});
