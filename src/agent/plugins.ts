import schedule from '../plugins/schedule/tools';
import baseTools from '../plugins/base/tools';
// Every plugin's agent tools (each plugin folder's tools.ts). A plugin with no tools.ts offers
// agents its records (`collections`) and skills only.
import type { PluginTools } from './sdk';
import budgets from '../plugins/budgets/tools';
import invoices from '../plugins/invoices/tools';
import bills from '../plugins/bills/tools';
import expenses from '../plugins/expenses/tools';
import bids from '../plugins/bids/tools';
import costing from '../plugins/costing/tools';
import jobs from '../plugins/jobs/tools';
import crew from '../plugins/crew/tools';
import contacts from '../plugins/contacts/tools';
import tasks from '../plugins/tasks/tools';
import history from '../plugins/history/tools';
import notes from '../plugins/notes/tools';
import documents from '../plugins/documents/tools';
import documentTemplates from '../plugins/documents/bundle-tools';
import procurement from '../plugins/procurement/tools';

export const PLUGIN_TOOLS: PluginTools[] = [baseTools, jobs, contacts, crew, tasks, schedule, budgets, invoices, bills, expenses, bids, costing, history, notes, documents, documentTemplates, procurement];
