import { FileText } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { TemplateSettings } from './TemplateSettings';
import { DownloadPdf } from './DownloadPdf';

export default definePlugin({
  ...base,
  recordActions: [{ id: 'download-pdf', order: 10, component: DownloadPdf }],
  settingsPages: [{ id: 'document-templates', label: 'Document templates', icon: FileText, order: 35, component: TemplateSettings }],
});
