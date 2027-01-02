import { meOf } from '../model';
// Settings as agent tools: the company's details, which plugins are on, the company theme and the
// team. The same rules as Settings in the app; team changes go through the database functions,
// which only let owners and admins invite or change roles.
import { z } from 'zod';
import type { PluginChoices } from '../data';
import { planCostCodeSync } from '../core/money-in/cost-codes';
import { activeOf, chosenFor, normalizeChoices } from '../plugins/activation';
import { constructionERP, inConstructionERP } from '../plugins/modules';
import { PLUGIN_BASES } from '../plugins/bases';
import { THEME_PACKS } from '../theming/packs';
import { STARTER_THEMES } from '../theming/starters';
import type { Look } from '../theming/types';
import { defineTool, type AgentContext, type AgentTool } from './sdk';

type TeamEntry = { user_id: string | null; email: string; role: 'owner' | 'admin' | 'member'; since: string; pending: boolean; expires_at: string | null };

const plugin = (id: string) => {
  const p = PLUGIN_BASES.find((x) => x.id === id);
  if (!p) throw new Error(`No plugin "${id}". get_settings lists them.`);
  return p;
};

const themes = () => THEME_PACKS.flatMap((pack) => pack.themes).map((t) => ({ id: t.id, name: t.name, style: t.style, note: t.note }));
const starterThemes = () => STARTER_THEMES.map((s) => ({ id: s.id, name: s.name, note: s.note, look: s.look }));

function pluginStates(ctx: Pick<AgentContext, 'db'>) {
  const choices = normalizeChoices(ctx.db.plugins);
  const on = new Set(activeOf(PLUGIN_BASES, choices).map((p) => p.id));
  return PLUGIN_BASES.map((p) => ({
    id: p.id, name: p.name, description: p.description, on: on.has(p.id),
    switchedOn: p.core || !choices.off.includes(p.id),
    alwaysOn: !!p.core,
    module: inConstructionERP(p.id) ? constructionERP.name : p.core ? 'Platform' : p.name,
    needs: p.requires ?? [],
    role: p.role ? { id: p.role.id, label: p.role.label, chosen: chosenFor(p.role.id, PLUGIN_BASES, choices)?.id === p.id } : undefined,
  }));
}

/** Plugins that would stop working if `id` were off (directly or through another). */
function dependentsOf(id: string, choices: PluginChoices) {
  const before = new Set(activeOf(PLUGIN_BASES, choices).map((p) => p.id));
  const after = new Set(activeOf(PLUGIN_BASES, { ...choices, off: [...choices.off, id] }).map((p) => p.id));
  return PLUGIN_BASES.filter((p) => p.id !== id && before.has(p.id) && !after.has(p.id)).map((p) => p.name);
}

