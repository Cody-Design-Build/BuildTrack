import surface from './surface';
// Every installed plugin. To add your own, put it in a folder here and add it to this list.
// Order doesn't matter: menus, tabs and sections are sorted by their `order` numbers.
import type { Plugin } from './sdk';
import base from './base';
import home from './home';
import jobs from './jobs';
import contacts from './contacts';
import records from './records';
import tasks from './tasks';
import schedule from './schedule';
import crew from './crew';
import budgets from './budgets';
import bids from './bids';
import invoices from './invoices';
import bills from './bills';
import expenses from './expenses';
import costing from './costing';
import history from './history';
import notes from './notes';
import documents from './documents';
import procurement from './procurement';

export const PLUGINS: Plugin[] = [home, surface, base, jobs, contacts, records, tasks, schedule, crew, budgets, bids, invoices, bills, expenses, costing, history, notes, documents, procurement];
