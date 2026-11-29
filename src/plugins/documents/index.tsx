import { FileText } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { TemplateSettings } from './TemplateSettings';

export default definePlugin({
  ...base,
  settingsPages: [{ id: 'document-templates', label: 'Document templates', icon: FileText, order: 35, component: TemplateSettings }],
});
