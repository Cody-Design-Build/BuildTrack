// Agent tools for bids (server only, see src/agent/sdk.ts).
import { z } from 'zod';
import { checkCostCode, checkParty, find, findJob, names, refuseIf, toolsFor, usd, type PluginTools } from '../../agent/sdk';
import { round2, uid, todayYmd } from '../../model';
import base from './base';
import {
  bidStatusLabel, editPackage, isPackageOpen, awardBid, createPackage, declineBid, importItems, inviteVendors, markSent, packageBids, packageLabel, packageSummary, recordBid,
  whyNotAward, whyNotDecline, whyNotInvite, whyNotMarkSent, whyNotRecordBid,
} from './bids';
import type { BidsDb as Db } from './types';

const defineTool = toolsFor<Db>();

const pkgSummary = (db: Db, id: string) => {
  const p = db.bidPackages.find((x) => x.id === id)!;
  const n = names(db);
  return {
    id, label: packageLabel(p), title: p.title, status: p.status, job: n.job(p.jobId), costCode: n.code(p.costCodeId), due: p.due, items: p.items,
    bids: packageBids(db, id).map((b) => ({ id: b.id, vendor: n.party(b.vendorId), status: bidStatusLabel(b), sent: b.invited, amount: b.amount })),
  };
};
const bidOf = (db: Db, bidId: string) => find(db.bids, bidId, 'bid', 'bid_comparison or list_records with collection "bids" lists them.');

