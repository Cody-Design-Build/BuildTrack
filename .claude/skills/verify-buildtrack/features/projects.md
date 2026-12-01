# Projects

Projects groups ongoing efforts on a job or across the company with a status, owner, target date, ball-in-court waiting state, linked contacts, tasks, About, Files and Log, alongside the Tasks table and unified Waiting on queue.

## Sub-features

- `project-create` adds a job-linked or standalone company project from the New Project form.
- `project-detail` opens a project page, updates its status, adds a task under it, links a contact and writes an About or Log note.
- `project-waiting` tracks who holds the ball on a project or task and lists both under the Waiting on tab.
- `job-projects` shows a job's projects with their tasks inline and loose tasks under Other tasks on the job's Tasks tab.
- `contact-projects` lists every project a person or company is linked to or waited on for, with a button to start a new project linked to them.
- `tasks-tab` embeds the Tasks table under `/projects?tab=tasks` with Project and Waiting pills and redirects `/tasks` and `/to-dos` there.

## How to get to it (user POV)

- Choose `Projects` in the sidebar to open `/projects` (tabs `Projects`, `Tasks`, `Waiting on`).
- Click any project name in `/projects`, on a job's `Tasks` tab, on a person's or company's `Projects` section, or on a task's project pill to open `/projects/:id`.
- Choose `Project` or `Task` at the top of `/projects`, or on a job's `Tasks` tab.
- Choose `Project` in the `Projects` section of a person's or company's page.
- Choose `New` on Home, then `Project` or `Task`.
- Visiting `/tasks` or `/to-dos` redirects to `/projects?tab=tasks` (preserving `?id=` and `?types`).

## Driving it with bt

Preconditions:

- Baseline run; sample data includes `Replace Siding and Windows` (job-linked, waiting on a supplier) and `Workers Comp Audit` (company project, waiting on us); no project named `Verify Permit Submittal`.

- **List projects and switch tabs.** Run `bt goto /projects` and `bt snapshot --in main`. Both sample projects appear; `Workers Comp Audit` shows `Company`. Click `Waiting on` (`bt click --role button --name "Waiting on"`) and confirm `Replace Siding and Windows` appears under `Waiting on contacts` and `Workers Comp Audit` appears under `Waiting on us`.
- **Create a project.** Click `Projects` tab, then `bt click --role button --name Project --exact`. In `dialog:New Project`, fill `Project name` with `Verify Permit Submittal`, select `Job` `87th St. ADU`, select `Waiting on` `Waiting on us`, fill `Note (optional)` with `Finalize structural calc packet`, and click `Save`. Confirm `Verify Permit Submittal` appears in the table and in `bt db projects --where "name=Verify Permit Submittal"`.
- **Open project detail and add a task.** Click `Verify Permit Submittal` to open `/projects/:id`. Confirm the breadcrumb shows `87th St. ADU › Verify Permit Submittal`, and that `About`, `Files`, `Log` and `History` appear. Click `Task` (`bt click --role button --name Task --exact`), fill `What needs doing?` with `Verify upload stamped drawings`, confirm `Job` is locked to `87th St. ADU`, and click `Save`. Confirm the task appears under `Tasks` and toggle its checkbox to mark it done (`bt db tasks --where "name=Verify upload stamped drawings" --fields name,done,projectId`).
- **Link a contact and change status.** In the `Contacts` section on `/projects/:id`, pick a person or company, set `Contact role` to `Architect`, click `Add`, and confirm the contact appears with the `Architect` badge (`bt db projectLinks`). Change `Project status` to `Waiting` and confirm the status pill updates.
- **Check job and contact views.** Open `87th St. ADU` → `Tasks` tab and confirm `Verify Permit Submittal` renders as a card with its task inline and loose tasks appear under `Other tasks`. Open the linked contact's page and confirm `Verify Permit Submittal` appears in the `Projects` section with the `Architect` badge.
- **Check legacy redirect and Tasks tab.** Run `bt goto /tasks`, confirm the URL becomes `/projects?tab=tasks`, and check that tasks linked to a project show a clickable project pill.
- **Proof.** Run `bt reload`, re-check `bt db projects --where "name=Verify Permit Submittal"`, then `bt snapshot --in main --path projects/project-detail.aria.txt`, `bt screenshot --path projects/project-detail.png` and `bt errors`.

## Gotchas

- `Done` and `Archived` projects are hidden on `/projects` until `Show Done & Archived` is switched on (or `Done`/`Archived` is picked in the Status filter).
- Selecting a `Project` in the Task form automatically locks `Job` to that project's job (or none for a company project).
- Checking `Waiting on this contact` on a task requires choosing a contact in `With` first; clearing `With` clears the waiting flag.
- Deleting a project removes its `projectLinks` and clears `projectId` on its tasks, keeping the tasks intact as job or standalone tasks.
- Everything on `/projects`, job `Tasks`, contact `Projects` and Home's `New` → `Project` belongs to the Tasks plugin; switching `Tasks` off in `/settings?section=plugins` hides all of it without deleting stored records.
