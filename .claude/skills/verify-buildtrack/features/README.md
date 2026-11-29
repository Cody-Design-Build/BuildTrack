# BuildTrack verification map

This folder is the maintained source for verifying what people do in BuildTrack. Read this index before driving the app, then use the matching feature file as the recipe. `bt` is `.claude/skills/verify-buildtrack/bt.mjs`, run from the root of your folder (see [../SKILL.md](../SKILL.md)).

## Baseline preconditions

- `bt start` has printed `ready:` for this folder, and `bt doctor` is all `ok`, including **This browser only**.
- The data is the fresh sample data of a new run: company Acme Design Build Co., signed in as Dana Cole, 12 jobs, 15 invoices, 13 budgets, 5 tasks (`bt db` lists the counts). If an earlier recipe changed what yours depends on, `bt stop` and `bt start`.
- Never drive an app this run didn't start, and never the live site or `npm run dev:live`.

## Driving conventions

- Start each recipe from the baseline unless its preconditions say otherwise. Recipes use names containing "Verify" for what they create, so they are easy to tell from sample data.
- Find elements by role and name or by label. Run `bt snapshot --in main` (or `--in "dialog:<title>"`) to read the current names rather than guessing.
- Treat every command as literal: keep quoted names and flags unchanged.
- Sample dates are relative to today, so assert names, amounts and statuses, not dates.
- A run keeps its data until `bt stop`. There is nothing to restore afterwards: the next `bt start` is fresh.

## Proof and skip reporting

- Capture the action and the resulting state: the run's `transcript.log` records every command; add an ARIA snapshot and a screenshot of the result with `--path`.
- A change is proven in three places: the screen it was made on, a second view of it, and the saved record (`bt db`). Then `bt reload` and check it is still there.
- Finish with `bt errors`.
- Name the feature file and sub-feature id with each artifact (use them in the `--path`, e.g. `tasks/task-create.png`).
- Report a path you couldn't reach with the command you tried and what was missing. Don't report a skipped entry point as verified through another one.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph on what the user can do. It then has exactly four H2 sections, in this order:

1. `Sub-features`: short ids, one line each.
2. `How to get to it (user POV)`: every way a user reaches it.
3. `Driving it with bt`: starts with `Preconditions:`, then labelled bullets pairing each user action with the exact command and what must be seen.
4. `Gotchas`: traps that waste or invalidate a run.

Keep implementation details out: only user paths, stable names, required state, commands and observable proof.

## Features

- [Jobs](./jobs.md): create a job with a customer, find it on the board and list, open it.
- [Tasks](./tasks.md): add a task to a job, mark it done.
- [Budgets](./budgets.md): start a proposal for a job, add a priced line, check the totals.
- [Invoices and payments](./invoices.md): open an invoice, record a payment, see the status and balance change.
- [Settings: data](./settings-data.md): see what is stored and reset to the sample data.
- [Settings: document templates](./document-templates.md): download the document templates as a kit and open its preview from disk; upload an edited kit as a version, preview it on a real document, preview its written pages and data pages on any job, activate it, roll back or reset to Standard.
- [History](./history.md): open a record's History panel and see each change, who made it and its fields before and after.
- [Changes](./changes.md): every change in the company, filtered by person, people or agents, record type and day; a change opens to its records and links to them.
- [Notes: the Log](./notes-log.md): log a call on a job, see it on the customer's page, edit it, filter to decisions, delete it.
- [Notes: the About](./notes-about.md): read a job's About, edit it, see both versions in History, write a first one on a person.
- [Files](./files.md): attach a file to a bill, find it on the Files page under that bill, search, preview and download it, link it from a job's Files tab or a person's, company's or document's Files section, turn the plugin off.
- [Customer documents](./documents.md): a proposal or invoice in its Document view, sealed in a frame, in light and dark; an edit reaching the document without a reload; Print / PDF; Download PDF (`bt start --pdf`).
- [Packages](./packages.md): Customize… a proposal into a draft package, add a data page, move it first, see it saved and listed under Packages on the job and on Documents, print it, and download it as one numbered PDF (`bt start --pdf`).

Not mapped yet (drive them from a snapshot, then add a file): Schedule, Bids, Bills, Job costs, People and Accounts, Reports, Settings → General, Appearance, Plugins, Agents, the search box (⌘K).
