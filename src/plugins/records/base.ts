import { definePluginBase } from '../sdk';

export default definePluginBase({
  id: 'buildtrack.records',
  name: 'Records',
  description: 'Money overview, the catalog and reports.',
  core: true,
  collections: ['activity'],
});
