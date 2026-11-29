# Changes

The Changes page lists every change in the company, newest first: what it did, who made it, whether in the app or through an agent, and when. People filter it by person, by who made it (people or agents), by record type and from a day; the filters are in the address, so a filtered view can be linked and survives a reload. A change opens to the records it touched, each with its fields before and after and, when the record has a page, a link to it.

## Sub-features

- `changes-list` lists every change, newest first, 50 history rows at a time with `Load more`.
- `changes-filters` filters by `Person`, `Made by`, `Record type` and `Since`, kept in the address (`?by=&via=&type=&since=`).
- `changes-records` opens a change to its records: a heading per record, linked to its page (jobs, people, accounts, budgets, invoices, bills, bid packages), and its fields table.
- `changes-empty` says so in plain words when nothing matches.
- `changes-runs` groups an agent's or the command line's changes under their run's heading (region `Run: <agent> for <person>`, its span and count, `Show only this run`, `Undo this run`), and `?run=<id>` shows one run alone with `Show all changes`.

## How to get to it (user POV)

- `Changes` in the menu, under Insights.
- A link to `/changes` with filters in the address, from someone else.

## Driving it with bt

Preconditions:

- Baseline run. Sample records start with no history: a run's own changes are the only ones listed.

- **Three changes.** Rename a job: `bt goto /jobs`, `bt click --role button --name "235 Cedar - Pocket Door"`, `bt click --role button --name "Edit Job"`, `bt fill --in "dialog:Edit Job" --label "Job name" --value "235 Cedar - Verify Pocket Door"`, `bt click --in "dialog:Edit Job" --role button --name Save --exact`. Mark an invoice sent: `bt goto /invoices`, `bt click --role link --name "Invoice 12-3"`, `bt dialog accept`, `bt click --role button --name "Status: Draft"`, `bt click --role menuitem --name Sent`. Add a task: `bt goto /tasks`, `bt click --role button --name Task --exact`, `bt fill --in "dialog:New Task" --label "What needs doing?" --value "Verify walkthrough punch list"`, `bt select --in "dialog:New Task" --label Job --value "87th St. ADU"`, `bt click --in "dialog:New Task" --role button --name Save`.
- **All listed, newest first.** `bt click --in "navigation:Main" --role link --name Changes`, then `bt wait --text "Verify walkthrough"`. The list `Changes` has three buttons in this order: `Created task Verify walkthrough punch list`, `Invoice 12-3: Marked as sent by Dana Cole on 2243 Lincoln - Remodel`, `Edited name on job 235 Cedar - Verify Pocket Door`, each followed by `Dana Cole · in the app · Today · <time>`.
- **Filter to invoices.** `bt select --label "Record type" --value Invoices`. `bt url` prints `/changes?type=invoices` and `bt count --in "list:Changes" --role listitem` prints `1`.
- **Its records.** `bt click --in "list:Changes" --role button --name "Marked as sent"`. The change is `[expanded]` with the region `Invoice 12-3`: the link `Invoice 12-3` (to `/invoices/inv-j12-3`) and the table `Fields before and after` with the row `Status Draft Sent`.
- **Survives a reload.** `bt reload`. `bt url` still prints `/changes?type=invoices`, `bt value --label "Record type"` prints `invoices`, and the one change is listed.
- **The link opens the record.** Expand the change again, then `bt click --in "list:Changes" --role link --name "Invoice 12-3"`. `bt url` prints `/invoices/inv-j12-3` and `bt text --role button --name "Status:"` prints `Sent`.
- **Other filters.** `bt goto "/changes?via=agent"`: `No changes match these filters.` `bt select --label Person --value "Dana Cole"` puts `by=u1` in the address; `bt fill --label Since --value <tomorrow, yyyy-mm-dd>` empties the list. `Clear filters` brings back all three.
- **Records without a page.** Expand `Created task …`: the region `Task Verify walkthrough punch list` has a heading and no link.
- **Proof.** `bt snapshot --in main --path changes/invoices-filtered.aria.txt`, `bt screenshot --path changes/invoices-filtered.png` and `bt errors`.

## Gotchas

- `Record type` options are named as Settings → Data names lists (`Invoices`, `Budget lines`); `bt select` takes the visible name, and the address carries the list's own name (`type=invoices`).
- `Load more` pages by history rows, not by changes: a change of more than 50 records shows part of its records until `Load more` brings the rest into the same change. Restoring a backup in Settings → Data with many edited records makes such a change.
- Filtering by record type shows only that type's records inside each change.
- History is kept per browser in this mode: a fresh `bt start` lists nothing until you change something. Agent changes, other people and "Former member" need `npm run dev:live`, checked by a person.
- So `bt` alone never shows a run heading: every change in this mode is a person's. Run grouping and `undo_run` are tested in `npm run test:agent` and through `scripts/agent-dev.mjs` with the CLI. `/changes?run=anything` shows the empty message.
- A record deleted since the change is shown by name without a link; so is a record whose plugin is off.
