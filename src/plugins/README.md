# Plugins

See the [architecture guidelines](../../docs/architecture.md) for how source plugins can work together as a business module.

Everything in BuildTrack is a plugin. The app itself (the "kernel") is only:

- the record store, undo, saved files and backups (`src/store.tsx`, `src/files.ts`, `src/data.ts`)
- the shell: menu, search, settings and themes (`src/components/Layout.tsx`, `src/pages/Settings.tsx`)
- shared building blocks: forms, tables, documents, attachments, payments (`src/components/`)
- core areas (`src/core/`): data more than one plugin needs, with its rules. Budgets, invoices and
  cost codes are in `src/core/money-in/`, bills and expenses in `src/core/money-out/` (see "Who
  owns which data").
- payments and the documents that take them (`src/core/payable.ts`): each kind of document is
  described once (`Payable`: its list, the link field on a payment, which status takes payments,
  its amount, label and activity wording) and gets payments, paid/owed, Overdue / Partially paid,
  and Paid set automatically. Invoices and Bills both use it; the `payments` list is core's.
- what is on a printed document, in one shape (`DocumentModel`, `src/core/documents/model.ts`),
  built by a pure function per kind beside its rules (`billDocument()`, `invoiceDocument()`,
  `budgetDocument()` in `src/core/documents/`; a plugin whose own data makes a document builds
  it the same way, like Bids' `bidPackageDocument()`), and drawn black on white from one template
  bundle (`src/documents/`, the built-in Standard). A document's page passes the model to
  `DocPage`, which shows it in a sealed frame (`DocumentFrame`) in the Document view and prints it.
  No plugin draws a document; restyling them all means changing the bundle.

Jobs, contacts, tasks, the schedule, budgets, bids, invoices, bills, expenses, job costing,
history and notes (the Log on jobs, people and companies, and a small log on their documents) each live in a folder here. Each folder has:

- `base.ts`: the plugin without its screens, with `definePluginBase()`: its id, what it needs,
  the records it owns, its contracts and its skills. No React, so the agent server can load it.
- `index.tsx`: `definePlugin({ ...base, ... })` adding the menu, pages and tabs (see `sdk.ts`).
- `tools.ts` (optional): tools for AI agents (see [`docs/agents.md`](../../docs/agents.md)).

The app lists every plugin in `index.ts`; the agent server lists their bases in `bases.ts`.

## What a plugin can add

| Option            | What it does                                                            |
| ----------------- | ----------------------------------------------------------------------- |
| `nav`             | Menu entries (group `work`, `records` or `insights`, sorted by `order`) |
| `routes`          | Pages                                                                   |
| `jobTabs`         | Job views at `/jobs/:id/:tab`, grouped by `components/JobNavigation.tsx`                    |
| `jobSummary`      | Rows in the Money card on a job's Overview (render `<SummaryRow>`)      |
| `accountSections` | Sections on a company's page                                            |
| `jobActions`      | Buttons at the top of a job's page                                      |
| `jobOverview`     | Cards on a job's Overview, after Money (gets `go(tab)` to open a tab)   |
| `partyActions`    | Buttons at the top of a person's or company's page                      |
| `partySections`   | Sections beside Documents on a person's or company's page               |
| `recordActions`   | Buttons at the top of any record's page: a job, person, company or document (gets `collection` and `id`; History uses it) |
| `recordSections`  | Sections on a document's page, after its Activity, never in its Document view or print (gets `collection` and `id`; Notes' log uses it) |
| `homeStats`       | Figures at the top of Home (render a `<Stat>`)                          |
| `homeLists`       | Cards in Home's side column, above Activity                             |
| `quickAdd`        | Entries in Home's New menu (`label`, `icon`, and the form to open)      |
| `settingsPages`   | Pages in Settings (`label`, `icon`, `order` among General 10 … Data 60, and the page) |
| `documentViews`   | Views beside the documents on the Documents page and a job's Documents tab, in its **Documents \| …** switcher (`label`, and the view, given `job` on the tab); the choice is kept in the address (`?view=`, `doc-view` on the tab). Documents: Packages |
| `attachmentSources` | Somewhere else files on a record can come from, beside Attach files: its button, its id `prefix`, and how to open one (Files: Link from Dropbox) |
| `uploadTarget`    | Where new attachments go instead of BuildTrack's store, given the record and its job; a file it doesn't take is stored as before (Files: the job's Dropbox folder) |
| `attachmentKinds` | Its records that take attachments (`collection`, plural `label`), so a plugin that sends them elsewhere can let the company choose where each kind goes |
| `costEntries`     | Its share of the **costs/v1** contract (below)                          |
| `waiting`         | Its share of the **waiting/v1** contract: Home's lists (below)          |
| `scopeGroups`     | Its share of the **scope/v1** contract: lines to copy (below)           |
| `fileUses`        | Its share of the **fileUses/v1** contract: the stored files its records hold (below) |
| `documentKinds`   | Its share of the **documents/v1** contract: kinds of document (below)   |
| `dataSources`     | Its share of the **sources/v1** contract: named data for documents (below) |
| `payable`         | Its documents take payments (`src/core/payable.ts`); agents can read `payments` while it's on |
| `filesInUse`      | Stored files its records still use, so they aren't cleaned up           |
| `jobProgress`     | How far along a job is, when it knows better than the job's own figure   |
| `collectionNotes` | Its own lists in plain words, for Settings → Data (`after` places a row) |
| `removeParty`     | Tidy its records when a person or company is deleted                    |
| `sample`          | Its sample records (see `src/seed.ts`), skipping any whose job isn't there |
| `requires`        | Other plugins it needs; it's turned off while any of them is off        |
| `role`            | Plugins with the same role replace each other; Settings offers a choice |
| `core`            | Always on                                                               |
| `collections`     | The lists agents can read while it's on: its own, or core's it's the way into |
| `skills`          | Know-how for AI agents, which each company can change (Settings → Agents) |

`filesInUse` and `removeParty` run for every installed plugin, on or off, so turning a plugin
off never loses its data.

Pages draw what plugins put in their places with `useSlot('partySections')` (`registry.ts`):
the entries of the plugins that are on, by `order`. A page never reads another plugin's records
to show them: Tasks puts its Task button, open tasks and "My tasks" on jobs, people, companies
and Home this way, so with Tasks off those pages don't mention tasks at all.

## Contracts: how plugins share data

Plugins don't read each other's records. When one needs to know about another's, they agree
on a contract in `sdk.ts`, and the kernel collects it from whichever plugins are on
(`registry.ts`).

**costs/v1** (`CostEntry`): an amount a job is expected to cost or has cost.

- Budgets provides `budget` entries (approved lines, at cost, with their price).
- Bids provides `committed` entries (awarded bids).
- Bills and Expenses provide `actual` entries (with how much is paid).
- Job costing reads them all with `costEntries(db, jobId)` and decides how to report.
- Bids also reads `budget` entries, to compare bids with what was budgeted.

So job costing works with any budgets, bids or bills plugin that provides these entries, and
any of them can be rewritten without touching the others.

**waiting/v1** (`WaitingItem`): a document waiting on someone, for Home. Invoices fills
`unpaidInvoices`, Budgets `unsignedOrders` and Bills `draftBills`; Home reads them with
`waiting(db, list)` and shows a list only while a plugin that fills it is on.

**scope/v1** (`ScopeGroup`): a job's lines that can be copied into another document as items to
price. Budgets provides each live budget's lines; Bids reads them with `scopeGroups(db, jobId)`
to import items into a bid package.

**fileUses/v1** (`FileUse`): a stored file one of a plugin's records holds, once per record, with
the kind of record (which the Files page groups by), its name, job, party and page. Bills provides
bills' attachments, Bids its packages' attachments and bids' quotes, and Budgets signed copies; the
Files plugin reads them with `fileUses(db)` and never reads their lists. A plugin whose records
hold files provides both this and `filesInUse`: this lists them while it's on, `filesInUse` keeps
them whether it's on or off. A file linked from Dropbox instead of uploaded is listed the same
way: its `fileId` starts with `dropbox:` (`isLinked` in `src/data.ts`), and the Files page lists
it as that Dropbox file.

**documents/v1** (`DocumentKind`, `src/core/documents/kinds.ts`): a kind of document its records
make. Budgets registers `proposal` and `change-order`, Invoices `invoice`, Bills `bill` and Bids
`bid-package`; each says which list its records are in, how to build its `DocumentModel`, and
how its records appear in a list (`refs`: name, party, status and amount, by its own rules). The Documents
page, a job's Documents tab and the Documents on a person's or company's page list them all with
`documentRefs(db, documentKinds(plugins))`, so a kind whose plugin is off isn't listed or offered.
`findDocument` finds one by kind and id or number. A kind's id is stable: filters use it, and
`DocumentModel.kind` is set to it.

**sources/v1** (`DataSource`, `src/core/documents/data.ts`): named data a company's own document
pages can show, worked out by the rules of whoever knows the facts. Budgets offers `scope_by_area`,
`allowances`, `payment_schedule`, `agreement_price` and `contract_summary`, Invoices `billing_summary`, Jobs `job_summary`, Schedule
`schedule_milestones`, and core `signatures`. Each says what it holds in `fields` (text, a list of
rows or a group) and returns exactly that, every value a string already formatted the way documents
format it, so a template never formats or computes. `build(db, at)` is given the job and, when
there is one, the document with its model built once (`dataAt`); it returns undefined when it needs
a document it wasn't given. `dataSources(plugins)` lists core's and those of the plugins that are
on. Merge fields (`mergeFields`, `src/core/documents/merge.ts`) are the facts any page can name
(`company`, `customer`, `party`, `job` with its About, `document`, `today`, `sender`), described by
`MERGE_FIELDS` the same way. Agents read both with `document_data`. Pages draw them
(`src/documents/pages.ts`): a written page names fields and places a source's block, and each
source has a data page; Standard has a data page and a block for every source here
(`src/documents/standard/data-pages/`, `blocks/`), so a new source should come with both, or its
data page and block are just the kit's to write. A source's id is stable: pages name it.

## Who owns which data

Data more than one plugin needs is core's: it's in the `Db` type (`src/data.ts`) and anything
can read it. Data only one plugin needs is that plugin's alone:

- its list isn't in `Db`. The plugin declares its own view of the data in `types.ts`
  (`ScheduleDb = Db & { scheduleEntries: ScheduleEntry[] }`), reads the store through it
  (`useStoreOf<ScheduleDb>()`), types its base with it (`definePluginBase<ScheduleDb>`) and its
  agent tools too (`const defineTool = toolsFor<TasksDb>()`, `src/agent/sdk.ts`);
- so any other code that reads or changes the list doesn't type-check. What others need from it,
  they get through a contract or a slot (the job page shows progress through `jobProgress`;
  Tasks draws its open tasks on other pages through `partySections`, `jobOverview`…);
- it names the list in `collections` and describes it in `collectionNotes` (for Settings → Data).
  Every list in any plugin's `collections` always exists (`ALL_LISTS` in `src/seed.ts`), and is
  saved and synced like core's.

The Schedule owns `scheduleEntries`, Tasks owns `tasks`, Bids owns `bidPackages` and `bids`, and
Files owns `fileTags`, `fileTaggings`, `fileLinks` and `fileRefs`, and Documents owns `packages` and
`packageParts` (draft packages, changed only through its `packages.ts` rules; a file in a package
is one a record of the job holds, read through fileUses/v1) this way. Job costing
gets awarded bids as costs/v1 `committed` entries, and a bill keeps the `bidId` of the award it was
made against: core's bill rules carry that field but never read Bids' lists.

Core's data with rules of its own lives in a core area, `src/core/<area>/`: its types, rules and
sample records. Budgets, invoices and cost codes are in `src/core/money-in/`, bills and expenses in
`src/core/money-out/`, and the Budgets, Invoices, Bills, Bids and costing plugins import their rules
directly. An area isn't a plugin: it's always on and Settings →
Plugins doesn't list it. `src/core/areas.ts` lists the areas with the data hooks that run whatever
is on (`sample`, `filesInUse`, `removeParty`); their samples come before every plugin's. What
depends on a plugin being on stays with that plugin, even when core's rules work it out: Budgets
lists `budgets` and `budgetLines` in `collections` (so agents read them only while it's on) and
provides costs/v1, scope/v1 and waiting/v1 with core's `budgetCostEntries`, `budgetScopeGroups` and
`unsignedBudgets`. Invoices, Bills and Expenses do the same for their lists, `payable`, costs/v1 and
waiting/v1. Core imports no plugin and no React (the agent server runs its rules).

To move a list out of `Db`: add the view to the plugin's `types.ts`, remove the list from `Db`
and `LISTS`, run `node scripts/module-view.mjs <folder> <View>`, then fix what `npx tsc --noEmit`
reports outside the plugin. `scripts/data-compat.test.ts` (part of `npm run test:agent`) checks
that data saved by earlier versions still loads whole.

## Rules: each decided once

Rules (core's `budgets.ts`, `invoices.ts` and `bills.ts` in `src/core/`, a plugin's `bids.ts`…) are
pure functions on the data. When a change can be refused, the rule has a reason function beside it, e.g.
`whyNotAward(db, bidId)`: '' when it's allowed, otherwise the reason. The rule returns the data
unchanged when there's a reason; screens use it to disable or hide what isn't allowed; agents' tools
refuse with it (`refuseIf`). So the app and agents can't disagree about what's allowed, or why.
Jobs, people, accounts and tasks are built the same way by the forms and by agents, through
`src/jobs.ts`, `src/contacts.ts` and `src/tasks.ts` (kernel, like the forms that use them).

Generic pieces any plugin needs (dates, `plural`, document numbers, `isVendor` in `src/model.ts`;
status colours in `src/colors.ts`; `Pill`, `StatusDot`, `History` and file uploads in
`src/components/`) live in the kernel, never in the plugin that needed them first.
`npm run test:agent` starts with `scripts/boundaries.test.mjs`, which fails when a plugin imports
another plugin's files (listing it in `requires` doesn't excuse it), the kernel or core imports a
plugin, or core uses React. `node scripts/move.mjs <from> <to>` moves a file and updates every import of it.

## A company's own plugins

Companies install plugins in Settings → Plugins, from one file, without changing BuildTrack:
see [`docs/plugins.md`](../../docs/plugins.md) (`npm run plugin -- new | dev | build`, the kit in
`kit.tsx`, sandboxing in `loader.tsx`). To change BuildTrack itself for everyone, edit the plugins
here.

## Replacing a plugin

Give your plugin the same `role` as the one it replaces (job costing has `role: { id: 'costing' }`); when a role has more than one plugin, Settings → Plugins lets you pick one. To write your own:

1. Copy the closest plugin's folder, e.g. `src/plugins/costing` to `src/plugins/my-costing`.
2. Give it a new `id` (use your own prefix, e.g. `acme.costing`) and `name` in `base.ts`.
3. Change what you like. Read data from `useStore()` and other plugins' data through contracts.
   Rename its tools and skills too: names are unique across plugins.
4. Add it to the lists in `src/plugins/index.ts` and `src/plugins/bases.ts`, and its tools (if
   any) to `src/agent/plugins.ts`. `npm run test:agent` fails if the three disagree.
5. Pick it in Settings → Plugins.

To change a plugin without keeping the original, edit its folder directly.

## Not done yet

- These plugins are built into the app. A company can also install its own without rebuilding,
  sandboxed or not: see [`docs/plugins.md`](../../docs/plugins.md).
