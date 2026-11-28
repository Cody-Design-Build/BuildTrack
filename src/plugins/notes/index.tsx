import { definePlugin } from '../sdk';
import base from './base';
import { JobLog, PartyLog } from './Log';

export default definePlugin({
  ...base,
  jobTabs: [{ id: 'log', label: 'Log', order: 5, component: JobLog }],
  partySections: [{ id: 'log', order: 20, component: PartyLog }],
});
