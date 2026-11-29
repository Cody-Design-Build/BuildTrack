# Plan: managed Dropbox (Files plugin, phase 2)

The plan for the Files plugin's second phase, written 2026-11-29 from David's decisions. It builds
on what [docs/files.md](../files.md) describes as built today. Where the two disagree about what
comes next, **this plan wins**.

## What David decided

1. **Always managed.** One Dropbox connection per BuildTrack company, set up by the **account owner
   only**, meant for a team Dropbox. Sharing outside BuildTrack is Dropbox's business.
2. **Any folder can be the top folder**, including the top level of the team Dropbox. Setup can also
   **create** a new folder for it, named anything, defaulting to **BuildTrack**.
3. **Don't move existing folders or files.** No adopt or migrate flow. Setup only creates folders
   or points at existing ones.
4. **Files added from outside BuildTrack go into an ingest queue** and get registered there.
5. **A robust metadata system:** deep (nested) tags, plus company-defined fields (toggle,
   single-select, multi-select and more).
6. **Filename rules:** a setting that enforces names on **registered** files, decided by a system
   of rules over their tags, record links and fields. For example, a file linked to a job has the
   job's name in it.
7. **Managed folders carry identifiers, an `AGENTS.md` and a `README.md`.**
8. **The managed folder rights itself:** structure re-formed, registered files given their rule
   names back.
9. **Enforcement is a steward first** (a long-running client signed in as a person), not a
   server credential. **How the steward works needs more thought**, so PR 3 is deliberately a
   skeleton and its open questions are listed.

## Ground rules for every PR

- **Rules are pure functions**, decided once and used by the app, agents, the CLI and the steward:
  `planRepairs(...) → Repair[]`, `nameFor(...)`, `whyNot…(...)`. Runners only apply plans.
- **Nothing is ever deleted or overwritten in Dropbox.** Moves and renames happen only inside
  **Managed** zones, only to registered files and BuildTrack's own folders, and every one is in
  History and can be undone.
- **Unregistered files are never moved or renamed.** They're queued.
- **The web app reports and offers one-click fixes; only the steward repairs automatically.**
  One automatic writer means no two processes fight over a folder. With no steward running,
  nothing is fixed automatically, and the app says so.
- **The server still holds no Supabase secret key.** The steward signs in as a person through
  the CLI's existing OAuth login (`cli/src/credentials.ts`).
- Every PR that touches `supabase/migrations/` waits for David's `npm run db:push`, with **no
  auto-merge**. Others auto-merge when checks pass.
- Coordinate with open PR **#103** (agent file tools): land it first, then extend its tools in
  each PR below.

## Concepts

**Top folder (root).** One per connection: a Dropbox folder id, or the team space's top level
(no id; the path `""` with the Path-Root header, so it needs a special value, e.g.
`{ kind: 'team-root' }`). Replaces today's four separate `roots` (jobs, customers, vendors,
company), which become **role folders** chosen or created *inside* the top folder. The template and
job folders keep working against the Jobs role folder.

**Zones.** Every folder under the top folder has a level, inherited by its subfolders unless set:

| Level | Browse / search / link | Ingest queue | Metadata | Filename rules | Structure repair |
|---|---|---|---|---|---|
| Managed | ✓ | ✓ | ✓ | ✓ | ✓ |
| Registered | ✓ | ✓ | ✓ | ✓ | |
| Watched | ✓ | | links and tags only | | |
| Ignored | hidden from everyone | | | | |

Folders BuildTrack creates start as Managed, and existing folders start as Watched. The owner raises
or lowers levels in Settings. This replaces the "chosen folders" idea in `confine.ts`: confinement
becomes "under the top folder and not Ignored".

**Registry entry.** One per file BuildTrack knows in a Registered or Managed zone, with status
`queued` | `registered` | `dismissed` | `missing` | `detached`. Registered files have links, tags,
field values and a rule name. This grows into today's `fileRefs` + `fileTaggings` + `fileLinks`.

**Guide files.** Each Managed folder that is a zone root, a role folder or a record's folder (job
folders) gets:
- `README.md` for people;
- `AGENTS.md` for agents, whose YAML front matter is the identifier:
  `buildtrack: { company, folder, role, record }`.

