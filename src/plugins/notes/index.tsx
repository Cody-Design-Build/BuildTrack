import { definePlugin } from '../sdk';
import { JobAbout, PartyAbout, RecordAbout } from './About';
import base from './base';
import { DocLog, JobLog, PartyLog } from './Log';

export default definePlugin({
  ...base,
  recordSections: [
    { id: 'about', order: 1, component: RecordAbout },
    { id: 'log', order: 10, component: DocLog },
  ],
  jobTabs: [{ id: 'log', label: 'Log', order: 5, component: JobLog }],
  jobOverview: [{ id: 'about', order: 0, component: JobAbout }],
  partySections: [{ id: 'about', order: 19, component: PartyAbout }, { id: 'log', order: 20, component: PartyLog }],
});