export function settingsTools(): AgentTool[] {
  return [
    defineTool({
      name: 'list_backup_checkpoints',
      title: 'List backup checkpoints',
      description: 'List checkpoint names, notes, dates and counts for company owners and admins. No snapshot contents or restore operations.',
      input: z.object({}),
      run: async (ctx) => {
        const team = await ctx.rpc<TeamEntry[]>('company_team');
        if (!team.some((m) => !m.pending && m.email.toLowerCase() === ctx.user.email.toLowerCase() && ['owner', 'admin'].includes(m.role)))
          throw new Error('Owner or admin required.');
        return ctx.db.backupCheckpoints.map(({ file, ...metadata }) => metadata);
      },
    }),
    defineTool({
      name: 'get_my_preferences',
      title: 'Read personal appearance',
      description: 'Read the signed-in member’s appearance settings and saved presets.',
      input: z.object({}),
      run: ({ db }) => {
        const me = meOf(db);
        if (!me) throw new Error('No matching team member.');
        return { preferences: db.preferences.find((p) => p.id === me.id) ?? null };
      },
    }),
    defineTool({
      name: 'update_my_preferences',
      title: 'Edit personal appearance',
      description: 'Change only the signed-in member’s mode or starter theme. See get_settings for starter themes.',
      input: z.object({ mode: z.enum(['light', 'dark', 'system']).optional(), starter: z.string().optional() }).strict(),
      writes: true,
      run: async (ctx, { mode, starter }) => {
        const me = meOf(ctx.db);
        if (!me) throw new Error('No matching team member.');
        const old = ctx.db.preferences.find((p) => p.id === me.id);
        const theme = STARTER_THEMES.find((s) => s.id === starter);
        if (!mode && !theme || starter !== undefined && !theme) throw new Error('Specify a valid starter theme or mode.');
        const base = theme?.look ?? old?.look ?? ctx.db.companyLook ?? STARTER_THEMES[0].look;
        const record = { id: me.id, look: { ...base, mode: mode ?? base.mode }, presets: old?.presets ?? [], updated: new Date().toISOString() };
        await ctx.save({ ...ctx.db, preferences: [...ctx.db.preferences.filter((p) => p.id !== me.id), record] });
        return record;
      },
    }),
    defineTool({
      name: 'get_settings',
      title: 'Company settings',
      description: "The company's settings: name and licence number, every plugin (on or off, what it needs, and which is chosen where several do the same job), the company theme and the themes available.",
      input: z.object({}),
      run: (ctx) => ({
        companyName: ctx.db.companyName,
        licenceNumber: ctx.db.companyLicense ?? '',
        plugins: pluginStates(ctx),
        companyTheme: ctx.db.companyLook ?? null,
        themes: themes(),
        starterThemes: starterThemes(),
      }),
    }),

    defineTool({
      name: 'set_plugin',
      title: 'Turn a plugin on or off',
      description: "Turns an optional module on or off for the whole company. Turning one off hides it everywhere, including other plugins that need it; its records are kept and come back when it's turned on again.",
      input: z.object({ pluginId: z.string(), on: z.boolean() }),
      writes: true,
      confirm: (ctx, { pluginId, on }) => {
        const p = plugin(pluginId);
        if (p.core) throw new Error(`${p.name} is always on.`);
        const choices = normalizeChoices(ctx.db.plugins);
        // turning one on just brings it (and its records) back: no need to ask
        if (on || choices.off.includes(pluginId)) return '';
        const also = dependentsOf(pluginId, choices);
        return `Turn ${p.name} off for everyone in the company?${also.length ? ` ${also.join(', ')} will stop working too, because they need it.` : ''} Its records are kept.`;
      },
      run: async (ctx, { pluginId, on }) => {
        const p = plugin(pluginId);
        if (p.core) throw new Error(`${p.name} is always on.`);
        const choices = normalizeChoices(ctx.db.plugins);
        const off = on ? choices.off.filter((x) => x !== pluginId) : [...new Set([...choices.off, pluginId])];
        if (off.length !== choices.off.length) await ctx.save({ ...ctx.db, plugins: { ...choices, off } });
        return { plugins: pluginStates({ db: { ...ctx.db, plugins: { ...choices, off } } }) };
      },
    }),

    defineTool({
      name: 'choose_plugin',
      title: 'Choose between plugins that do the same job',
      description: 'Where several plugins do the same job (they share a role, e.g. job costing), picks which one the company uses.',
      input: z.object({ role: z.string(), pluginId: z.string() }),
      writes: true,
      confirm: (ctx, { role, pluginId }) => {
        const p = plugin(pluginId);
        if (p.role?.id !== role) throw new Error(`${p.name} doesn't fill the "${role}" role.`);
        const current = chosenFor(role, PLUGIN_BASES, normalizeChoices(ctx.db.plugins));
        return current?.id === pluginId ? '' : `Switch ${p.role.label} from ${current?.name ?? 'none'} to ${p.name} for everyone in the company?`;
      },
      run: async (ctx, { role, pluginId }) => {
        const choices = normalizeChoices(ctx.db.plugins);
        const next: PluginChoices = { roles: { ...choices.roles, [role]: pluginId }, off: choices.off.filter((x) => x !== pluginId) };
        await ctx.save({ ...ctx.db, plugins: next });
        return { plugins: pluginStates({ db: { ...ctx.db, plugins: next } }) };
      },
    }),

    defineTool({
      name: 'set_company_details',
      title: "Change the company's name or licence number",
      description: 'Changes the company name and/or contractor licence number shown on proposals, invoices and bid requests.',
      input: z.object({ name: z.string().min(1).optional(), licenceNumber: z.string().optional().describe('Empty to remove it') }),
      writes: true,
      confirm: (ctx, { name, licenceNumber }) => {
        const parts = [name !== undefined && name !== ctx.db.companyName ? `the company name to "${name}"` : '', licenceNumber !== undefined ? (licenceNumber ? `the licence number to ${licenceNumber}` : 'remove the licence number') : ''].filter(Boolean);
        return parts.length ? `Change ${parts.join(' and ')}? It shows on every document.` : '';
      },
      run: async (ctx, { name, licenceNumber }) => {
        const next = { ...ctx.db, ...(name ? { companyName: name.trim() } : {}), ...(licenceNumber !== undefined ? { companyLicense: licenceNumber.trim() || undefined } : {}) };
        if (next.companyName !== ctx.db.companyName || next.companyLicense !== ctx.db.companyLicense) await ctx.save(next);
        return { companyName: next.companyName, licenceNumber: next.companyLicense ?? '' };
      },
    }),

    defineTool({
      name: 'set_company_theme',
      title: 'Set the company theme',
      description: "Sets the look everyone starts with until they choose their own (a theme from get_settings, light, dark or follow the device), or removes it. People's own choices aren't changed. Customer documents always print black on white.",
      input: z.object({ theme: z.string().optional().describe('Theme id; leave out with remove'), mode: z.enum(['light', 'dark', 'system']).optional(), remove: z.boolean().optional() }),
      writes: true,
      confirm: (ctx, { theme, mode, remove }) => {
        if (remove) return ctx.db.companyLook ? 'Remove the company theme? People who haven\'t chosen their own look go back to BuildTrack\'s.' : '';
        if (!theme) throw new Error('Give a theme id (get_settings lists them), or remove: true.');
        const starter = STARTER_THEMES.find((s) => s.id === theme);
        const scheme = themes().find((x) => x.id === theme);
        const found = starter ?? scheme;
        if (!found) throw new Error(`No theme "${theme}". get_settings lists them.`);
        return `Make ${found.name}${mode ? ` (${mode})` : ''} the company theme? Everyone who hasn't chosen their own look switches to it.`;
      },
      run: async (ctx, { theme, mode, remove }) => {
        if (remove) {
          await ctx.save({ ...ctx.db, companyLook: undefined });
          return { companyTheme: null };
        }
        const starter = STARTER_THEMES.find((s) => s.id === theme);
        const base: Look = ctx.db.companyLook ?? {
          theme: 'buildtrack',
          mode: 'light',
          accent: 'theme',
          radius: 6,
          font: 'inter',
          textSize: 'default',
          surface: 'standard',
          density: 'default',
        };
        const look: Look = starter
          ? { ...starter.look, ...(mode ? { mode } : {}) }
          : { ...base, theme: theme!, mode: mode ?? base.mode, ...(theme !== base.theme ? { accent: 'theme', colors: undefined } : {}) };
        await ctx.save({ ...ctx.db, companyLook: look });
        return { companyTheme: look };
      },
    }),

    defineTool({
      name: 'get_permissions',
      title: 'Read business roles and permissions',
      description: 'Company owner only. Read the current revision, action catalog, members, business roles, job IDs and names, and enforcement status. Assigned actions apply only to the jobs on that role. Regular read or update grants apply company-wide. Job total and projected cost require jobs.financials grants for restricted members. Contact account tax IDs and banking numbers require accounts.sensitive read in addition to accounts read. Combine grants across roles. For overlapping grants the strictest Agent mode wins. Staged grants alone do not establish current access.',
      input: z.object({}),
      run: async (ctx) => {
        // Omit audit images and unrelated pending proposals from model context.
        const { revision, enabled, actions, roles, members, jobs } = await ctx.rpc<{
          revision: string; enabled: boolean; actions: unknown[]; roles: unknown[]; members: unknown[]; jobs: unknown[];
        }>('permissions_state');
        return { revision, enabled, actions, roles, members, jobs };
      },
    }),

    defineTool({
      name: 'propose_permissions',
      title: 'Prepare a business role for owner review',
      description: 'Company owner only. Read get_permissions first. Save replaces one entire business role. Preserve unchanged members and grants, use null id to create, or delete by id. Set jobIds for read_assigned or update_assigned actions on this role. Omit jobIds to preserve a selection or pass [] to clear it. Never changes company membership or activates enforcement. The owner must review and apply in Settings → Permissions.',
      input: z.object({
        revision: z.string().min(1),
        change: z.discriminatedUnion('op', [
          z.strictObject({
            op: z.literal('save'), id: z.uuid().nullable(), name: z.string().min(1).max(100),
            members: z.array(z.uuid()),
            jobIds: z.array(z.string().min(1)).optional(),
            grants: z.array(z.strictObject({
              resource: z.string().min(1), action: z.string().min(1), agent: z.enum(['disabled', 'review', 'automatic']),
            })),
          }),
          z.strictObject({ op: z.literal('delete'), id: z.uuid() }),
        ]),
      }),
      writes: true,
      run: async (ctx, { revision, change }) => ({
        proposal: await ctx.rpc<string>('propose_permissions', { revision, change }),
        changed: false,
        next: 'Review and apply in Settings → Permissions within 15 minutes. No permissions have changed.',
      }),
    }),

    defineTool({
      name: 'list_members',
      title: 'Who is in the company',
      description: 'Everyone who can sign in to the company, with their role (owner, admin or member), and invites not yet used, with when they expire.',
      input: z.object({}),
      run: async (ctx) => ({ team: await ctx.rpc<TeamEntry[]>('company_team') }),
    }),

    defineTool({
      name: 'invite_member',
      title: 'Invite someone to the company',
      description: 'Invites someone by email as an admin or member (owners and admins only). The invite works once and expires in 7 days; they sign in with that email to join. It does not email them: tell the person to share BuildTrack\'s address with them.',
      input: z.object({ email: z.string().email(), role: z.enum(['admin', 'member']).default('member') }),
      writes: true,
      confirm: (ctx, { email, role }) => `Invite ${email} to ${ctx.company.name} as ${role === 'admin' ? 'an admin' : 'a member'}? Their data access depends on the company’s enforcement settings and grants.`,
      run: async (ctx, { email, role }) => ({ invited: email, role, expires: await ctx.rpc<string>('invite_member', { invite_email: email.trim().toLowerCase(), invite_role: role }) }),
    }),

    defineTool({
      name: 'set_member_role',
      title: "Change someone's role or remove them",
      description: "Changes a member's role (owner, admin or member), or removes them from the company with role \"remove\". Owners and admins only; only owners can make or change owners, and the last owner stays.",
      input: z.object({ email: z.string(), role: z.enum(['owner', 'admin', 'member', 'remove']) }),
      writes: true,
      confirm: (ctx, { email, role }) => (role === 'remove' ? `Remove ${email} from ${ctx.company.name}? They'll lose access straight away.` : `Make ${email} ${role === 'admin' ? 'an admin' : `a${role === 'owner' ? 'n' : ''} ${role}`} of ${ctx.company.name}?`),
      run: async (ctx, { email, role }) => {
        const team = await ctx.rpc<TeamEntry[]>('company_team');
        const m = team.find((t) => !t.pending && t.email.toLowerCase() === email.trim().toLowerCase());
        if (!m?.user_id) throw new Error(`${email} isn't a member of the company${team.some((t) => t.pending && t.email.toLowerCase() === email.toLowerCase()) ? ' yet (their invite is open: cancel_invite removes it)' : ''}.`);
        await ctx.rpc('set_member_role', { member: m.user_id, new_role: role === 'remove' ? null : role });
        return role === 'remove' ? { removed: email } : { email, role };
      },
    }),

    defineTool({
      name: 'cancel_invite',
      title: 'Cancel an invite',
      description: "Cancels an invite that hasn't been used yet (owners and admins only).",
      input: z.object({ email: z.string() }),
      writes: true,
      confirm: (_, { email }) => `Cancel the invite for ${email}?`,
      run: async (ctx, { email }) => {
        await ctx.rpc('cancel_invite', { invite_email: email.trim().toLowerCase() });
        return { cancelled: email };
      },
    }),

    defineTool({
      name: 'sync_cost_codes',
      title: 'Sync cost codes',
      description: 'Upserts company cost codes (matching by id or normalized number). Defaults to merge/upsert so existing codes not listed are kept. Pass replace: true to also remove omitted codes that are unused; any cost code still referenced by budget lines, bill lines, bid packages, or direct costs cannot be deleted.',
      input: z.object({
        costCodes: z.array(z.object({
          id: z.string().optional().describe('Existing cost code id (optional; matched by normalized number when omitted)'),
          number: z.string().min(1).describe('Cost code number, e.g. "09" or "09-100"'),
          name: z.string().min(1).describe('Cost code name, e.g. "Plumbing"'),
        })).min(1),
        replace: z.boolean().default(false).describe('When true, removes existing unused cost codes not in the list; defaults to false (merge/upsert)'),
      }),
      writes: true,
      confirm: (ctx, { costCodes, replace }) => {
        const plan = planCostCodeSync(ctx.db, costCodes, { replace });
        if (!plan.changed || (plan.updated.length === 0 && plan.removed.length === 0)) return '';
        const parts: string[] = [];
        if (plan.added.length) parts.push(`add ${plan.added.length}`);
        if (plan.updated.length) parts.push(`update ${plan.updated.length}`);
        if (plan.removed.length) parts.push(`remove ${plan.removed.length}`);
        return `Sync cost codes for ${ctx.company.name}: ${parts.join(', ')}?`;
      },
      run: async (ctx, { costCodes, replace }) => {
        const plan = planCostCodeSync(ctx.db, costCodes, { replace });
        if (plan.changed) {
          const parts: string[] = [];
          if (plan.added.length) parts.push(`added ${plan.added.length}`);
          if (plan.updated.length) parts.push(`updated ${plan.updated.length}`);
          if (plan.removed.length) parts.push(`removed ${plan.removed.length}`);
          await ctx.save(plan.next, { description: `Synced cost codes (${parts.join(', ')})` });
        }
        return {
          changed: plan.changed,
          added: plan.added,
          updated: plan.updated,
          removed: plan.removed,
          unchangedCount: plan.unchanged.length,
          total: plan.next.costCodes.length,
          costCodes: plan.next.costCodes,
        };
      },
    }),
  ];
}
