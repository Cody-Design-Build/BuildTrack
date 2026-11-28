# Tasks

Tasks lets a person add a to-do, tie it to a job and a due date, assign it, and mark it done from the list.

## Sub-features

- `task-create` adds a task from the New Task form.
- `task-job` ties the task to a job and shows the job's address.
- `task-done` marks a task done from its row.

## How to get to it (user POV)

- Choose `Tasks` in the sidebar, then `Task`.
- Choose `Task` at the top of a job's page, or of a person's or company's page.
- Choose `New` on Home, then `Task`.
- `My tasks` on Home links to the Tasks page.

## Driving it with bt

Preconditions:

- Baseline run; no task named `Verify walkthrough punch list`.

- **Open the form.** Run `bt goto /tasks` and `bt click --role button --name Task --exact`. A dialog named `New Task` appears with `Save` disabled.
- **Describe it.** Run `bt fill --in "dialog:New Task" --label "What needs doing?" --value "Verify walkthrough punch list"`.
- **Job and due date.** Run `bt select --in "dialog:New Task" --label Job --value "87th St. ADU"` and `bt fill --in "dialog:New Task" --label Due --value 2026-12-15`.
- **Save.** Run `bt click --in "dialog:New Task" --role button --name Save`. `bt count --role dialog` prints `0`.
- **In the list.** Run `bt snapshot --role row --name "Verify walkthrough punch list"`. The row has the textbox `Name` with the task's name, the cells `1079 87th Street` and `87th St. ADU`, the textbox `Due date` with `2026-12-15`, and `Dana Cole`.
- **Saved.** Run `bt db tasks --where "name=Verify walkthrough punch list"`. One record with `"done": false` and the job's id in `jobId`.
- **Mark done.** Run `bt click --in "row:Verify walkthrough punch list" --role button --name "Mark done"`. `bt count --role row --name "Verify walkthrough punch list"` prints `0` (the default view lists only incomplete tasks) and the toolbar's `Undo` button is enabled.
- **Saved as done.** Run `bt db tasks --where "name=Verify walkthrough punch list" --fields name,done`. `"done": true`.
- **Proof.** Run `bt reload`, repeat the `bt db` check, then `bt snapshot --in main --path tasks/task-done.aria.txt`, `bt screenshot --path tasks/task-done.png` and `bt errors`.

## Gotchas

- `--name Task` without `--exact` also matches `Edit Task Types` and every `Edit task` button.
- The page opens on the view `My Incomplete Tasks`: a task that is done, or assigned to someone else, is not in the table. Its absence there is not proof it was deleted; check `bt db tasks`.
- New tasks are assigned to the signed-in person (Dana Cole) unless you change `Assigned to`.
- The task's name and due date are editable fields in the row, so `bt text` on the row leaves them out. Use `bt snapshot` on the row, or `bt value`.
- The `Save` button in the page toolbar belongs to in-table edits, not to the New Task form.
- Everything about tasks on other pages (the `Task` buttons, `Open tasks`, `My tasks`, Home's `New` → `Task`) comes from the Tasks plugin. With `Tasks on` switched off in `/settings?section=plugins` none of it shows, but `bt db tasks` still lists every task.
