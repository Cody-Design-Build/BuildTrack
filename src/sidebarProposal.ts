import { parseSurface, type Library, type Surface } from './surface';

type Proposal = { title: string; reply: object; preview?: Surface; saveId?: string };

export function sidebarProposal(items: Library | null, tool: string, args: Record<string, unknown>): Proposal {
  if (!items) throw Error('Sidebar storage unavailable.');
  if (tool === 'sidebar_list') {
    const sidebars = items.map(({ id, revision, versions }) => ({
      id, revision: revision ?? id, name: versions[0].name, canUndo: versions.length > 1,
    }));
    return { title: 'Share personal surface names and IDs with Agent?', reply: { sidebars } };
  }
  const old = items.find(item => item.id === args.id);
  if (tool === 'sidebar_read' && old) {
    return { title: 'Share this definition with Agent?', preview: old.versions[0],
      reply: { id: old.id, revision: old.revision ?? old.id, definition: old.versions[0] } };
  }
  function write(title: string, preview: Surface, saveId: string = crypto.randomUUID()): Proposal {
    return { title, preview, saveId, reply: { approved: true, verifyResult: true, id: saveId } };
  }
  if (tool === 'sidebar_create') return write('Create private surface?', parseSurface(JSON.stringify(args.definition)));
  if (!old || args.revision !== (old.revision ?? old.id)) throw Error('Sidebar missing or changed. Ask Agent to refresh.');
  const [current, previous] = old.versions;
  switch (tool) {
    case 'sidebar_duplicate':
      return write('Duplicate ' + current.name + '?', parseSurface(JSON.stringify({ ...current, name: args.name })));
    case 'sidebar_update':
      return write('Replace ' + current.name + '?', parseSurface(JSON.stringify(args.definition)), old.id);
    case 'sidebar_undo':
      if (!previous) throw Error('No earlier version to restore.');
      return write('Restore previous version of ' + current.name + '?', previous, old.id);
    default: throw Error('Unknown sidebar action.');
  }
}
