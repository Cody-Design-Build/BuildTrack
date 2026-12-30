# BuildTrack Agent

The web app owns the employee interface. This Node service runs Pi Durable and checks access for each employee. Its dependencies and storage are independent of the web build.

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

### Email drafting

Install `skills/humanizer/HOSTED.md` with your email writing and review rules. For example, ask Agent to compose in chat, preserve names and amounts, and flag missing facts. This registers `email-drafting` separately from the optional Natural writing skill in `skills/humanizer/SKILL.md`. Add the entry below to the `workflows` array in `workflows/catalog.json`, include the new ID in the skill inventory if used, commit both files and restart the supervisor.

```json
{"id":"draft-email-in-chat","title":"Draft email in chat","skill":"email-drafting","prompt":"Draft an unsent email in chat. Ask for missing details."}
```

The skill starts off. Select **Only me · test** and try fictional details in Read only mode. Verify the proposed subject and body in chat. No Gmail account is required. If only Natural writing appears, check the hosted filename and active release. Use permission settings to block writes. Skill instructions alone cannot enforce a read-only session.

### Review bids

Enable the Bids plugin for the company and verify the test member can read the job and package. Add this entry to the `workflows` array in the private checkout’s `workflows/catalog.json` (use `{"version":1,"workflows":[]}` for a new catalog). Commit it with the hosted procedure before restarting the supervisor.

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

Choose **Only me · test** for Sub Bid Tracker. In a read-only chat, run **Review bids** against a sample package with a received quote and a decline. Check the quote against the package and confirm the decline is excluded from price comparisons. A missing workflow can mean the catalog entry is invalid or the skill is outside your audience. If the comparison tool is missing, check plugin access and member permissions. No email or file connector is needed for recorded quotes.

## Optional personal connections

Set BUILDTRACK_CONNECTIONS=1 only after deploying the [connector service](../connectors/README.md) on the trusted app origin. The hosted supervisor supplies a session for each read. Local and offline workers have no connector tools.

### Hosted workspace actions

The worker calls workspace_action through its private supervisor socket. The supervisor supplies the member credential and the configured app origin. BuildTrack tools come from /mcp. Personal accounts require the [connector configuration](../connectors/README.md). The worker cannot supply an approval. The supervisor keeps pending requests in memory for 90 seconds and accepts a single answer from the authenticated member. Stopping the conversation or signing out cancels pending reviews. Tool results and shared control labels can become part of chat history. See [Using Agent inside BuildTrack](../docs/agents.md#using-agent-inside-buildtrack) for browser limits.

The hosted supervisor creates `agent-permissions.sqlite` in the private team directory on startup. Keep that directory writable and private. No application database migration or new service is needed. The file holds member and company scoped grants, separate from chat history. A fresh installation starts without grants. Deploy the matching web client and supervisor together. For optional remembered connected reads, update the personal connector too. Existing connections keep working with single approvals until reconnected. Reconnecting assigns a new binding and invalidates previous grants. Ordinary authorized reads use the existing read route.

To check locally, run `node scripts/native-hosted-test.mjs` from the repository root with Chromium installed. It intercepts requests with sample data. On a test installation, allow sharing visible labels for one chat, repeat the request, then forget permissions and check that the next request prompts. For rollback, clear remembered permissions before restoring earlier builds. The earlier supervisor ignores the permissions file. The same setup applies to Linux and macOS. The Mac mini and live provider paths have not been verified.

For employee changes, ask Agent to find the existing contact and mark it as an employee. Resolve duplicate names before approving the edit. Crew tools use the signed-in company and the member’s Crew permissions. The hosted workspace checks each write against the permission mode for the current turn. Crew changes always require review. The sidebar includes the current view on each send. It never restricts authenticated searches or changes session links.

## External MCP delegation

Apply the agent delegation migration before upgrading the hosted supervisor. Deploy the supervisor and workers first so internal record requests select direct mode. The API process must receive the same trusted HTTPS `VITE_WORKSPACE_URL` as the web build. Allow server-to-server POST requests at `/api/delegate` on that origin with the authorization and company headers intact. This route uses a member bearer and rejects browser cookies. Back up `delegations.sqlite` with the private workspace data.

Deploy the web API last. Reconnect clients to refresh tool discovery. Verify a read-only question, the session link and a follow-up, then check that the CLI still discovers `company_overview`. See [the MCP workflow](../docs/agents.md#delegating-to-buildtrack-agent). For a rollback, restore the previous MCP handler before rolling back the supervisor.
