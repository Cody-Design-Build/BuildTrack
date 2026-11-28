# Jobs

Jobs lets a person add a job with its customer, address and contract total, see it on the status board and in the list, and open it to see its people, money and tasks.

## Sub-features

- `job-create` adds a job from the New Job form.
- `job-customer` picks the customer from existing people and accounts while creating.
- `job-board` shows the job as a card in its status column.
- `job-list` shows the job as a row in the List view.
- `job-open` opens the job's own page.

## How to get to it (user POV)

- Choose `Jobs` in the sidebar, then `New job`.
- Choose `New` on Home.
- Open an existing job from a board card's `Open` button, a List row, or a job link anywhere in the app.

## Driving it with bt

Preconditions:

- Baseline run; no job named `9 Verify Ln - Deck`.

- **Open the form.** Run `bt goto /jobs` and `bt click --role button --name "New job"`. A dialog named `New Job` appears and its `Save` button is disabled.
- **Name it.** Run `bt fill --in "dialog:New Job" --label "Job name" --value "9 Verify Ln - Deck"`.
- **Pick the customer.** Run `bt click --in "dialog:New Job" --role combobox --nth 0`, then `bt type --value Patel`, then `bt click --in listbox:Suggestions --role option --name "Patel Household Customer"`. The customer box in the dialog reads `Patel Household` with a `Clear` button.
- **Address and total.** Run `bt fill --in "dialog:New Job" --label "Job site address" --value "9 Verify Lane"` and `bt fill --in "dialog:New Job" --label "Contract total ($)" --value 12500`.
- **Save.** Run `bt click --in "dialog:New Job" --role button --name Save`. `bt count --role dialog` prints `0`.
- **Board.** Run `bt snapshot --in main`. Under `Lead` there is a button `9 Verify Ln - Deck`, a link `Patel Household` and the text `9 Verify Lane $12,500`.
- **List.** Run `bt click --role tab --name List` and `bt text --role row --name "9 Verify Ln - Deck"`. The row reads the name, `Patel Household`, `9 Verify Lane`, `Lead`, `$12,500`.
- **Open it.** Run `bt click --role row --name "9 Verify Ln - Deck"`. `bt url` prints `/jobs?job=<id>`; `bt snapshot --in main` has the heading `9 Verify Ln - Deck`, a `navigation "Job sections"` and `People on this job (1)` with `Patel Household` as `Customer`.
- **Saved.** Run `bt db jobs --where "name=9 Verify Ln - Deck"` (one record: status `Lead`, total `12500`) and `bt db jobLinks --where jobId=<that id>` (one record with role `Customer`).
- **Proof.** Run `bt reload`, then `bt snapshot --in main --path jobs/job-open.aria.txt` and `bt screenshot --path jobs/job-open.png`, then `bt errors`.

## Gotchas

- The customer picker is a menu: the option list closes if you click or fill anything else first. Do click, type, pick as three consecutive commands.
- The dialog has two comboboxes: the customer picker (first, unnamed) and `Status`. `--nth 0` is the customer; typing into `Status` silently changes the status.
- A job saves without a customer. Check the `jobLinks` record, not just that the job exists.
- The board is the default view and the List tab is remembered per browser, so say which view you asserted.
- `Hide empty` hides status columns with no jobs; a column you expect may simply be hidden.
