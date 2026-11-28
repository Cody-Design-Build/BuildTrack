import { definePluginBase } from '../sdk';
import { sampleSchedule } from './sample';

export default definePluginBase({
  id: 'buildtrack.schedule',
  name: 'Schedule',
  description: 'Who is working where and when, as a Gantt chart or a list.',
  sample: sampleSchedule,
  collections: ['scheduleEntries'],
});
