import { definePluginBase } from '../sdk';

// The screens for documents: Settings → Document templates now, more later. Drawing documents is
// the library in src/documents/; this plugin is how people reach it, so it's always on.
export default definePluginBase({
  id: 'buildtrack.documents',
  name: 'Documents',
  description: 'How documents look: download the document templates as a kit with a guide, samples and a preview page.',
  core: true,
});
