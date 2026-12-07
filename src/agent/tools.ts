// BuildTrack's own agent tools, on whatever plugins are on: an overview, reading any record the
// company's plugins own, search, document data and PDFs, and the company's skills (which agents can also change).
import { z } from 'zod';
import type { Db } from '../data';
import { agentSkills, companySkills, defaultSkills, resetSkill, saveSkill, skillMarkdown, SKILL_LIMITS } from '../skills';
import { labelOf } from '../core/history/describe';
import { documentRefs, findDocument, pickDocument } from '../core/documents/kinds';
import { dataAt, dataSources } from '../core/documents/data';
import { mergeFields } from '../core/documents/merge';
import type { PartSpec } from '../core/documents/package';
import { activeLayouts } from '../core/documents/layout-check';
import { buildOperationsPulse } from '../core/action-brief';
import { defineTool, findJob, type AgentContext, type AgentTool } from './sdk';

/** Lists every company has, whatever plugins are on. */
const KERNEL_COLLECTIONS = ['team', 'costCodes'];

/**
 * The Db lists agents can read: BuildTrack's own plus those of the plugins that are on, and
 * payments (the kernel's, src/core/payable.ts) while a plugin whose documents take them is on.
 */
export function readableCollections(ctx: Pick<AgentContext, 'plugins'>): string[] {
  const payments = ctx.plugins.some((p) => p.payable) ? ['payments'] : [];
  return [...new Set([...KERNEL_COLLECTIONS, ...ctx.plugins.flatMap((p) => p.collections ?? []), ...payments])];
}

const listOf = (db: Db, collection: string) => ((db as unknown as Record<string, unknown>)[collection] ?? []) as Record<string, unknown>[];

