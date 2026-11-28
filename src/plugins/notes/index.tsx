import { definePlugin } from '../sdk';
import base from './base';
import { DocLog, JobLog, PartyLog } from './Log';

export default definePlugin({
  ...base,
  recordSections: [{ id: 'log', order: 10, component: DocLog }],
  jobTabs: [{ id: 'log', label: 'Log', order: 5, component: JobLog }],
  partySections: [{ id: 'log', order: 20, component: PartyLog }],
});
