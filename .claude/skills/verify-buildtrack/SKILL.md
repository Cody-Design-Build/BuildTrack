---
name: verify-buildtrack
description: Drive the BuildTrack web app the way a person does (its own dev server on sample data, a headless browser, clicks and typing by role and label) and capture proof that a change works. Use after changing a screen, form, list or calculation, when asked to verify, prove or screenshot something in the app, or when something "doesn't work" in the browser. Not for the agent server (`npm run test:agent`) or database access rules (`npm run test:db`).
---

# Verify BuildTrack

Proves BuildTrack behaviour in the real app: start it, do what a user would do, and keep evidence. Everything goes through one helper, `bt.mjs`, next to this file. Below, `bt` means:

```
.claude/skills/verify-buildtrack/bt.mjs
```

run from the root of the folder you're working in (the repo or your worktree). Each folder gets its own run, so agents in different worktrees never share an app or data.

What a run is: a Vite dev server for this folder's code on a free port, with every `VITE_*` setting removed so it can only use sample data in the browser, plus a headless Chromium with a throwaway profile. It never touches the live database, port 5173, or anyone's own browser. Never point this skill at `npm run dev:live` or the live site.

Read [features/README.md](features/README.md) before driving: it is the map of what to verify and how, one file per feature.

## Launch

```
npm ci        # once per folder, if node_modules is missing
bt start
```

Ready when it prints `ready: http://127.0.0.1:<port>  run <id>` and the evidence folder. By then the app has rendered its sidebar with fresh sample data (12 jobs, 15 invoices, signed in as Dana Cole of Acme Design Build Co.), so it is usable, not just listening. There is nothing to migrate or seed: the app builds its sample data on first load.

Needs Playwright and a Chromium on the machine (`playwright` on the PATH, e.g. through mise or `npm i -g playwright`, then `playwright install chromium`; a system `/usr/bin/chromium` also works). `PLAYWRIGHT_MODULE` and `CHROMIUM` override where they're found. `bt start` says so plainly if either is missing.

`bt start --dropbox` runs the same app with a connected fake Dropbox behind `/api/files` (`npm run dev:dropbox`, `scripts/dev-dropbox.ts`), for the Files → Dropbox and Settings → Files screens; the data is still sample data in the browser. [features/files.md](features/files.md) has the recipes.

`bt start --pdf` runs the same app with a PDF function behind `/api/pdf` (`npm run dev:pdf`, `scripts/dev-pdf.ts`): the real function on a fake database holding fresh sample data, for Download PDF on a document's page. [features/documents.md](features/documents.md) has the recipe.

One run per folder: a second `bt start` refuses and names the run that exists. Use it or `bt stop` first.

## Doctor

```
bt doctor
```

Read-only. Run it first whenever anything looks off. Every line must be `ok`:

- the run belongs to this folder, and its dev server and browser are the processes this run started
- the server answers with BuildTrack
- the run started on the current commit (edits hot-reload, but evidence is labelled with the commit it started on, so restart after committing)
- the browser is on this run's address
- the status corner reads **This browser only**: sample data, no database. If it ever reads Connected, stop: something is pointing the app at real data.
- the data has loaded

## Drive

Elements are found by role and accessible name or by label, never by position. Get the names from `bt snapshot`.

