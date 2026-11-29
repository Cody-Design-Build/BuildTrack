import { definePluginBase } from '../sdk';

// The screens for documents: Download PDF on a document's page and Settings → Document templates
// (the kit, uploading a company's own design, previewing and activating it), more later. Drawing
// documents is the library in src/documents/ and the bundles are core's (src/core/documents/
// bundle.ts); this plugin is how people reach them, so it's always on.
export default definePluginBase({
  id: 'buildtrack.documents',
  name: 'Documents',
  description: "Download any document as a PDF, alone or as a package from a layout (Proposal + contract), and design how documents look: download the templates as a kit, upload your own design, preview it on your documents and activate it.",
  core: true,
});