Both are generated from settings and never hand-edited; the steward rewrites them when they drift.
Template subfolders (Photos, Plans) get none, to keep phone browsing clean. A copied folder is
recognised because its `AGENTS.md` names a folder id that isn't its own: it's flagged, never
adopted.

## The PRs

### PR 1: owner-only setup, and any folder as the top folder *(migration)*

- **Migration:**
  - `connect_files`, `set_file_roots` and `disconnect_files` require the **owner**, not owner or
    admin.
  - `roots` jsonb gains `top` (a folder or team root) and keeps role folders under it.
  - Additive. Read old rows as "top = the common parent of the old roots, or each old root as a
    role". The plan decides; keep old connections working.
- **Settings → Files:**
  - **Top folder** with **Choose folder…** (the picker from #106, which now offers the team
    space's top level as "Whole team Dropbox") and **Create new folder…** (name, default
    `BuildTrack`, and where, default the team space top).
  - Role folders inside it: choose existing or create.
  - Nothing existing is moved. Creating at the team space top can be refused by Dropbox team
    settings: say so and offer to choose a location.
- **Server:**
  - a `create_top` op (`files/create_folder_v2`, confined to the connected account);
  - `confine.ts` learns the team-root top (every path is inside it);
  - `status` reports the top folder.
- **Tests:** `files.test.ts` (fake Dropbox): owner sets a top folder, admin refused, create with a
  default and a custom name, team-root top, old-shape rows still load. `test:db` for the owner-only
  functions.

### PR 2: zones

- **Data:**
  - `fileZones`, a plugin `Db` list (small: one record per folder whose level was set):
    `{ id: 'dropbox|<folder id>', folder, level }`.
  - `zoneOf(path, zones, top)` is a pure rule: the nearest set ancestor, otherwise the default.
- **Settings → Files:** a folder tree under the top folder with a level menu per folder and the
  inherited level shown faintly. Ignored folders vanish from Files for everyone, agents included.