export function kernelTools(ctx: AgentContext): AgentTool[] {
  const collections = readableCollections(ctx);
  const collection = z.enum(collections as [string, ...string[]]).describe('Which kind of record');
  const kinds = ctx.plugins.flatMap((p) => p.documentKinds ?? []);
  const sources = dataSources(ctx.plugins);

  return [
    defineTool({
      name: 'company_overview',
      title: 'Company overview',
      description: 'Start here. The company, who you are acting for, which BuildTrack features (plugins) are on, how many of each kind of record there are, the jobs with their status, and the skills available.',
      input: z.object({}),
      run: ({ db, company, user, plugins }) => ({
        company: company.name,
        actingFor: user,
        plugins: plugins.map((p) => ({ id: p.id, name: p.name, description: p.description })),
        records: Object.fromEntries(collections.map((c) => [c, listOf(db, c).length])),
        jobs: db.jobs.map((j) => ({ id: j.id, name: j.name, status: j.status, start: j.start, end: j.end })),
        skills: agentSkills(db, plugins).map((s) => ({ name: s.name, description: s.description })),
      }),
    }),

    defineTool({
      name: 'operations_pulse',
      title: 'Operations pulse',
      description: 'Cross-plugin prioritized action brief across active BuildTrack modules: urgent blockers, waiting-on-us items, stale waiting-on-others follow-ups, overdue/upcoming tasks, schedule slips, overdue/upcoming invoices, unsigned proposals, draft/overdue vendor bills, procurement risks, and a per-job roll-up.',
      input: z.object({
        jobId: z.string().optional().describe('Limit the pulse to one job'),
        mineOnly: z.boolean().default(false).describe('Only return items assigned to or owned by you'),
        staleDays: z.number().int().min(1).max(60).default(5).describe('Days before a waiting item or unsigned proposal is flagged stale'),
        horizonDays: z.number().int().min(1).max(60).default(7).describe('Days ahead to look for upcoming tasks, schedule starts, invoices, and procurement needs'),
      }),
      run: ({ db, plugins, user }, { jobId, mineOnly, staleDays, horizonDays }) => {
        if (jobId) findJob(db, jobId);
        const email = user.email?.trim().toLowerCase();
        const name = user.name?.trim().toLowerCase();
        const member =
          (email ? db.team.find((t) => t.email?.trim().toLowerCase() === email) : undefined) ??
          (name ? db.team.find((t) => t.name.trim().toLowerCase() === name) : undefined);
        return buildOperationsPulse(db, plugins, {
          ...(jobId ? { jobId } : {}),
          mineOnly,
          staleDays,
          horizonDays,
          ...(member ? { actingUserId: member.id } : {}),
        });
      },
    }),

    defineTool({
      name: 'list_records',
      title: 'List records',
      description: `Records of one kind, optionally filtered by exact field values (e.g. {"jobId": "j12"} or {"status": "Sent"}). Returns at most \`limit\` records starting at \`offset\`, and the total that matched. Kinds: ${collections.join(', ')}.`,
      input: z.object({
        collection,
        where: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe('Field values the records must have'),
        limit: z.number().int().min(1).max(200).default(50),
        offset: z.number().int().min(0).default(0),
      }),
      run: ({ db }, { collection, where, limit, offset }) => {
        const matches = listOf(db, collection).filter((r) => Object.entries(where ?? {}).every(([k, v]) => r[k] === v));
        return { collection, total: matches.length, offset, records: matches.slice(offset, offset + limit) };
      },
    }),

    defineTool({
      name: 'get_record',
      title: 'Get a record',
      description: 'One record by its kind and id, with every field.',
      input: z.object({ collection, id: z.string() }),
      run: ({ db }, { collection, id }) => {
        const r = listOf(db, collection).find((x) => x.id === id);
        if (!r) throw new Error(`No ${collection} record with id "${id}".`);
        return r;
      },
    }),

    defineTool({
      name: 'search_records',
      title: 'Search records',
      description: 'Finds records whose text contains the words given (names, numbers, titles, notes, emails…), across every kind or one. Returns the kind, id and a short label for each, best matches first.',
      input: z.object({ text: z.string().min(1), collection: collection.optional(), limit: z.number().int().min(1).max(100).default(25) }),
      run: ({ db }, { text, collection: only, limit }) => {
        const words = text.toLowerCase().split(/\s+/).filter(Boolean);
        const hits: { collection: string; id: string; label: string; score: number }[] = [];
        for (const c of only ? [only] : collections) {
          for (const r of listOf(db, c)) {
            const label = labelOf(r);
            const all = JSON.stringify(r).toLowerCase();
            if (!words.every((w) => all.includes(w))) continue;
            const inLabel = words.filter((w) => label.toLowerCase().includes(w)).length;
            hits.push({ collection: c, id: String(r.id), label, score: inLabel });
          }
        }
        hits.sort((a, b) => b.score - a.score);
        return { total: hits.length, results: hits.slice(0, limit).map(({ score: _, ...h }) => h) };
      },
    }),

    defineTool({
      name: 'document_data',
      title: 'Data for a document',
      description: `What a company's own document pages can show for a job, every value already formatted by BuildTrack's rules: the merge fields (company, customer, party, job, document, today, sender) and named data sources (${sources.map((s) => s.id).join(', ')}). Without \`source\`, returns the merge fields and each source with what it holds, its fields and whether it has data here; with \`source\`, that source's data. Some sources need \`document\`: one of the job's documents, by its name ("Proposal 12-3"), number or id.`,
      input: z.object({
        jobId: z.string(),
        document: z.string().optional().describe('One of the job\'s documents: its name ("Proposal 12-3"), number ("12-3") or id'),
        source: z.enum(sources.map((s) => s.id) as [string, ...string[]]).optional().describe('One source to read'),
      }),
      run: ({ db }, { jobId, document, source }) => {
        const job = findJob(db, jobId);
        const refs = document ? documentRefs(db, kinds, { jobId }) : [];
        const said = document?.trim().toLowerCase();
        const matches = refs.filter((r) => r.id === document || r.name.toLowerCase() === said || r.number === document);
        if (document && matches.length !== 1) {
          throw new Error(matches.length
            ? `More than one document on ${job.name} is numbered ${document}: ${matches.map((r) => r.name).join(', ')}. Give its name.`
            : `No document "${document}" on ${job.name}. Its documents: ${refs.map((r) => r.name).join(', ') || 'none'}.`);
        }
        const at = dataAt(db, kinds, jobId, matches[0]);
        if (source) {
          const s = sources.find((x) => x.id === source)!;
          const data = s.build(db, at);
          if (!data) throw new Error(`${s.label} has nothing to show here. ${s.about}`);
          return { job: job.name, document: matches[0]?.name, source, data };
        }
        return {
          job: job.name,
          document: matches[0]?.name,
          mergeFields: mergeFields(db, at),
          sources: sources.map((s) => ({ id: s.id, label: s.label, about: s.about, hasData: !!s.build(db, at), fields: s.fields })),
        };
      },
    }),

    ...(kinds.length ? [defineTool({
      name: 'download_pdf',
      title: 'Download a document or package as a PDF',
      description: `A PDF of one document, a document wrapped in a layout (e.g. "proposal-contract"), or a draft package (by packageId), the same file a person downloads from its page: a link signed for 10 minutes (give it to the person rather than keeping it), its file name, page count, size and sha256. Kinds: ${kinds.map((k) => k.id).join(', ')}. Give document (its number "12-1" or id, with kind when several kinds share the number, plus optional layout), or packageId (from compose or list_packages).`,
      input: z.object({
        kind: z.enum(kinds.map((k) => k.id) as [string, ...string[]]).optional().describe('Document kind, when downloading one document or a layout (optional when the number is unique)'),
        document: z.string().optional().describe('Document number ("12-1") or id, when downloading one document or a layout'),
        layout: z.string().optional().describe('Package layout name (e.g. "proposal-contract"); list_layouts lists them'),
        packageId: z.string().optional().describe('Draft package id (from compose or list_packages) to download as one PDF'),
        to: z.string().optional().describe('Recipient party id whose copy to draw (for a layout or package)'),
      }),
      run: (ctx, { kind, document, layout, packageId, to }) => {
        if (packageId) {
          if (kind || document || layout) throw new Error('Give either packageId, or kind and document (with an optional layout), not both.');
          type PkgRow = { id: string; jobId: string; name: string; about?: { kind: string; id: string }; to?: string[]; layout?: string; status?: string };
          type PartRow = { id: string; packageId: string; part: PartSpec };
          const pkg = (listOf(ctx.db, 'packages') as unknown as PkgRow[]).find((p) => p.id === packageId);
          if (!pkg) throw new Error(`No package with id "${packageId}". Use list_packages to find it.`);
          if (pkg.status === 'Sent') throw new Error(`${pkg.name} was already sent; open /packages/${pkg.id} to download its frozen copy.`);
          const aboutFound = pkg.about ? findDocument(ctx.db, kinds, pkg.about.kind, pkg.about.id) : undefined;
          const ref = aboutFound && aboutFound.record.jobId === pkg.jobId ? { kind: aboutFound.kind.id, id: aboutFound.record.id } : undefined;
          const rawParts = (listOf(ctx.db, 'packageParts') as unknown as PartRow[]).filter((p) => p.packageId === pkg.id);
          const parts = rawParts.flatMap(({ part }): PartSpec[] =>
            'document' in part && part.document === 'this' ? (ref ? [{ document: ref }] : []) : [part]);
          if (!parts.length) throw new Error('Add a part to download the package.');
          const first = parts.find((p): p is { document: { kind: string; id: string } } => 'document' in p && p.document !== 'this');
          const doc = ref ?? first?.document;
          if (!doc) throw new Error("Add one of the job's documents to download the package: the PDF is made around one.");
          const numbering = (pkg.layout ? activeLayouts(ctx.db)[pkg.layout]?.numbering : undefined) ?? true;
          const recipient = to ?? pkg.to?.[0];
          return ctx.pdf({ document: doc, parts, numbering, ...(recipient ? { to: recipient } : {}), name: pkg.name });
        }
        if (!document) throw new Error('Give document (its number "12-1" or id, with optional kind and layout), or packageId for a draft package.');
        const found = pickDocument(ctx.db, kinds, kind, document);
        if ('why' in found) throw new Error(found.why);
        if (layout) return ctx.pdf({ document: { kind: found.kind.id, id: found.record.id }, layout, ...(to ? { to } : {}) });
        if (to) throw new Error('"to" goes with a layout or packageId, not a single document.');
        return ctx.pdf({ kind: found.kind.id, id: found.record.id });
      },
    })] : []),

    defineTool({
      name: 'list_skills',
      title: 'List skills',
      description: "The company's skills: written know-how for working with BuildTrack, each with when to use it. Includes BuildTrack's defaults (as the company has changed them), the company's own, and any it has turned off.",
      input: z.object({}),
      run: ({ db, plugins }) => companySkills(db, plugins).map((s) => ({ name: s.name, description: s.description, status: s.status, from: s.sourceName ?? 'the company', updated: s.updated, updatedBy: s.updatedBy })),
    }),

    defineTool({
      name: 'read_skill',
      title: 'Read a skill',
      description: 'The full text of one skill (its SKILL.md). Read the matching skill before a task it covers.',
      input: z.object({ name: z.string() }),
      run: ({ db, plugins }, { name }) => {
        const s = companySkills(db, plugins).find((x) => x.name === name);
        if (!s) throw new Error(`No skill called "${name}". list_skills shows them all.`);
        return { status: s.status, markdown: skillMarkdown(s) };
      },
    }),

    defineTool({
      name: 'save_skill',
      title: 'Save a skill',
      description: `Changes one of the company's skills, or adds a new one. Use when the person asks you to change how something is done or to remember a way of working. Changing one of BuildTrack's default skills saves the company's own copy (reset_skill goes back to the default). Set off to stop agents using a skill. Name: lowercase words joined by hyphens. Body: Markdown, without front matter, at most ${SKILL_LIMITS.body.toLocaleString()} characters. Show the person what you're about to save first.`,
      input: z.object({
        name: z.string().describe('e.g. "progress-billing"'),
        description: z.string().describe('What it covers and when to use it'),
        body: z.string().describe('The skill in Markdown'),
        off: z.boolean().optional().describe('Turn the skill off for agents'),
      }),
      writes: true,
      run: async (ctx, args) => {
        const next = saveSkill(ctx.db, ctx.plugins, args, `${ctx.user.name}'s agent`);
        await ctx.save(next);
        const isDefault = defaultSkills(ctx.plugins).some((d) => d.name === args.name);
        return { saved: args.name, as: isDefault ? 'the company copy of a default skill' : 'one of the company skills', off: !!args.off };
      },
    }),

    defineTool({
      name: 'reset_skill',
      title: 'Reset or delete a skill',
      description: "Puts one of BuildTrack's default skills back to BuildTrack's version, or deletes one of the company's own skills. Confirm with the person first.",
      input: z.object({ name: z.string() }),
      writes: true,
      run: async (ctx, { name }) => {
        if (!ctx.db.skills.some((r) => r.name === name)) throw new Error(`"${name}" hasn't been changed, so there's nothing to reset.`);
        await ctx.save(resetSkill(ctx.db, name));
        const isDefault = defaultSkills(ctx.plugins).some((d) => d.name === name);
        return { [isDefault ? 'reset' : 'deleted']: name };
      },
    }),
  ];
}
