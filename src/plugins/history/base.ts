import { definePluginBase } from '../sdk';

// The History panel on every record's page, and agents' history tools. History's data and rules
// are core (src/core/history/); this plugin is its screens and tools, so it's always on.
export default definePluginBase({
  id: 'buildtrack.history',
  name: 'History',
  description: 'Every change to a record: what it did, who made it, in the app or through an agent, and when.',
  core: true,
});