export default {
  plugin: base.id,
  tools: [
    defineTool({
      name: 'update_bid_package',
      title: 'Edit an open bid package',
      description: 'Edit an open bid package. Supply only changed fields. Existing items are edited by ID.',
      input: z.object({
        packageId: z.string(), title: z.string().optional(), scope: z.string().optional(),
        due: z.iso.date().optional(), costCodeId: z.string().optional(),
        items: z.array(z.object({ id: z.string(), description: z.string().optional(),
          quantity: z.number().optional(), unit: z.string().optional() }).strict()).min(1).optional(),
      }).strict(),
      writes: true,
      run: async (ctx, a) => {
        const { packageId, items = [], ...patch } = a;
        const current = find(ctx.db.bidPackages, packageId, 'bidPackages');
        if (!isPackageOpen(current)) throw new Error('Bid package is locked.');
        if (patch.costCodeId) checkCostCode(ctx.db, patch.costCodeId);
        const changes = new Map(items.map((item) => [item.id, item]));
        if (changes.size !== items.length) throw new Error('Duplicate item ID.');
        const edited = current.items.map((item) => {
          const change = changes.get(item.id);
          changes.delete(item.id);
          return change ? { ...item, ...change } : item;
        });
        if (changes.size) throw new Error('Unknown item ID.');
        const next = editPackage(ctx.db, packageId, () => ({ ...patch, items: edited }));
        await ctx.save(next);
        return pkgSummary(next, packageId);
      },
    }),

    defineTool({
      name: 'bid_comparison',
      title: 'Compare bids on a package',
      description: "One bid package with every subcontractor's bid side by side: status, total, price per scope item, inclusions, exclusions, how long the price is good for, and the job's budgeted cost for the package's cost code. Flags the lowest total and the lowest price on each item.",
      input: z.object({ packageId: z.string().describe('The bid package id (collection "bidPackages")') }),
      run: ({ db }, { packageId }) => {
        const p = db.bidPackages.find((x) => x.id === packageId);
        if (!p) throw new Error(`No bid package with id "${packageId}". Use list_records with collection "bidPackages" to find it.`);
        const n = names(db);
        const s = packageSummary(db, p);
        const today = todayYmd();
        return {
          package: { id: p.id, label: packageLabel(p), title: p.title, job: n.job(p.jobId), status: p.status, costCode: n.code(p.costCodeId), due: p.due, scope: p.scope },
          budgetedCost: s.budget,
          lowestTotal: s.low ? { vendor: n.party(s.low.vendorId), amount: s.low.amount } : null,
          items: p.items.map((it) => {
            const prices = s.priced.filter((b) => b.itemPrices[it.id] != null).map((b) => ({ vendor: n.party(b.vendorId), price: b.itemPrices[it.id] }));
            const low = prices.reduce<(typeof prices)[number] | null>((m, x) => (!m || x.price < m.price ? x : m), null);
            return { item: it, prices, lowest: low?.vendor ?? null };
          }),
          bids: s.bids.map((b) => {
            const standing = db.accounts.find((a) => a.id === b.vendorId)?.vendorStanding;
            return {
              id: b.id, vendor: n.party(b.vendorId), ...(standing ? { vendorStanding: standing } : {}), status: bidStatusLabel(b), sent: b.invited, amount: b.amount, vsBudget: s.budget ? round2(b.amount - s.budget) : null,
              received: b.received, validUntil: b.validUntil, expired: !!b.validUntil && b.validUntil < today,
              inclusions: b.inclusions, exclusions: b.exclusions, notes: b.notes,
            };
          }),
          awarded: { total: s.awardedTotal, billed: s.billed, paid: s.paid },
        };
      },
    }),

    defineTool({
      name: 'create_bid_package',
      title: 'Put work out to bid',
      description: 'Creates a draft bid package on a job: the scope subcontractors price. Items can be written fresh or copied from budget lines (quantities only, never our prices). Then invite_vendors.',
      input: z.object({
        jobId: z.string(),
        title: z.string().describe('e.g. "Electrical — rough and finish"'),
        costCodeId: z.string().optional().describe('The trade, from costCodes'),
        due: z.string().optional().describe('yyyy-mm-dd bids are due back (default two weeks)'),
        scope: z.string().optional().describe('The written scope of work'),
        items: z.array(z.object({ description: z.string(), quantity: z.number(), unit: z.string() })).optional(),
        budgetLineIds: z.array(z.string()).optional().describe('Budget lines to copy in as items'),
        showQty: z.boolean().optional().describe('Show the Qty column on the Bid request document (default true)'),
        showUnit: z.boolean().optional().describe('Show the Unit column on the Bid request document (default true)'),
      }),
      writes: true,
      run: async (ctx, a) => {
        findJob(ctx.db, a.jobId);
        if (a.costCodeId) checkCostCode(ctx.db, a.costCodeId);
        const id = uid('bp');
        const display = a.showQty !== undefined || a.showUnit !== undefined
          ? { quantities: a.showQty ?? true, unit: a.showUnit ?? true }
          : undefined;
        let next = createPackage(ctx.db, a.jobId, id, {
          title: a.title, scope: a.scope ?? '', costCodeId: a.costCodeId ?? '', ...(a.due ? { due: a.due } : {}),
          ...(display ? { display } : {}),
          items: (a.items ?? []).map((i) => ({ id: uid('bi'), ...i })),
        });
        if (a.budgetLineIds?.length) next = importItems(next, id, a.budgetLineIds);
        await ctx.save(next);
        return pkgSummary(next, id);
      },
    }),

    defineTool({
      name: 'invite_vendors',
      title: 'Add subcontractors to a bid package',
      description: "Adds subcontractors (accounts) to an open package's invite list. Doesn't email anyone: send the bid request yourself, then mark_bids_sent.",
      input: z.object({ packageId: z.string(), vendorIds: z.array(z.string()).min(1) }),
      writes: true,
      run: async (ctx, { packageId, vendorIds }) => {
        find(ctx.db.bidPackages, packageId, 'bid package');
        vendorIds.forEach((v) => checkParty(ctx.db, v, 'vendor'));
        refuseIf(whyNotInvite(ctx.db, packageId, vendorIds));
        const next = inviteVendors(ctx.db, packageId, vendorIds);
        await ctx.save(next);
        return pkgSummary(next, packageId);
      },
    }),

    defineTool({
      name: 'mark_bids_sent',
      title: 'Record that bid requests went out',
      description: 'Records that the bid request was sent to these invited subcontractors (all not yet sent, if bidIds is left out). The package becomes Out for bid. It does not send email.',
      input: z.object({ packageId: z.string(), bidIds: z.array(z.string()).optional(), date: z.string().optional().describe('yyyy-mm-dd (default today)') }),
      writes: true,
      run: async (ctx, { packageId, bidIds, date }) => {
        find(ctx.db.bidPackages, packageId, 'bid package');
        const ids = bidIds ?? packageBids(ctx.db, packageId).filter((b) => b.status === 'Invited' && !b.invited).map((b) => b.id);
        refuseIf(whyNotMarkSent(ctx.db, packageId, ids));
        const next = markSent(ctx.db, packageId, ids, date);
        await ctx.save(next);
        return pkgSummary(next, packageId);
      },
    }),

    defineTool({
      name: 'record_bid',
      title: "Enter a subcontractor's bid",
      description: "Enters the price a subcontractor sent back: a total (or prices per item, which add up to the total), inclusions, exclusions, how long it's good for and notes.",
      input: z.object({
        bidId: z.string(),
        amount: z.number().optional().describe('Their total (leave out to add up itemPrices)'),
        itemPrices: z.record(z.string(), z.number()).optional().describe('Scope item id → price'),
        inclusions: z.string().optional(),
        exclusions: z.string().optional(),
        notes: z.string().optional(),
        validUntil: z.string().optional().describe('yyyy-mm-dd'),
        received: z.string().optional().describe('yyyy-mm-dd (default today)'),
      }),
      writes: true,
      run: async (ctx, a) => {
        const b = bidOf(ctx.db, a.bidId);
        const bid = {
          amount: a.amount ?? 0, itemPrices: a.itemPrices ?? {}, inclusions: a.inclusions ?? '', exclusions: a.exclusions ?? '', notes: a.notes ?? '',
          validUntil: a.validUntil ?? '', received: a.received ?? todayYmd(),
        };
        refuseIf(whyNotRecordBid(ctx.db, a.bidId, bid));
        const next = recordBid(ctx.db, a.bidId, bid);
        await ctx.save(next);
        return pkgSummary(next, b.packageId);
      },
    }),

    defineTool({
      name: 'decline_bid',
      title: 'Mark that a subcontractor declined',
      description: 'Records that a subcontractor declined to bid.',
      input: z.object({ bidId: z.string() }),
      writes: true,
      run: async (ctx, { bidId }) => {
        const b = bidOf(ctx.db, bidId);
        refuseIf(whyNotDecline(ctx.db, bidId));
        const next = declineBid(ctx.db, bidId);
        await ctx.save(next);
        return pkgSummary(next, b.packageId);
      },
    }),

    defineTool({
      name: 'award_bid',
      title: 'Award a bid',
      description: "Awards a subcontractor's bid: it becomes committed cost in job costing and a draft bill is created for it. Optionally marks the other priced bids Not selected.",
      input: z.object({ bidId: z.string(), othersNotSelected: z.boolean().default(true) }),
      writes: true,
      confirm: ({ db }, { bidId, othersNotSelected }) => {
        const b = bidOf(db, bidId);
        const p = find(db.bidPackages, b.packageId, 'bid package');
        refuseIf(whyNotAward(db, bidId));
        const n = names(db);
        return `Award ${packageLabel(p)}${p.title ? ` (${p.title})` : ''} on ${n.job(p.jobId)} to ${n.party(b.vendorId)} for ${usd(b.amount)}? A draft bill will be created${othersNotSelected ? ' and the other bids marked Not selected' : ''}.`;
      },
      run: async (ctx, { bidId, othersNotSelected }) => {
        const b = bidOf(ctx.db, bidId);
        const billId = uid('bill');
        const next = awardBid(ctx.db, bidId, othersNotSelected, billId);
        await ctx.save(next);
        return { ...pkgSummary(next, b.packageId), draftBillId: billId };
      },
    }),
  ],
} satisfies PluginTools;
