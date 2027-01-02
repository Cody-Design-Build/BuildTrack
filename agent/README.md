# BuildTrack Agent

The web app owns the employee interface. This Node service hosts the [BuildTrack harness on Pi and PiDurable](../docs/pi.md) and checks access for each employee. Its dependencies and storage are independent of the web build.

From this directory on Linux with Node 26.14 or later, run `npm ci` then `npm run demo`. Open the loopback URL printed by the service. The offline demo stores its own SQLite data under the user's local application data directory. Use a fresh external directory for BUILDTRACK_DATA to isolate a demo. Never expose the single-user server to a network.

Run `npm run check` with Chromium, bubblewrap, Poppler, ImageMagick and Python available. Set CHROMIUM_PATH if necessary. The pricing test runs a synthetic calculator in the sandbox. From the repository root, install the web dependencies and run `node scripts/native-agent.mjs` for a temporary offline integration on port 5197.

## Installation boundary

Keep settings in the service manager and private data outside the checkout. The service reads process environment variables. Never put credentials in VITE variables, which ship to browsers.

- Run `node team.ts --supabase` behind a trusted TLS proxy with a dedicated BUILDTRACK_TEAM directory, BUILDTRACK_COMPANY_ID, BUILDTRACK_SUPABASE_URL and BUILDTRACK_SUPABASE_PUBLISHABLE_KEY. Preserve the host and set X-Forwarded-Proto to https. Keep worker isolation enabled. An installation needs its own membership records and employee grants.
- Set BUILDTRACK_APP_ORIGIN and BUILDTRACK_AGENT_ORIGIN to distinct HTTPS origins without trailing slashes, for example https://app.example.org and https://agent.example.org. Set the web build's VITE_WORKSPACE_URL to the latter. The optional personal gateway also needs BUILDTRACK_AUTH_ORIGIN and BUILDTRACK_OWNER_EMAIL.
- BUILDTRACK_OPERATIONS points to a separate absolute directory of approved procedures. Unset means no installed procedures. Git releases require BUILDTRACK_GIT_RELEASES=1 and BUILDTRACK_OPERATIONS_REMOTE matching that checkout's exact origin. Keep pricing scripts, policies and rates there. Optional pricing requires BUILDTRACK_PRICE_HELPER=1 and BUILDTRACK_PRICE_SHA256 set by the operator to the reviewed SHA-256 of skills/estimating/scripts/price.py. Provide rates/rates.csv and rates/policy.json under that skill. No production calculator or rates are bundled.
- BUILDTRACK_TEAM_FILES optionally selects an absolute, read-only shared mount. The [Files page](../docs/files.md#team-dropbox-from-the-hosted-agent) and chat picker share that read-only browser. Without it neither can read team files. Keep uploads, SQLite files, personal credentials, logs and backups in protected installation storage. Never copy them into a source release.

A source update does not migrate a database, deploy a worker or grant file access. Preserve the old service and its configuration until the new installation passes authenticated checks.

## Installing company skills

Use one hosted supervisor per team directory. Set `BUILDTRACK_OPERATIONS=/srv/example/operations` to a private directory readable by the service account. To install BuildTrack Operations, create `skills/buildtrack-operations/HOSTED.md` inside it with a short procedure, for example “For job status requests, verify the job, report open tasks and make no edits.” For Sub Bid Tracker, create `skills/sub-bid-tracker/HOSTED.md` with your bid review rules. Both IDs ignore desktop SKILL.md files. The existing humanizer, estimating and company-help entries use SKILL.md. Only approved IDs in [catalog.ts](catalog.ts) load. Keep each file within 64 KiB. If using skills/inventory.json, verify every dependency and reference. A missing or disabled dependency can hide a skill and its workflows.

Install the optional [Files](../docs/files.md) procedure in `skills/dropbox/HOSTED.md` under the operations directory. Use the catalog ID `dropbox`. Instruct the Agent to search workspace records with `find_files`, use `dropbox_list` only on a personal Dropbox request and confirm record IDs before calling `organize_file`. Test with **Only me · test** before enabling it for others.

For publication from Settings, use a clean Git checkout with the files committed, set `BUILDTRACK_GIT_RELEASES=1` and `BUILDTRACK_OPERATIONS_REMOTE=git@example.org:team/operations.git` matching its origin, and allow the supervisor to write local releases. Back up the Git refs. Restart the supervisor after installation. Verify [Settings → Skills](../docs/agents.md#skills) as an admin. BuildTrack Operations and Sub Bid Tracker start off. Select **Only me · test**, ask for a read-only status on a sample job, then verify another member cannot select the skill. Switch it off to end the test. Check workspace membership and the hosted URL if Settings fails to load. Check the file name, inventory and Git release if a skill is missing.

Back up skill-settings.sqlite (audiences and personal text) and skill-drafts.sqlite separately under BUILDTRACK_TEAM while the supervisor is stopped. The employee data backup excludes these root files. Restore them with the matching company, identities and private release before restarting. Losing settings restores the three legacy skills to optional and both hosted-only skills to off. Linux VPS installations use the same directory layout as a Mac mini with an absolute local path such as /Users/example/operations. The hosted worker sandbox requires Linux. Use a Linux VM on macOS. Mac mini deployment is untested.

### Workflow skills

The hosted supervisor includes [Create a New Job](../docs/agents.md#create-a-new-job) as an on-demand company skill (`create-new-job`). Update the supervisor and web client together. No extra catalog file or database migration is needed. Verify **Settings → Skills → Company skills** and try the chat starter in Read only mode. The workflow marker stays with the skill when you publish revised instructions. Legacy workflow JSON does not populate this picker.

The supervisor also includes [Design Surfaces and Views](../docs/agents.md#design-surfaces-and-views) (`design-views`). Deploy the supervisor, worker and client together. Existing published company skill revisions from before this addition are accepted only when the earlier source fingerprint matches. If your installation already has a custom skill with that ID, reconcile it with the operator before upgrading. No database migration is required for the designer.

**Design Data and Relationships** (`design-data`) is a second hosted company workflow. Use **Settings → Skills → Company skills** to review it, test revisions and control the audience separately from the view designer. Choosing **Agent → Workflows → Design Data and Relationships** supplies the workflow directly.

In a writable direct chat, a company owner can ask “Propose an Equipment collection with a tag, job, employee and service date.” Check the proposed fields and close the review without saving. A proposal contains only a schema. It grants no access and cannot submit itself. After approval, refresh the catalog before building views with the new collection. Existing fields stay in order when appending fields. If review is missing, check the current company, owner access and chat mode. Delegated and read-only sessions can discuss the design in Markdown.

**Design Actions and Workflows** (`design-actions`) helps people choose controls for connected task and collection widgets. In **Agent → Workflows**, select it and ask “Preview a task table where I can reassign a task and ask Agent about it.” Verify the temporary preview shows only the requested controls. Opening a task prompt leaves a draft to review. Close the preview without sending the draft or changing a record. If a control is missing, check the task source and its actions in the current design catalog. A saved view grants no new access.

All three designers start available to everyone in hosted workspaces. Admins can adjust each audience independently in **Settings → Skills → Company skills** and revise the instructions with company skill releases enabled. Ordinary chat can discover permitted designers on relevant requests. Designing a control never authorizes a record change or a send.

Apply the [collection migrations](../docs/custom-collections.md) before updating the supervisor, worker and browser together. The release reader checks the exact original catalog fingerprint for each previous set of designers. Resolve custom IDs that conflict with a new designer (including `design-actions`) or unrelated fingerprint changes before rollout. Never discard company edits to force an upgrade.

In a read-only sample session, ask “How would we split one transaction between two jobs?” Agent can check `read_current_page` with `{"design":true}` for the browser’s current connected sources and calculations. It should describe a proposed allocation relationship in Markdown, leaving all records, schema and permissions unchanged. If the catalog is unavailable, check the active workspace, browser version, enabled modules and role grants. A screen link alone does not provide transaction rows. The same checks apply on a Linux VPS and a Mac mini.

### Email drafting

Install `skills/humanizer/HOSTED.md` with your email writing and review rules. For example, ask Agent to compose in chat, preserve names and amounts, and flag missing facts. This registers `email-drafting` separately from the optional Natural writing skill in `skills/humanizer/SKILL.md`. For older catalog clients only, add the entry below to the `workflows` array in `workflows/catalog.json`, include the new ID in the skill inventory if used, commit both files and restart the supervisor.

```json
{"id":"draft-email-in-chat","title":"Draft email in chat","skill":"email-drafting","prompt":"Draft an unsent email in chat. Ask for missing details."}
```

The skill starts off. Select **Only me · test** and try fictional details in Read only mode. Verify the proposed subject and body in chat. No Gmail account is required. If only Natural writing appears, check the hosted filename and active release. Use permission settings to block writes. Skill instructions alone cannot enforce a read-only session.

### Review bids

Enable the Bids plugin for the company and verify the test member can read the job and package. For older catalog clients only, add this entry to the `workflows` array in the private checkout’s `workflows/catalog.json` (use `{"version":1,"workflows":[]}` for a new catalog). Commit it with the hosted procedure before restarting the supervisor.

```json
{
  "id": "review-bids",
  "title": "Review bids",
  "prompt": "Use bid_comparison on one verified package. Compare scope, exclusions and price. Leave questions unsent.",
  "skill": "sub-bid-tracker",
  "requires": ["buildtrack"],
  "context": ["job"]
}
```

Choose **Only me · test** for Sub Bid Tracker. In a read-only chat, ask Agent to review bids against a sample package with a received quote and a decline. Check the quote against the package and confirm the decline is excluded from price comparisons. A missing workflow can mean the catalog entry is invalid or the skill is outside your audience. If the comparison tool is missing, check plugin access and member permissions. No email or file connector is needed for recorded quotes.

## Optional personal connections

Set BUILDTRACK_CONNECTIONS=1 only after deploying the [connector service](../connectors/README.md) on the trusted app origin. The hosted supervisor supplies the member session. For Gmail writes, [configure the private review key](../docs/gmail.md#enable-proposal-email) on both services and ask each member to choose **Update permissions** if offered for Gmail. Local and offline workers have no connector tools.

### Hosted workspace actions

The worker calls workspace_action through its private supervisor socket. The supervisor supplies the member credential and the configured app origin. BuildTrack tools come from /mcp. Personal accounts require the [connector configuration](../connectors/README.md). The worker cannot supply an approval. The supervisor keeps pending requests in memory and accepts a single answer from the authenticated member. Choose **Show review** above the message box to return to a pending card. Google Workspace edits that require review wait up to 15 minutes and allow at least five minutes on first display. Other in-app reviews expire after 90 seconds. If a card expires, ask for a fresh proposal after checking whether the change was made. Delegated BuildTrack changes wait up to 15 minutes for the member to open the review. First display guarantees at least five minutes remaining when acknowledged by the supervisor. Opening the card never approves it or restarts the timer on subsequent visits. Stopping the conversation or signing out cancels pending reviews. Tool results and shared control labels can become part of chat history. See [Using Agent inside BuildTrack](../docs/agents.md#using-agent-inside-buildtrack) for browser limits.

The hosted supervisor creates `agent-permissions.sqlite` in the private team directory on startup. Keep that directory writable and private. No application database migration or new service is needed. The file holds member and company scoped grants, separate from chat history. A fresh installation starts without grants. Deploy the matching web client and supervisor together. For optional remembered connected reads, update the personal connector too. Existing connections keep working with single approvals until reconnected. Reconnecting assigns a new binding and invalidates previous grants. Ordinary authorized reads use the existing read route.

To check locally, run `node scripts/native-hosted-test.mjs` from the repository root with Chromium installed. It intercepts requests with sample data. On a test installation, allow sharing visible labels for one chat, repeat the request, then forget permissions and check that the next request prompts. For rollback, clear remembered permissions before restoring earlier builds. The earlier supervisor ignores the permissions file. The same setup applies to Linux and macOS. The Mac mini and live provider paths have not been verified.

For employee changes, ask Agent to find the existing contact and mark it as an employee. Resolve duplicate names before approving the edit. Crew tools use the signed-in company and the member’s Crew permissions. The hosted workspace checks each write against the permission mode for the current turn. Crew changes always require review. The sidebar includes the current view on each send. It never restricts authenticated searches or changes session links.

## External MCP delegation

Apply the agent delegation migration before upgrading the hosted supervisor. Deploy the supervisor and workers first so internal record requests select direct mode. The API process must receive the same trusted HTTPS `VITE_WORKSPACE_URL` as the web build. Allow server-to-server POST requests at `/api/delegate` on that origin with the authorization and company headers intact. This route uses a member bearer and rejects browser cookies. Back up `delegations.sqlite` with the private workspace data.

Deploy the web API last. Reconnect clients to refresh tool discovery. Verify a read-only question, the session link and a follow-up, then check that the CLI still discovers `company_overview`. See [the MCP workflow](../docs/agents.md#delegating-to-buildtrack-agent). For a rollback, restore the previous MCP handler before rolling back the supervisor.

## Employee terminal

This optional feature runs arbitrary employee code. It is off by default. Enabling it gives **every hosted workspace member with a connected account** a private shell and file storage. The chat permission setting controls Agent actions only. See [using the terminal](../docs/guide.md#personal-workspace).

1. Set up the hosted supervisor above on Linux under a dedicated non-root account. Use a patched kernel with unprivileged user namespaces and cgroup v2. Install Bash, Python 3, util-linux (script and prlimit), systemd-run and Bubblewrap with support for `--disable-userns`. Node comes from the supervisor. The runner expects a merged /usr layout. The Ubuntu configuration uses `BUILDTRACK_UBUNTU=1`, /usr/lib64 and the installation's approved /opt/buildtrack-agent/bin/bwrap. Do not disable sandboxing to resolve setup errors.
2. Run the supervisor with access to its own systemd user manager and delegated cpu, memory and pids controllers. For a persistent user service, configure lingering for the dedicated account. Verify `systemd-run --user --scope true` as that user in the service environment. Check XDG_RUNTIME_DIR and the user bus if this fails. Run `cd agent && node --test terminal*.test.ts` with the same settings. Confirm **zero skips** and passing tests before enabling access. A missing manager skips the live runner tests. Missing limits prevent shell startup. On Ubuntu x86-64 the sandbox links /lib64 to /usr/lib64 for the dynamic loader. If the service uses ProtectHome, use ProtectHome=tmpfs and BindReadOnlyPaths=/run/user/<service-uid> to expose only its own runtime directory. Set XDG_RUNTIME_DIR to that same path and order startup after user@<service-uid>.service.
3. Protect BUILDTRACK_TEAM. Provision storage and inode quotas for employee workspaces before rollout. Use project quotas or separately limited filesystems, since employees share a host service identity. The service does not enforce total disk usage. Keep workspace paths free of symlinks and nested mounts. The private directory is `$BUILDTRACK_TEAM/employees/<member-id>/workspace`. Back it up separately with the service stopped, preserving ownership and never following links. The existing employee backup only covers data/. Do not put private tools or secrets in /usr/bin or /usr/lib, which are visible read-only. The sandbox shares the host kernel. Use a dedicated Linux VM for additional host isolation.
4. Deploy the matching web build and Agent service. Set `BUILDTRACK_TERMINAL=1` in the supervisor environment and restart it. No additional provider, OAuth scope, database migration or public port is needed. The existing HTTPS proxy must accept 17 MiB JSON requests to /native/api/terminal. Unset the variable and restart to disable both manual and Agent execution. Saved files remain.
5. Use the [sample commands](../docs/guide.md#personal-workspace) as a test member. Verify a second member sees an empty directory. Confirm a declined Agent command creates no file. If the button is missing, check hosted sign-in, Codex connection and supervisor settings, then reload. If the shell exits immediately check the service account, cgroup delegation and Bubblewrap path. Native macOS is unsupported. A Linux VM on a Mac mini and production VPS configuration are untested.

Each member can run one interactive shell and one approved command concurrently. Each process tree gets one CPU, 512 MiB of memory, 64 tasks and a 64 MiB file size limit. The interactive shell ends after 30 minutes, 2 MiB of output or 45 seconds without client contact. An Agent command has 60 seconds and 64 KiB of output. Each starts with a clean environment, no external network, no supervisor socket and only /work as persistent writable storage. Commands can change any of that member's files. These limits do not reserve capacity across members. Size the host for expected concurrency.

### Automatic storage provisioning

For installations with a dedicated filesystem per employee, set `BUILDTRACK_TERMINAL_REQUIRE_MOUNT=1` on the hosted supervisor and restart it. Leave it unset for installations using directory quotas. No database migration is needed. The setting requires a different filesystem device from the employee home. A same-device bind mount does not qualify.

Have a host storage service watch `$BUILDTRACK_TEAM/employees` for new member directories and reconcile them on startup and periodically. Mount a separate, size-limited filesystem at each member's empty `workspace` directory, visible in the supervisor's mount namespace and writable only by its service account. Never mount over existing files. Preserve volumes across restarts and include new mounts in backups. The supervisor has no mount privileges.

Test with a sample member. Before mounting, file access and shell startup should report that storage is not ready. After mounting, retry and create a sample file. Verify it survives a restart. If access remains blocked, check available disk space, ownership and the device numbers inside the service namespace. Keep the guard enabled during storage outages.

## Hosted personal memory

Deploy matching web and Agent versions with the existing hosted team configuration. No additional service, registration or migration is needed. The supervisor creates `$BUILDTRACK_TEAM/employee-memory.sqlite` outside employee workspaces. Restrict the team directory to the service operator. Include this file and any SQLite sidecars in protected backups with the supervisor stopped. Backing up employee files alone misses these settings.

Follow the [personal memory check](../docs/context.md#personal-memory-in-hosted-agent) with a sample preference. Verify a second employee cannot see it, then remove it. For save errors check team directory write access and reload Settings. The hosted Linux configuration is the target. A Mac mini hosting a Linux VM has not been verified.