- **Server:** `confine` drops Ignored. The zones come with each request from the connection's
  company data (the server reads them with the person's token, like the roots).
- **Tests:** inheritance, Ignored hidden from list, search, file, link and thumbnails, and a
  member can't see an Ignored folder by id.

### PR 3: the steward skeleton *(migration)*

The aim is to make the steward real early, with almost no rules, so every later PR plugs a rule
into it.

- **Migration:** a `file_stewards` table:
  - columns: company, holder label (machine and person), `holder_user`, `lease_until`, `last_pass`,
    `last_result` jsonb;
  - `claim_steward(ttl)`, `heartbeat_steward()` and `release_steward()` (security definer, company
    members, only the user the owner designated);
  - `designate_steward(user)` (owner only).
- **CLI:**
  - `buildtrack steward [--once] [--dry-run] [--interval 60]`:
    - claims the lease;
    - each pass reads the plan (`planRepairs`) and applies it through `/api/files` ops;
    - heartbeats;
    - releases on exit.
  - It holds its own Dropbox change cursors **in memory or on disk**, which also settles where
    cursors live.
  - `--dry-run` prints the plan and writes nothing; it's the default for the first run.
  - Each pass that changes anything is **one agent-style run**, so the existing `undo_run`
    (#72) undoes a whole pass.
- **First rule:** guide files: `README.md` and `AGENTS.md` present and current in every Managed
  folder that should have them. This needs a server op to write a small text file into a Managed
  folder (upload exists; confine it to Managed zones and guide file names).
- **Settings → Files → Steward:**
  - who's designated;
  - running or not, on which machine, last pass and what it did;
  - "Not running: nothing is being fixed automatically".
- **Tests:** a lease two stewards can't both hold, lease expiry, dry-run writes nothing, a guide
  file deleted in the fake Dropbox comes back, and the undo of a pass.
- **Needs more thought (David):** see "Steward: open questions" below. The skeleton should avoid
  committing to answers it doesn't need.

### PR 4: registry storage (on-demand records) *(kernel change; likely a migration for an index)*

The registry can reach tens of thousands of entries, and today every record loads into every
browser (`Db`). So per-file lists must stay out of the browser's full load while keeping what
records give for free: History, undo, `updated_by`, sync and RLS.

- **Proposal: on-demand lists.** A plugin marks a collection `load: 'query'`. Its rows live in
  `records` like every other record (so History and undo work), but `cloud.ts` doesn't load them
  at start. The plugin queries them by an indexed field (file id, job, tag) through a small API,
  and the server tools do the same.
  - Candidates: `fileEntries` (was `fileRefs`), `fileTaggings`, `fileLinks`, `fileValues`.
  - Definitions (tags, fields, rules, templates, zones) stay normal lists.
- Migrate today's `fileRefs` / `fileTaggings` / `fileLinks` in `readyDb()`, additively (keep
  reading the old lists until nothing writes them).
- **Spike first:** confirm `records` can be filtered efficiently (an expression index on
  `(company_id, collection, data->>'file')` etc.), that History and undo work for rows the browser
  never loaded, and what the agent server's `loadCompany` does with them. If it doesn't work, the
  fallback is a dedicated `file_entries` table with its own history.
- **Tests:** `data-compat.test.ts` (old data still loads), undo of an on-demand record, and a
  browser start time that doesn't grow with entry count.

### PR 5: ingest queue and registration

- **Detection:** a new file in a Registered or Managed zone that has no entry and that BuildTrack
  didn't upload becomes a `queued` entry, created by the steward's pass (and by the web app's
  change check, which may create queue entries since that writes nothing in Dropbox).
- **Files → Inbox:**
  - each queued file with a thumbnail, where it landed and when;
  - choose links (job, person, company, document), tags and fields;
  - **Register** (one or a batch) or **Dismiss** (stays where it is, never asked again).
- Registering doesn't rename or move by itself; PR 7's filename rules do that when they're on.
- Uploads through BuildTrack (Files, attachments, Link from Files on new uploads) are registered
  at upload and skip the queue.
- **Agent tools:** `inbox`, `register_file`, `dismiss_file`.
- **Tests:** new files from outside are queued, BuildTrack's uploads aren't, Watched zones are
  ignored, a batch register, and dismissed files stay dismissed.

### PR 6: metadata fields and deep tags

- **Deep tags:** `FileTag.parent`. Filtering by a tag includes its descendants. Settings shows a
  tree; drag to nest.
- **Fields:** `fileFields` definitions with `{ id, name, type: 'toggle' | 'single' | 'multi' |
  'text' | 'number' | 'date' | 'record', options?, appliesTo? (tags or zones), required? }`.
  Values live in on-demand `fileValues` records (`${file}|field:${id}`, one per file and field, so
  two people editing different fields don't collide).
- Files page: filter and group by fields and tags, saved views, and a panel to edit values.
- **Agent tools:** `set_file_fields`, field definitions in the Files skill.
- **Tests:** each field type round-trips, required fields block registration with a reason
  (`whyNotRegister`), and tag descendants filter correctly.

### PR 7: filename rules *(David's priority among the rules)*

- **Rules as data:** `fileNameRules`
  `{ id, name, priority, when: Condition[], pattern, enabled }`.
  - **Conditions:**
    - has tag (or a descendant);
    - linked to a record of a collection, or a specific record;
    - field equals / includes / is set;
    - zone or folder;
    - file type or extension.
  - **Pattern tokens:**
    - `{job.name}` `{job.number}` `{job.address}`
    - `{customer.name}` `{vendor.name}` (through links)
    - `{tag:<parent tag>}` (the child tag chosen under it)
    - `{field:<id>}`
    - `{date:<source>:<format>}` (modified, registered, or a date field)
    - `{title}` (defaults to the original name without extension)
    - `{seq}` and `{ext}`
  - **The first enabled rule by priority whose conditions match wins.** No match leaves the name
    alone.
- **Pure rule:** `nameFor(db, entry, rules)` returns the name, the rule, and problems:
  - characters Dropbox or Windows refuse;
  - over the path limit (`PATH_MAX` in `folders.ts`);
  - a name another file in the folder has, which adds ` (2)`;
  - a token with no value (for example, no job linked).

  It also normalises: trim, collapse spaces, and an optional case style.
- **The enforcement setting:** off / suggest / ask / automatic, for registered files only.
  - Turning it on (or editing a rule) shows **a preview of every rename** first ("214 files
    would be renamed").
  - Automatic renames are done by the steward. Ask puts them in a "Proposed renames" list in the
    app.
  - Changing a job's name, or a link or field that's in a pattern, re-plans the affected files.
- **Rename wars:** when someone renames a registered file in Dropbox, the next pass renames it
  back (if automatic) and logs "Renamed … back to …". **Keep their name** sets the file's `{title}`
  override so the rule produces it.
- **Grace period:** skip files modified in the last 10 minutes.
- **Agent tools:** `preview_names`, `apply_names`, and rule definitions in a "file naming" skill.
- **Tests:** a token table, priority order, collision suffix, the path-limit refusal, the
  preview count, a ripple after a job rename, keep-their-name, and the grace period.

### PR 8: structure rules and folder health

- For Managed zones, `planRepairs` adds:
  - missing role, record or template folders recreated;
  - BuildTrack's own folders renamed back to their pattern names;
  - registered files moved back into their record folder or rule subfolder;
  - a registered file deleted: marked missing with **Restore** (`files/restore`); automatic
    restore is a setting, off by default;
  - a registered file moved out of the top folder: detached, with **Bring it back**;
  - copies (a duplicate `AGENTS.md` identity) flagged.
- **Files → Folder health:** the plan as a list. Fix one or **Fix all safe** from the app, as a
  person; ignore a finding (reuses `folderIgnores`). The folder check (#101) becomes a view of
  this plan.
- **Server ops** for move and rename, confined to Managed zones and registered or BuildTrack-made
  items. Update `dropbox-scopes.test.ts`: its "no move route" check becomes "moves only through
  these confined ops". `files.content.write` already covers move, rename and restore.
- **Tests:** each repair on the fake Dropbox, nothing unregistered ever moved, nothing outside a
  Managed zone touched, the grace period, and undo.

### PR 9: the steward's agent layer

- `buildtrack steward --agent` runs an agent harness alongside the rules. Default is the Claude
  Agent SDK, with the company's BuildTrack MCP tools, its skills, and the `AGENTS.md` of the
  folder being worked in.
- **Jobs:**
  - work the Inbox: suggest links, tags and fields from file names, folders and contents;
  - write proposals the app shows as "The steward proposes…" for a person to accept, or register
    directly when the company allows it.
- **Skills:** "file the inbox" and "keep the folders tidy", in the Files plugin's `base.ts`,
  editable per company like other skills.

### Later (not in this plan)

- The folder index for Watched zones (fast browsing and search of everything): a
  server-side table of names and paths, kept fresh from Dropbox's change feed.
- Placement rules (where a registered file lives), on the same engine as filename rules. PR 8
  covers the basics through templates.
- Running the steward in the cloud for the hosted version.
- Mirroring fields to Dropbox file properties.

## Steward: open questions (needs more thought, per David)

1. **Where it runs for CDB:** an office PC, a small always-on box, or a cloud VM? It's only a
   client of `/api/files` and MCP, so it doesn't need the Dropbox desktop app. Watching the local
   Dropbox folder is a later speed-up, not a requirement.
2. **Who it signs in as:** the owner, or a dedicated BuildTrack member for the
   steward? A dedicated member makes History read "Steward renamed…" and
   keeps David's own sign-in out of it. That needs an invite and a seat.
3. **What happens when the lease holder vanishes:** another machine takes over after the lease
   expires (2 minutes?), and the app warns after how long without a pass?
4. **The agent layer's model and API key:** the company's own Anthropic key, held where? It's
   billed to the company. It's off unless configured.
5. **Automatic vs propose:** which repairs the steward may do automatically by default. The
   proposal: guide files and missing folders are automatic; renames and moves follow each rule's
   setting; registrations are always proposals unless the company opts in.
6. **Pace:** passes every 60 s? A cap on Dropbox calls per pass, within the Files throttle?
   Catching up after a long time offline?
7. **Visibility:** a "Steward activity" feed, or History filtered to the steward's runs?

## Order and dependencies

1. PR 1 (top folder): needs `db:push`.
2. PR 2 (zones).
3. PR 3 (steward skeleton): needs `db:push`.
4. PR 4 (on-demand registry storage): a spike, then the change, maybe with `db:push`.
5. PR 5 (ingest queue).
6. PR 6 (fields and deep tags).
7. PR 7 (filename rules).
8. PR 8 (structure rules and folder health).
9. PR 9 (steward agent layer).

PRs 6 and 7 can run in parallel once 5 is in. PR 3 can start in parallel with PR 2.
