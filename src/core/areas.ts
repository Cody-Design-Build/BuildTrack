// Core areas: data more than one plugin needs, with its rules (src/core/<area>/), e.g. budgets,
// which Budgets, Invoices, Bids and job costing all use. Plugins import an area's rules directly;
// no plugin owns its records.
//
// An area isn't a plugin: it's always on and Settings → Plugins doesn't list it. It has only the
// data hooks that run whether or not any plugin is on: its sample records (src/seed.ts runs these
// before every plugin's, so plugins' samples can build on them) and keeping its records whole
// (src/plugins/registry.ts). What depends on a plugin being on stays with that plugin, even when
// it's worked out by an area's rules: the lists agents can read (`collections`), costs/v1,
// scope/v1, waiting/v1 and `payable`.
import type { PluginBase } from '../plugins/sdk';
import { budgetsArea, costCodesArea, invoicesArea } from './money-in/area';
import { billsArea, expensesArea } from './money-out/area';
import { notesArea } from './notes/area';
import { documentBundlesArea } from './documents/area';
import { backupsArea } from './history/area';

/**
 * One kind of core records and the hooks that keep it whole. An area folder has one for each set
 * of records whose samples go together (budgets with their lines; cost codes), because readyDb()
 * fills in a missing list with its whole `sample`.
 */
export type CoreArea = Pick<PluginBase, 'id' | 'sample' | 'filesInUse' | 'removeParty' | 'notable' | 'describe' | 'whyNotUndo' | 'afterUndo'>;

/** In sample order: each one's samples see the ones before it. */
export const CORE_AREAS: CoreArea[] = [budgetsArea, invoicesArea, billsArea, expensesArea, costCodesArea, notesArea, documentBundlesArea, backupsArea];
