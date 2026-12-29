// Agent tools for people and accounts (server only, see src/agent/sdk.ts).
import { z } from 'zod';
import { defineTool, find, refuseIf, type AgentContext, type PluginTools } from '../../agent/sdk';
import { ACCOUNT_TYPES, PAYMENT_METHODS, TAX_ID_TYPES, VENDOR_STANDINGS } from '../../data';
import { buildAccount, buildPerson, putAccount, putPerson, whyNotAccountName } from '../../contacts';
import base from './base';

const complianceInput = {
  licenseNumber: z.string().optional().describe('Contractor license number (e.g. CSLB Lic. #)'),
  preferredPaymentMethod: z.enum(PAYMENT_METHODS).optional().describe(`Preferred payout method: ${PAYMENT_METHODS.join(', ')}`),
  taxIdType: z.enum(TAX_ID_TYPES).optional().describe('Tax ID type: EIN or SSN'),
  taxId: z.string().optional().describe('Tax ID number (EIN or SSN)'),
  bankRoutingNumber: z.string().optional().describe('ACH/direct-deposit routing number'),
  bankAccountNumber: z.string().optional().describe('ACH/direct-deposit account number'),
  w9OnFile: z.boolean().optional().describe('Whether a signed W-9 is on file'),
  insuranceExpiry: z.string().optional().describe('COI / insurance expiry date (yyyy-mm-dd)'),
};

async function requireTeamAdmin(ctx: AgentContext) {
  const team = await ctx.rpc<{email:string; role:string; pending:boolean}[]>('company_team');
  if (!team.some(m => !m.pending && m.email.toLowerCase() === ctx.user.email.toLowerCase() && ['owner','admin'].includes(m.role)))
    throw Error('Only admins can update linked team profiles.');
}

export default {
  plugin: base.id,
  tools: [
    defineTool({
      name: 'update_person',
      title: 'Edit contact details',
      description: 'Edit contact details. Supply only changed fields. Existing items are edited by ID.',
      input: z.object({
        personId: z.string(), firstName: z.string().trim().min(1).optional(), lastName: z.string().optional(),
        email: z.union([z.email(), z.literal('')]).optional(), phone: z.string().optional(),
        employeeTitle: z.string().trim().optional().describe('Internal employee job title'),
        teamMemberId: z.string().optional().describe('Connect an employee to a matching work email on team. Syncs name, phone and job title. Empty string disconnects.'),
        address: z.string().optional(), notes: z.string().optional(),
      }).strict(),
      writes: true,
      run: async (ctx, a) => {
        const { personId, ...patch } = a;
        const person = { ...find(ctx.db.people, personId, 'person'), ...patch };
        if (!person.isEmployee && (patch.teamMemberId || patch.employeeTitle)) throw Error('Mark this contact as an employee first.');
        if (person.teamMemberId || patch.teamMemberId !== undefined) {
          await requireTeamAdmin(ctx);
        }
        const next = putPerson(ctx.db, person);
        await ctx.save(next);
        return find(next.people, personId, 'person');
      },
    }),

    defineTool({
      name: 'create_account',
      title: 'Add a company or household',
      description: `Adds an account: a customer household, a vendor, a subcontractor, an architect… Types: ${ACCOUNT_TYPES.join(', ')}.`,
      input: z.object({
        name: z.string().min(1),
        types: z.array(z.string()).min(1),
        email: z.string().optional(),
        phone: z.string().optional(),
        address: z.string().optional(),
        trade: z.string().optional().describe('For subcontractors and suppliers, e.g. "Tile"'),
        vendorStanding: z.enum(VENDOR_STANDINGS).optional().describe('Vendor standing: "Preferred" (go-to sub) or "Do Not Use" (blocked from bidding/pickers). Omit for standard.'),
        notes: z.string().optional(),
        ...complianceInput,
      }),
      writes: true,
      run: async (ctx, a) => {
        refuseIf(whyNotAccountName(ctx.db, a.name));
        const acc = buildAccount(ctx.db, a);
        await ctx.save(putAccount(ctx.db, acc));
        return acc;
      },
    }),
    defineTool({
      name: 'update_account',
      title: 'Update a company or household',
      description: 'Updates contact, trade, vendor standing ("Preferred", "Do Not Use", or "" to reset to standard), payment, tax, or compliance fields on an existing account. Only fields passed are changed; pass an empty string to clear an optional text field.',
      input: z.object({
        id: z.string().min(1).describe('Account id'),
        name: z.string().min(1).optional(),
        types: z.array(z.string()).min(1).optional(),
        email: z.string().optional(),
        phone: z.string().optional(),
        address: z.string().optional(),
        trade: z.string().optional(),
        vendorStanding: z.union([z.enum(VENDOR_STANDINGS), z.literal('')]).optional().describe('"Preferred", "Do Not Use", or "" to clear back to standard'),
        notes: z.string().optional(),
        licenseNumber: z.string().optional(),
        preferredPaymentMethod: z.union([z.enum(PAYMENT_METHODS), z.literal('')]).optional(),
        taxIdType: z.union([z.enum(TAX_ID_TYPES), z.literal('')]).optional(),
        taxId: z.string().optional(),
        bankRoutingNumber: z.string().optional(),
        bankAccountNumber: z.string().optional(),
        w9OnFile: z.boolean().optional(),
        insuranceExpiry: z.string().optional(),
      }),
      writes: true,
      run: async (ctx, a) => {
        const existing = find(ctx.db.accounts, a.id, 'account');
        const nextName = a.name ?? existing.name;
        refuseIf(whyNotAccountName(ctx.db, nextName, existing.id));
        const acc = buildAccount(
          ctx.db,
          {
            ...a,
            name: nextName,
            types: a.types ?? existing.types,
          },
          existing,
        );
        await ctx.save(putAccount(ctx.db, acc));
        return acc;
      },
    }),
    defineTool({
      name: 'create_person',
      title: 'Add a person',
      description: 'Adds a person, optionally as part of an account (with their title there, e.g. "Estimator").',
      input: z.object({
        firstName: z.string().min(1),
        employeeTitle: z.string().trim().optional().describe('Internal job title for employees'),
        isEmployee: z.boolean().optional().describe('Mark an employee of your company. No sign-in or payroll changes.'),
        lastName: z.string().optional(),
        email: z.string().optional(),
        phone: z.string().optional(),
        address: z.string().optional(),
        notes: z.string().optional(),
        accountId: z.string().optional(),
        title: z.string().optional().describe('Their title at the account'),
      }),
      writes: true,
      run: async (ctx, a) => {
        if (a.accountId) find(ctx.db.accounts, a.accountId, 'account');
        const { accountId, title, ...fields } = a;
        const person = buildPerson(fields);
        await ctx.save(putPerson(ctx.db, person, accountId ? { accountId, title } : undefined));
        return person;
      },
    }),
    defineTool({
      name: 'set_person_employee',
      title: 'Set employee designation',
      description: 'Mark or unmark an existing contact as an employee of your company. Leaves account links, sign-in access and payroll alone.',
      input: z.object({ personId: z.string().min(1), isEmployee: z.boolean() }),
      writes: true,
      run: async (ctx, { personId, isEmployee }) => {
        const person = find(ctx.db.people, personId, 'person');
        if (person.teamMemberId && !isEmployee) await requireTeamAdmin(ctx);
        if (person.isEmployee !== isEmployee) await ctx.save(putPerson(ctx.db, { ...person, isEmployee }));
        return { personId, isEmployee };
      },
    }),
  ],
} satisfies PluginTools;
