# History

History lets a person open any record's page (a job, person, company, budget, invoice, bill or bid package), choose `History`, and see each change to that record, newest first: what it did, who made it, whether in the app or through an agent, and when. A change opens to its fields before and after.

## Sub-features

- `history-button` puts a `History` button at the top of every record's page, whichever plugins are on.
- `history-list` lists the record's changes with description, who, how and when.
- `history-fields` opens a change to a table of its fields, before and after.
- `history-survives` keeps changes across a reload (this browser's own history when there's no database).

## How to get to it (user POV)

- Open a record's page (from Jobs, People, Accounts, Budgets, Invoices, Bills or Bids), then `History` at the top.

## Driving it with bt

Preconditions:

- Baseline run. Sample records start with no history: a run's own changes are the only ones listed.

- **Make a change.** Run `bt goto /invoices`, `bt click --role link --name "Invoice 12-3"`, `bt dialog accept`, `bt click --role button --name "Status: Draft"` and `bt click --role menuitem --name Sent`. `bt text --role button --name "Status:"` prints `Sent`.
- **Open History.** Run `bt click --role button --name History --exact`. A dialog named `History` lists one change, a button reading `Invoice 12-3: Marked as sent by Dana Cole on 2243 Lincoln - Remodel` then `Dana Cole · in the app · Today · <time>`.
- **Its fields.** Run `bt click --in "dialog:History" --role button --name "Marked as sent"`. The button is `[expanded]` and the table `Fields before and after` has the row `Status Draft Sent`.
- **Saved.** Run `bt db invoices --where id=inv-j12-3 --fields number,status`. `"status": "Sent"`.
- **Survives a reload.** Open a job (`bt goto /jobs`, `bt click --role button --name "235 Cedar - Pocket Door"`), `bt click --role button --name "Edit Job"`, `bt fill --in "dialog:Edit Job" --label "Job name" --value "235 Cedar - Verify Pocket Door"`, `bt click --in "dialog:Edit Job" --role button --name Save --exact`, then at once `bt reload`. `History` lists `Edited name on job 235 Cedar - Verify Pocket Door`, and expanded it has the row `Name 235 Cedar - Pocket Door 235 Cedar - Verify Pocket Door`.
- **Plugins off.** In `bt goto "/settings?section=plugins"`, `bt click --role switch --name "Tasks on"`, then on the job `bt count --role button --name History --exact` prints `1` (and `Task` prints `0`). Switch it back and count again.
- **Proof.** Run `bt snapshot --in "dialog:History" --path history/invoice-sent.aria.txt`, `bt screenshot --path history/invoice-sent.png` and `bt errors`.

## Gotchas

- Marking an invoice sent asks first. Without `bt dialog accept` the confirm box is cancelled and nothing changes.
- `--name History` without `--exact` can also match a change's button inside the panel; use `--exact` for the page's button.
- The panel slides in. A screenshot taken straight after the click can catch it half open: run `bt wait --text` for a row (or `No changes yet`) first.
- When the panel opens, focus is on `Close` (the list is still loading); `Tab` moves to the first change and `Enter` opens it.
- History is kept per browser in this mode: a fresh `bt start` has none. It proves nothing about history in the database (agents, other people, "Former member"); that needs `npm run dev:live`, checked by a person.
- The record's `Activity` card (on documents' Details view) is a different list: document events from the activity feed.
