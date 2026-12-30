import { z } from 'zod';
import type { Db } from '../../data';
const privilege = z.enum(['payroll', 'reviewer', 'pm', 'none']);
export const grant = z.object({ userId: z.string(), role: privilege, jobIds: z.array(z.string()), shop: z.boolean() });
export const shift = z.object({
  personId: z.string(),
  day: z.iso.date(),
  jobId: z.string(),
  site: z.string(),
  minutes: z.int(),
  start: z.int().optional(),
  breakMinutes: z.int().optional(),
  assignmentId: z.string().optional(),
  reason: z.string().optional(),
});
const status = z.enum(['planned', 'cancelled', 'draft', 'submitted', 'approved', 'absent']);
export const entry = shift.extend({
  worker: z.string().optional(),
  history: z
    .array(z.object({ actor: z.string(), updated: z.string(), status, reason: z.string().optional() }))
    .optional(),
  id: z.string(),
  status,
  source: z.string(),
  actor: z.string(),
  updated: z.string(),
  series: z.string().optional(),
  locked: z.boolean().optional(),
});
export const rate = z.object({ personId: z.string(), day: z.iso.date(), cents: z.int() });
const allocation = z.object({
  employeeId: z.string(),
  personId: z.string(),
  worker: z.string(),
  day: z.iso.date(),
  jobId: z.string(),
  site: z.string(),
  entryId: z.string(),
  minutes: z.int(),
  category: z.enum(['regular', 'overtime', 'double']),
  cents: z.int(),
});
export const batch = z.object({
  id: z.string(),
  start: z.iso.date(),
  end: z.iso.date(),
  payday: z.iso.date(),
  schedule: z.string(),
  allocations: z.array(allocation),
  void: z.boolean().optional(),
});
export const payment = z.object({
  batchId: z.string(),
  entryId: z.string(),
  minutes: z.int(),
  amount: z.int(),
  day: z.iso.date(),
  reference: z.string(),
  run: z.string(),
  id: z.string(),
  reversalOf: z.string().optional(),
});
export const crewState = z.object({
  revision: z.int(),
  role: privilege.or(z.literal('owner')),
  grants: z.array(grant),
  jobIds: z.array(z.string()),
  shop: z.boolean(),
  links: z.record(z.string(), z.string()),
  entries: z.array(entry),
  rates: z.array(rate),
  mappings: z.record(z.string(), z.string()),
  snapshots: z.record(z.string(), z.int()),
  batches: z.array(batch),
  payments: z.array(payment),
});
export type Role = CrewState['role'];
export type Grant = z.infer<typeof grant>;
export type Shift = z.infer<typeof shift>;
export type Entry = z.infer<typeof entry>;
export type Rate = z.infer<typeof rate>;
export type Allocation = z.infer<typeof allocation>;
export type Batch = z.infer<typeof batch>;
export type Payment = z.infer<typeof payment>;
export type CrewState = z.infer<typeof crewState>;
export type Command =
  | { type: 'read' }
  | { type: 'grant'; grant: Grant }
  | { type: 'link'; personId: string; teamId: string }
  | { type: 'save'; planned: boolean; source: string; rows: Shift[]; replaceId?: string }
  | {
      type: 'transition';
      ids: string[];
      status: 'cancelled' | 'submitted' | 'approved' | 'draft' | 'absent';
      reason?: string;
    }
  | { type: 'rate'; rate: Rate }
  | { type: 'map'; personId: string; employeeId: string }
  | { type: 'batch'; batch: Batch }
  | { type: 'void'; batchId: string }
  | { type: 'payment'; payment: Payment };
export type CrewAction =
  | Command
  | { type: 'report'; rows: Shift[]; source: string }
  | { type: 'correct'; id: string; reason: string; replacement?: { row: Shift; source: string } };
export type CrewProps = {
  db: Db;
  state: CrewState;
  send: (command: CrewAction) => Promise<boolean>;
  busy: boolean;
  jobId?: string;
  personId?: string;
};
