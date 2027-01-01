import { projectManagerSurface } from './projectManagerSurface';
import { parseSurface, type Library, type Surface } from './surface';

type Proposal = { title: string; reply: object; preview?: Surface; saveId?: string; pageId?: string };

export function sidebarProposal(items: Library | null, tool: string, args: Record<string, unknown>): Proposal {
  if (!items) throw Error('Sidebar storage unavailable.');
  if (tool === 'sidebar_list') {
    const sidebars = items.map(({ id, revision, versions }) => ({
      id, revision: revision ?? id, name: versions[0].name, canUndo: versions.length > 1,
    }));
    return { title: 'Share personal surface names and IDs with Agent?', reply: { sidebars } };
  }
  const old = items.find(item => item.id === args.id);
  if (tool === 'sidebar_read' && old && 'pageId' in args) {
    const page = old.versions[0].pages.find(p => p.id === args.pageId);
    if (!page) throw Error('View unavailable.');
    return { title: 'Share this view with Agent?', reply: { id: old.id, revision: old.revision ?? old.id, page } };
  }
  if (tool === 'sidebar_read' && old) {
    return { title: 'Share this definition with Agent?', preview: old.versions[0],
      reply: { id: old.id, revision: old.revision ?? old.id, definition: old.versions[0] } };
  }
  function write(title: string, preview: Surface, saveId: string = crypto.randomUUID()): Proposal {
    return { title, preview, saveId, reply: { approved: true, verifyResult: true, id: saveId } };
  }
  if (tool === 'sidebar_create') {
    let definition = args.definition;
    if ('preset' in args) {
      if (args.preset !== 'project-manager' || typeof args.name !== 'string' || Object.keys(args).length !== 2)
        throw Error('Use a supported preset and name or provide a complete definition.');
      definition = projectManagerSurface(args.name);
    }
    if (!definition) throw Error('Missing surface definition.');
    return write('Create private surface?', parseSurface(JSON.stringify(definition)));
  }
  if (!old || args.revision !== (old.revision ?? old.id)) throw Error('Sidebar missing or changed. Ask Agent to refresh.');
  const [current, previous] = old.versions;
  switch (tool) {
    case 'sidebar_duplicate':
      return write('Duplicate ' + current.name + '?', parseSurface(JSON.stringify({ ...current, name: args.name })));
    case 'sidebar_update':
      if ('pageId' in args || 'page' in args) {
        const original = current.pages.find(p => p.id === args.pageId);
        if (!original || 'definition' in args || !args.page || typeof args.page !== 'object' ||
          !('id' in args.page) || args.page.id !== original.id) throw Error('Keep the selected view ID.');
        const preview = parseSurface(JSON.stringify({
          ...current, pages: current.pages.map(p => p === original ? args.page : p),
        }));
        return { ...write('Update personal view ' + original.title + '?', preview, old.id), pageId: original.id };
      }
      return write('Replace ' + current.name + '?', parseSurface(JSON.stringify(args.definition)), old.id);
    case 'sidebar_undo':
      if (!previous) throw Error('No earlier version to restore.');
      return write('Restore previous version of ' + current.name + '?', previous, old.id);
    default: throw Error('Unknown sidebar action.');
  }
}
