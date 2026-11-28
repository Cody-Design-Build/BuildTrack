# Notes: the Log

The Log lets a person keep a running record on a job, person or company (and a small one on each proposal, change order, invoice, bill and bid package): calls, emails, meetings, site visits, decisions and plain notes, each with the date it happened and the other records it's about, shown newest first together with what happened to the record's documents. They can edit or delete an entry, see its History, filter by kind, and show only decisions.

## Sub-features

- `log-timeline` lists a record's notes and its activity events in one list, newest first; agent-written entries carry an `Agent` marker and a `Fix` button.
- `log-add` adds an entry from the box at the top: kind, date, text, other records to link.
- `log-links` shows an entry on every record it's linked to, each link opening that record's page.
- `log-edit` edits an entry in place; its `History` lists the creation and the edit with the earlier text.
- `log-filter` filters by kind (`Show`) or to `Decisions only`.
- `log-delete` deletes an entry from every page it was on.
- `log-off` hides every Log when Notes is switched off, and keeps the notes.
- `log-documents` a small Log card on a document's page: its notes and an entry box, no activity; the note also shows on the document's job and party. A bid package's card offers its bids to link, and shows its bids' notes.

## How to get to it (user POV)

- Open a job (Jobs, then a job's name), then the `Log` tab.
- Open a person (People) or company (Accounts): the `Log` section is below Documents.
- An entry's `Also on` links open the other records' pages, with their own Log.
- On a bill (`/bills/:id`) or bid package (`/bids/:id`), the `Log` card is below Activity. On a proposal, change order (`/budgets/:id`) or invoice (`/invoices/:id`) it's in the `Details` view, below Activity. Never in the `Document` view or in print.

## Driving it with bt

Preconditions:

- Baseline run. The sample job `2243 Lincoln - Remodel` (`j12`) has five sample notes, one written by an agent, and two Bid Request activity events. `bt db notes` lists 7 notes.

- **Open the Log.** Run `bt goto /jobs`, `bt click --role button --name "2243 Lincoln - Remodel" --exact`, `bt click --in "navigation:Job sections" --role button --name Log --exact`. `bt snapshot --in "list:Log"` lists, newest first, the articles `Email, Nov 25, 2026, Dana Cole` (with `Agent` and a `Fix` button), `Note, Nov 25, 2026, Alex Chen`, then the two `Bid Request 133-85` events, then `Decision, Nov 21, 2026, Dana Cole`, `Site visit, Nov 19, 2026, Kai Brooks` and `Call, Nov 16, 2026, Dana Cole`.
- **Add a call dated yesterday.** With `F="form:New note"`, run `bt select --in "$F" --label Kind --value Call`, `bt fill --in "$F" --label Date --value <yesterday>`, `bt fill --in "$F" --label "What happened?" --value "Verify: ..."`, `bt click --in "$F" --role button --name "Link Harper Household"` and `bt click --in "$F" --role button --name "Add to log"`. The article `Call, <yesterday>, Dana Cole` is at the top of the list, with `Also on` `Harper Household`.
- **Saved once, with both links.** `bt db notes --where kind=call` has one new record whose `about` is `jobs j12` and `accounts c1`; `bt db notes` lists 8.
- **On the customer's page.** Run `bt click --in "article:Call, <yesterday>" --role link --name "Harper Household"`, then `bt reload`. The page is `/accounts?id=c1` and its `list:Log` has the same article first.
- **Edit and History.** Back on the job's Log, `bt click --in "article:Call, <yesterday>" --role button --name Edit --exact`, change `What happened?` in `form:Edit note`, `Save`. Then `bt click --in "article:Call, <yesterday>" --role button --name History --exact` and `bt wait --text "Edited the call"`. The dialog `History` lists `Edited the call dated <yesterday>` and `Logged a call dated <yesterday>`; expanding the first shows the row `Body <earlier text> <new text>`.
- **Decisions only.** `bt click --role switch --name "Decisions only"`. Only `Decision, Nov 21, 2026, Dana Cole` remains, and no activity.
- **Delete.** `bt dialog accept`, then `bt click --in "article:Call, <yesterday>" --role button --name Delete --exact`. `bt count --role article --name "Call, <yesterday>"` prints `0` on the job and on `/accounts?id=c1`; `bt db notes` lists 7.
- **Notes off.** In `bt goto "/settings?section=plugins"`, `bt click --role switch --name "Notes on"`. On the job, `bt count --in "navigation:Job sections" --role button --name Log --exact` prints `0`; on `/people?id=p1`, `bt count --role list --name Log` prints `0`; `bt db notes` is unchanged. Click the same switch again to turn it back on (both counts print `1`).
- **A note on a document.** `bt goto /bills/bill-j12-3`. With `F="form:New note"`, `bt select --in "$F" --label Kind --value Call`, `bt fill --in "$F" --label "What happened?" --value "Verify: ..."`, `bt click --in "$F" --role button --name "Add to log"`. The bill's `list:Log` starts with `Call, <today>, Dana Cole`, `Also on` `2243 Lincoln - Remodel` and `Bayline Drywall`; `bt db notes` lists 8, the new one's `about` is `bills bill-j12-3`, `jobs j12`, `accounts v3`. The same article is first on the job's Log and on `/accounts?id=v3`.
- **A bid's note on its package.** `bt goto /bids/bp-j12-1`, fill the form as above, `bt click --in "$F" --role button --name "Link Bid from Brightline Electric"`, `Add to log`. The article shows `Also on` `Bid from Brightline Electric`.
- **Not on the document.** On `/invoices/inv-j8-2`, `bt click --role button --name Document --exact`: `bt count --role list --name Log` prints `0`. With Notes off, the four document pages have no `Log` heading.
- **Proof.** `bt snapshot --in "list:Log" --path notes-log/<step>.aria.txt`, `bt screenshot --path notes-log/<step>.png`, and `bt errors`.

## Gotchas

- `--name Edit`, `Delete` and `History` match one button per entry: always narrow with `--in "article:<kind>, <date>"` and use `--exact`. The page's own `History` button is outside the list.
- Deleting asks first. Without `bt dialog accept` the confirm box is cancelled and the note stays.
- The switch in Settings → Plugins keeps the name `Notes on` whether it's on or off; read `[checked]` in a snapshot.
- `Show` is remembered in this browser: a run that left it on `Calls` shows only calls next time. `Decisions only` is not remembered.
- History keeps a change once the data has been still for a moment (400 ms here). An edit saved within that time of adding the note is part of the same change: `History` then lists only `Logged a call …`, with the edited text. Take a snapshot or screenshot between adding and editing.
- The Log draws 50 entries, then `Show older (N more)`; a document's Log card draws 5.
- An invoice opens on `Lines` and a budget on `Lines`: their Log card is only in `Details`. `bt click --role button --name Details --exact` first.
- Sample dates are fixed in November 2026, so a note dated yesterday sorts by the real date of the run.
- An entry dated without a time sits at the moment it was written when that was the same day, otherwise at the end of its day: a note dated yesterday goes above yesterday's events.
