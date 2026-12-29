import { z } from 'zod';
import { recordCatalog } from './rows';
import { relate, related } from '../../relations';
import { defineTool, type AgentContext, type PluginTools } from '../../agent/sdk';
import base from './base';
const endpoint = z.object({ collection: z.string().min(1), id: z.string().min(1) });
async function ownerCatalog({ db, plugins, rpc, user }: AgentContext) {
  const team = await rpc<{ email: string; role: string; pending: boolean }[]>('company_team');
  if (!team.some((m) => !m.pending && m.role === 'owner' && m.email.toLowerCase() === user.email.toLowerCase()))
    throw Error('Record linking requires a company owner.');
  return recordCatalog(db, plugins);
}
export default {
  plugin: base.id,
  tools: [
    defineTool({
      name: 'related_records',
      title: 'Related records',
      description: 'List visible informal links in either direction. Company owner only.',
      input: z.object({ record: endpoint }),
      run: async (c, { record }) => ({ records: related(c.db, await ownerCatalog(c), record) }),
    }),
    defineTool({
      name: 'link_records',
      title: 'Link or unlink records',
      writes: true,
      description: 'Add or remove a shared informal relationship. This does not change roles or financial assignments. Company owner only.',
      input: z.object({ from: endpoint, to: endpoint, remove: z.boolean().default(false) }),
      run: async (c, { from, to, remove }) => {
        const next = relate(c.db, await ownerCatalog(c), from, to, remove);
        if (next !== c.db) await c.save(next, { description: remove ? 'Unlink records' : 'Link records' });
        return { changed: next !== c.db };
      },
    }),
  ],
} satisfies PluginTools;
