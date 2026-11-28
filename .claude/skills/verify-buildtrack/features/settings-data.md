# Settings: data

Settings → Data shows what BuildTrack stores and how much of it, and lets a person download or restore a backup or start over with the sample data.

## Sub-features

- `data-summary` lists every table with its record count.
- `data-reset` replaces all data with fresh sample data after a confirmation.
- `data-reset-cancel` leaves the data alone when the confirmation is cancelled.

## How to get to it (user POV)

- Choose `Settings` in the sidebar, then `Data` in the settings sections.
- Go to `/settings?section=data`.

## Driving it with bt

Preconditions:

- Run started and healthy. The run has one change on top of the sample data: do the `task-create` steps of [tasks.md](./tasks.md) first, so there are 6 tasks instead of 5.

- **Open.** Run `bt goto "/settings?section=data"`. The heading `Your data` appears, and the text says everything is saved in this browser's own storage.
- **Summary.** Run `bt text --role row --name tasks`. The `tasks` row shows `6`; `bt db` prints `tasks: 6 records`.
- **Cancel a reset.** Run `bt click --role button --name "Reset sample data"`. The command's output ends with `[browser confirm "Reset all data to the sample data?" -> cancelled]`. `bt db` still prints `tasks: 6 records`.
- **Reset.** Run `bt dialog accept`, then `bt click --role button --name "Reset sample data"`. The output ends with `-> accepted`.
- **Back to sample data.** Run `bt text --role row --name tasks` (shows `5`) and `bt db tasks --where "name=Verify walkthrough punch list"` (prints `[]`).
- **Second view.** Run `bt goto /tasks` and `bt count --role row --name "Verify walkthrough punch list"`. It prints `0`.
- **Proof.** Run `bt reload`, then `bt snapshot --in main --path settings-data/data-reset.aria.txt`, `bt screenshot --path settings-data/data-reset.png` and `bt errors`.

## Gotchas

- The confirmation is the browser's own confirm box, not a page dialog: it never shows in a snapshot. `bt` cancels it unless `bt dialog accept` was the command just before, and `accept` applies to one box only.
- If the confirmation text ever mentions "your company" or "everyone", the app is connected to a database. Stop: this skill must only run on **This browser only** data (`bt doctor`).
- Reset is one undoable change inside the app, but a recipe should treat the run as changed for good; `bt stop` and `bt start` for a clean slate.
- `Restore backup` takes a file through a hidden file input and also asks with a browser confirm box; `Download backup` saves a file from the browser, which this harness does not collect.