| Command | Does |
|---|---|
| `bt goto /jobs` | Opens a page and waits for the app shell; `bt goto file:///…` opens a saved file (a kit's `preview.html`) as it is |
| `bt snapshot [--in main]` | Prints the accessibility tree: the roles and names to drive by |
| `bt click --role button --name "New job"` | Clicks |
| `bt fill --label "Job name" --value "12 Main St"` | Replaces a field's contents |
| `bt select --label Status --value "In Progress"` | Chooses in a drop-down |
| `bt type --value Patel` | Types into whatever has focus (a search box a menu just opened); with an element, types into it |
| `bt press --key Enter` | Presses a key (`Escape`, `Tab`, `Control+k` …) |
| `bt upload --css 'input[type=file]' --file path` | Attaches a file |
| `bt download --role button --name "Download kit" --path kit.zip` | Clicks what starts a download and saves the file in the evidence folder |
| `bt dialog accept` | Answers OK to the **next** browser confirm box; without it they are cancelled |
| `bt wait --text "Saved"` / `--state hidden` | Waits for something to appear or go |
| `bt text [--role row --name "Invoice 8-2"]` | Visible text of an element, or of the page's main area |
| `bt count`, `bt value`, `bt url`, `bt reload` | Count matches, read a field, current path, reload |
| `bt errors` | Console errors, uncaught exceptions and failed requests since the last `bt errors` |
| `bt db [list] [--where field=value] [--fields a,b]` | Reads what the app **saved** in the browser's storage, as JSON. Read-only. |
| `bt snapshot --path x.aria.txt`, `bt screenshot --path x.png [--full]` | Saves evidence |
| `bt screenshot --frame "<title>" --path x.png` | Saves one frame's whole document (a document's paper, by the frame's title) |
| `bt viewport --width 800 [--height 900]` | Resizes the window (it starts at 1440×900) |

Picking the element: `--role R [--name N] [--exact]`, `--label L`, `--placeholder P`, `--text T` or `--css S`; narrow with `--in "<role>:<name>"` (a dialog, a table row) and `--nth N`. Names match by substring unless `--exact`. Example: `bt click --in "dialog:New Task" --role button --name Save`.

Frames: documents are drawn in a sandboxed frame of the app's own origin. Every command looks in the page first, then inside such frames: `snapshot` shows a frame's tree under its `iframe "<title>"` line, `text` with no element adds each frame's text after the page's, `count` adds up both, and `click`, `fill`, `wait` and the rest find the element wherever it is. Frames on another origin (a sandboxed plugin's screens) stay closed.

Where things are: the sidebar is `navigation "Main"` (Home, Jobs, Tasks, Schedule, Budgets, Bids, Invoices, Bills, Documents, People, Accounts, Reports, Settings); pages are at `/jobs`, `/tasks`, `/schedule`, `/budgets`, `/budgets/:id`, `/bids`, `/invoices`, `/invoices/:id`, `/bills`, `/people`, `/accounts`, `/documents`, `/reports`, `/settings?section=general|appearance|document-templates|plugins|agents|data`. Forms open as a `dialog` named after their heading ("New Job", "New Task", "Record payment · Invoice 8-2"); status changes are a `menu` opened by the button named `Status: <current>. Change status`.

## Evidence

`bt start` prints the evidence folder: `verify.local/evidence/<run id>/` in this folder (git-ignored). Relative `--path` values land there. Every `bt` command and its result is also appended to `transcript.log` in that folder, so the transcript is the record of the actions and the snapshots and screenshots are the record of the resulting state.

A proof must:

- **Use the real path.** Click and type as a user would, from a page a user can reach. Don't write to `localStorage`, call store functions, or navigate straight to a state the UI wouldn't allow.
- **Show the action and the result,** not only a final screen: the transcript for what was done, then a snapshot (`--path`) and screenshot of the state it produced.
- **Check the side effect in a second place.** After a change, confirm it both in another view (the list after editing the detail, the job after recording a payment) and in what was saved: `bt db <list> --where …`. `bt db` is for reading only.
- **Check it survives:** `bt reload`, then look again. Data that only lives in React state passes every check except this one.
- **End with `bt errors`** reading `none`, or explain each line.
- **Say what wasn't covered.** This run uses sample data in one browser: it proves nothing about saving to Supabase, two people editing at once, sign-in, or permissions. A change to loading or saving also needs `npm run dev:live` checked by a person (edits there are real), and access rules need `npm run test:db`.

## Cleanup

```
bt stop
```

Stops exactly the dev server and browser this run started (by the process ids it recorded and the browser's own profile folder), deletes the throwaway profile in the temp folder, and keeps `verify.local/evidence/`. Run it after every attempt, failed ones included. To start from fresh sample data mid-task, `bt stop` then `bt start`.

## Helpers

`bt.mjs` is the only helper; `bt` with no arguments lists its commands. `bt status` prints the current run (address, process ids, evidence folder). The helper's driver process is loaded once at `bt start`, so after editing `bt.mjs` itself, `bt stop` and `bt start`.

Keep the map honest as the app changes: `/pstack:maintain-verification-skill`.
