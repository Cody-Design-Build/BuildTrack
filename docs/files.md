# Files and Dropbox

## Enable Files

The offline demo includes Files. On a shared installation, apply the [company files migration](../supabase/migrations/20261230120000_company_files.sql). Files starts hidden. As the database operator, substitute the workspace and member UUIDs from `public.company_members` and run the following once in a private SQL session.

```sql
insert into files_private.rollout (company_id, pilot_user)
values ('<company-uuid>', '<member-uuid>');
```

The selected member needs workspace access and Documents enabled. Reload and open **Files** in the sidebar. The pilot includes read-only Library, Company search and the hosted team browser when configured. Check that a different member has no Files entry and that opening `/files` returns them to Documents. The pilot hides personal browsing, shared Library uploads, organization and write tools. A separate, optional [native space](#native-server-storage) allows private uploads. Existing company attachments retain their normal sharing rules. This setting does not stop a separate publishing worker. Run only `--index` during a read-only trial.

To disable Files, delete the rollout row for that company. For a full rollout, review the indexed folder and permissions first. Set `pilot_user` to SQL `null` on that row to grant all workspace members access including editing. Reload after changes. Removing a pilot membership removes its rollout row. The index checks access on every request.

## Native server storage

Open **Files** in the main sidebar. When configured, **Pilot files** or **Company files** opens first. Choose **Library** for existing attachments. Job links still open the job’s Library. The server folder tree is separate from attachments, Dropbox, the Agent and the offline demo. Nothing is imported or mirrored automatically.

Choose **New folder**, open it and use **Upload** or drop files onto the page. Select multiple files for sequential uploads, each nonempty and at most 25 MiB. The first failure stops the batch and leaves completed files intact. Refresh after an interruption. Names must be unique within a folder, ignoring case. Slashes, control characters, `.` and `..` are invalid. Opening an image (PNG or JPEG) or PDF offers a preview where supported. Other formats can be downloaded.

Search by name across the current space. Clear search to upload. Use the row menu to download, rename, move or put an item in **Trash**. Only empty folders can be trashed. Restore the parent first and resolve any duplicate name in the original folder before restoring a child. Trash keeps the bytes. There is no permanent delete, version history, per-folder access control or background device sync. Refresh or return focus to the window to see other editors’ changes. A stale edit requires a refresh.

### Installation and access

1. Apply all [database migrations](self-hosting.md) through [native files](../supabase/migrations/20261230170000_native_files.sql) on PostgreSQL 15 or newer with Supabase Auth and Storage. Run the normal web and Storage services. No Dropbox account, extra daemon, API key or browser build flag is needed. The migration creates a private `native-files` bucket and installs its access policies. Leave it private. Ensure the Storage and reverse proxy limits accommodate a 25 MiB file plus multipart overhead.
2. [Enable Files](#enable-files) for one test user first. That setting alone keeps native uploads off. As the database operator, run the following in a private SQL session with the same IDs. Verify one row is inserted.

```sql
insert into files_private.spaces (company_id, pilot_user)
select company_id, pilot_user from files_private.rollout
where company_id = '<company-uuid>' and pilot_user = '<member-uuid>';
```

3. Reload `/files?source=native`. Upload a disposable text file in a new folder, reload, download and compare the contents. Rename it and restore it from trash. Verify a non-enrolled account cannot access Files. On a clean clone use `npm ci`, `npm run test:db` and `node scripts/native-files-browser.mjs` for disposable SQL and desktop/mobile browser tests. Set `CHROMIUM_PATH` if Chromium is outside `/usr/bin/chromium`. Browser tests simulate the object transfer and use real migration policies in PGlite.
4. For optional team use, review the broader Files rollout first, including Dropbox visibility. After setting the rollout to team mode, insert a separate space with `insert into files_private.spaces (company_id) values ('<company-uuid>');`. Every workspace-enabled member with an active app session can read and organize everything in that team space. No file is published from a pilot space. Returning to the same pilot restores access to its original space. Delegated OAuth sessions are excluded.

### Operations and recovery

Use persistent storage on the Linux VPS or Mac mini. With local Supabase Storage, keep the Storage volume on a durable disk. With an external Storage backend, verify where bytes are actually written. Back up the bucket contents, Storage metadata and PostgreSQL database including `files_private` together. Test restoring them into an isolated installation. Settings exports omit the bytes. Monitor capacity, including trash and incomplete uploads. Live Storage transfers, restore and Mac mini deployment need installation-specific verification.

If the tab is missing, check the migration, matching rollout and space rows, and workspace access. If an upload fails, check disk space, file size, Storage policy errors and proxy limits. A pending upload reserves its name for up to an hour. If a transfer reached Storage but confirmation failed, an operator can compare pending `files_private.nodes` with the private bucket key `<company-uuid>/<node-uuid>`. Retain unconfirmed objects for recovery. No automatic cleanup runs. To suspend access remove the rollout row, which disables all Files views. Preserve the space, database and bucket. Do not change the ownership of a space to share its contents.

## Using the full library

For shared folders, [set up Company search](company-files.md) to index Dropbox changes and manage tags, job links and approved renames. The optional index requires its own migration. The library below works independently.

Open **Files** in the main menu, or **Job files** from a job’s Documents page. The library belongs to the workspace. Use **Upload file** for a nonempty file up to 25 MiB. Uploading with a job selected links the file to that job. Choose **Organize** to add comma-separated tags or link a job, company, packet or document. Search by name, tag or record and narrow the list by job or folder. You can remove manual links. The record that owns an attachment controls its original link.

Shared installations use the existing private Supabase files bucket and company membership rules. Workspace members who can edit records can organize files. The Documents module owns the new libraryFiles collection, stored through normal record sync. No additional Library migration is required after enabling Files. A disabled source module stops contributing attachments. Annotations alone do not restore access to missing source records. Back up both the database and the private bucket. Settings exports do not include file bytes. Browser-only demos store uploads in that browser. An offline upload can remain local until the next successful sync.

## Filing rules

The library indexes existing files. It never moves the original. Issuing a packet with a saved PDF adds the exact sent copy. A signed copy and a signing certificate appear separately when saved. The same file ID appears once with its record links. A status change without a stored file creates no PDF. Template preview links expire after ten minutes. Each new preview attempts to remove up to 100 temporary images older than one hour in the same company’s preview-tmp folder. Images can remain until the next successful cleanup. Older preview keys are untouched. A manual PDF download is also excluded, although the PDF service can retain its bytes after its temporary link expires.

Generated downloads use the date, record label, stage and a short file identifier. For example, a proposal might appear under **Oak Street / Proposals** as **2026-06-12 - P-12 - Issued - 1234567890.pdf**. The issue date comes from the packet. Other dates come from the stored file. The folder is a view based on the current job and category. Changing a job name changes the view. The underlying storage key stays the same. Uploads keep their original names.

## Team Dropbox from the hosted Agent

If the hosted Agent already has a read-only team folder, **Files → Team Dropbox** uses the same workspace session and folder browser as the chat picker. Set `BUILDTRACK_TEAM_FILES` to the absolute, read-only root on the Linux supervisor and configure [hosted access](../agent/README.md) with `VITE_WORKSPACE_URL`. Mount only content that every authorized workspace user may see. Access follows the workspace's shared account, not individual Dropbox permissions. Test with a non-sensitive folder and verify an unauthorized member cannot open it.

Filter by name, open a folder or download a supported PDF or photo up to 12 MiB. **Copy to library** asks before creating an independent workspace upload that can be tagged and linked. This copy does not track later Dropbox changes. Other file types can be listed. If the tab cannot load, check hosted Agent sign-in, mount permissions and the supervisor path. On macOS use the Linux supervisor in a VM. No personal Dropbox app registration is needed for this view. Hiding the tab does not change the supervisor’s access.

## Optional Dropbox setup

1. Install the [personal connection service](../connectors/README.md#personal-accounts-in-settings) behind your HTTPS origin. Use a private settings directory, a persistent encryption key and a single service instance. Keep credentials and callback query strings out of logs.
2. Register a scoped app in the [Dropbox App Console](https://www.dropbox.com/developers/apps). Choose **Full Dropbox** so users can browse their existing folders. Enable only `account_info.read` and `files.metadata.read`. Register the exact redirect URI `https://app.example.org/api/connections/dropbox/callback` with your origin. Allow the intended users in Dropbox before rollout. See the [OAuth guide](https://developers.dropbox.com/oauth-guide) and [team space guide](https://developers.dropbox.com/dbx-team-files-guide).
3. Merge this entry into the service’s private settings.json alongside the existing company, roles and members. Never put the secret into the web build.

   ```json
   {
     "dropbox": {"client_id": "DROPBOX_APP_KEY", "client_secret": "DROPBOX_APP_SECRET"}
   }
   ```

4. Restart the service. Build the web app with `VITE_CONNECTIONS=1`. For hosted Agent access set `BUILDTRACK_CONNECTIONS=1` on the supervisor and restart it. Linux VPS and Mac mini use the same HTTPS callback. Use an absolute private directory and a service manager appropriate for the host. Run the hosted Agent sandbox in a Linux VM on macOS. Mac deployment is untested.
5. In **Settings → Connections**, an owner or admin can grant Dropbox to one test member, then to more members or roles. Each person connects their own account in the same tab. Check the displayed email. Open **Files → My Dropbox**, browse a known folder, and use **Load more** when available. Filtering searches loaded entries only. Pause and reload to check access stops. Test a second member without a grant. Disconnect removes local credentials. Revoke consent at Dropbox separately.

**My Dropbox** lists metadata from the user's Dropbox root, including accessible team folders. It does not index personal folders into the workspace. **Add to library** shares the reviewed label, Dropbox ID, tags and links with the company. It does not copy content or grant Dropbox permissions. **Remove from library** removes a standalone reference for everyone and leaves the original untouched. A viewer needs their own authorized connection and the correct Dropbox browser account to open a reference. Moving a file can change its path. BuildTrack looks it up by ID when opening it.

If the tab is missing, check the build flag and shared sign-in. If listing fails, check the grant, pause state, callback proxy, account, scopes and Dropbox team app policy. A read-only server mount used by the chat attachment picker is independent and never substitutes for a personal account.

To disable Dropbox, remove the role grants and individual overrides, then disconnect accounts. Disable the Files skill separately in Settings → Skills. Shared references and tags remain in the library until removed. Existing BuildTrack files remain available.

## Agent and storage design

The Agent uses `find_files` and the reviewed `organize_file` action for workspace records. The latter adds tags and links only. Personal `dropbox_list` returns metadata through the hosted Agent’s reads connection. Results can enter the requesting user's chat history. No content, sharing or write scope is requested. The optional [Files skill](../agent/README.md#installing-company-skills) supplies instructions and confers no permissions.

BuildTrack holds the original. An optional [company publisher](#automatic-company-publishing) saves an independent copy to a local folder or sends it to the Dropbox API. Google Drive and Dropbox-only storage are not implemented. The browser and Agent use the same naming rule as the publisher. Only the server operator controls physical delivery. Neither tagging nor browsing a personal account can trigger a copy.

## Automatic company publishing

The publisher is a separate scheduled Node process. Leave it off for BuildTrack-only storage. It reads saved recipient PDFs on sent packets, executed packet copies, and signed proposals and change orders. It excludes previews, signing certificates, ordinary attachments, manual downloads, and records without a saved original. Every distinct recipient PDF goes to the configured company folder. Use internal folders whose entire audience can see every recipient’s terms. A packet that includes several documents follows its primary document's route.

### Publish to a local or synced folder without a developer app

Use an ordinary local directory for server storage, or have the official Dropbox client sync it. BuildTrack makes no Dropbox API calls in folder mode. Each user can keep their own Dropbox account. Their private files are not visible through the team mount. Individual in-app browsing still requires the optional personal connector.

1. For sync, give a dedicated company Dropbox account edit access only to approved filing folders. Check team license needs, inherited access, available disk space and [platform requirements](https://help.dropbox.com/installs/system-requirements) before connecting. Follow the [headless Linux installation](https://www.dropbox.com/install-linux) under an unprivileged user, or use the official desktop client on a Mac mini. Link the company account in a browser. Limit synced content and wait for the folders to appear locally. Ensure the sync client starts after reboot. Leave the Agent's read-only mount unchanged.
2. Run `npm ci`, `node scripts/build-file-publisher.mjs` and `node scripts/agent-test.mjs scripts/file-publishing.test.ts` with Node 22 or newer. Set the following private environment values for the filing worker. The service key bypasses database permissions. Keep it outside the browser, sync folder and Agent. Do not set Dropbox OAuth credentials. Use the business timezone for local timestamps.

   ```sh
   FILING_STATE=/var/lib/example/filing
   FILING_CONFIG=/etc/example/filing.json
   FILING_COMPANY_ID=11111111-1111-4111-8111-111111111111
   FILING_URL=https://supabase.example.org
   FILING_SERVICE_KEY=SUPABASE_SERVER_SERVICE_KEY
   TZ=America/Los_Angeles
   ```

3. In the private configuration file, set the real absolute folder root, rollout instant in UTC, and exact job and document routes. A route starts with a slash relative to the root. Create each destination ahead of time. Do not use symlinks, a network mount or an rclone mount. Keep the private state directory outside the synced tree on the same local filesystem. The worker stages each file there, then uses an exclusive hard link and removes the staging name. Both the worker and sync client need access to the resulting owner-only file. Use a dedicated OS account and keep environment files protected.

   ```json
   {
     "company": "11111111-1111-4111-8111-111111111111",
     "since": "2027-01-01T00:00:00Z",
     "folderRoot": "/srv/example-sync/Dropbox/Approved",
     "routes": [
       {"job":"JOB_ID","kind":"proposal","path":"/Example/Agreements"},
       {"job":"JOB_ID","kind":"change-order","path":"/Example/Agreements"}
     ]
   }
   ```

4. Set `worker=node_modules/.cache/buildtrack/publish-files.mjs` and follow [Verify and schedule](#verify-and-schedule). In the sample Linux service, add `ReadWritePaths=/srv/example-sync/Dropbox/Approved` under Service, using your actual root outside protected home directories. Test on a disposable local folder before enabling the timer. A local receipt verifies the exact bytes on disk. Verify delivery separately in Dropbox and monitor client errors, quota and conflicts. The worker cannot detect a stopped sync client or an online-only conflict. If changing destinations, stop the timer and reconcile receipts first to avoid duplicate deliveries. Mac mini and live Dropbox synchronization remain untested.

### Alternative company Dropbox API connection

1. On a trusted server use Node 22 or newer, run `npm ci` and `node scripts/build-file-publisher.mjs` from the checkout. Rebuild after upgrades. The generated module needs node_modules. Run `node scripts/agent-test.mjs scripts/file-publishing.test.ts` for an offline simulation.
2. Use an existing scoped Full Dropbox app or register one in the [App Console](https://www.dropbox.com/developers/apps) and enable `account_info.read`, `files.metadata.read` and `files.content.write`. The publisher requests exactly these scopes. Existing read-only grants stay separate. If your app can already read a known team folder outside its app folder, skip the access-type check. Authorize a dedicated company account limited to approved folders. Keep personal browsing grants read-only. This uses the [offline code flow](https://developers.dropbox.com/oauth-guide) without a redirect URI. No writable server mount is required.
3. Set these variables in a private environment for one unprivileged worker. Keep its state directory outside the checkout, mode 0700, with files mode 0600. The Supabase service credential bypasses row policies. Never put it in browser or Agent settings. Use the same business timezone for local timestamps as the installation.

```sh
FILING_STATE=/var/lib/example/filing
FILING_CONFIG=/etc/example/filing.json
FILING_APP_KEY=COMPANY_APP_KEY
FILING_EXPECTED_EMAIL=filing@example.org
FILING_COMPANY_ID=11111111-1111-4111-8111-111111111111
FILING_URL=https://supabase.example.org
FILING_SERVICE_KEY=SUPABASE_SERVER_SERVICE_KEY
TZ=America/Los_Angeles
```

4. With these variables exported, run the following in a private Bash terminal. The publisher uses PKCE and needs no app secret. Complete the flow within 30 minutes in the same private state directory. Set FILING_EXPECTED_EMAIL to require a matching verified email before saving the token. Open the printed URL yourself, verify the company account and enter the one-time code at the hidden prompt. The worker saves a refresh token locally. Keep it and the receipts in encrypted backups.

```bash
worker=node_modules/.cache/buildtrack/publish-files.mjs
node "$worker" --authorize
read -rs -p 'Dropbox code ' code
printf '%s' "$code" | node "$worker" --exchange
unset code
FILING_FOLDER='/Jobs/Example/Agreements' node "$worker" --inspect
```

If the worker reports **Wrong account**, sign in with the verified company email in a separate browser profile. If Dropbox rejects a code, run the authorization step again and use only the latest link and fresh code. For **Unexpected grant**, check the app permissions and scopes before retrying.

### Set filing rules

Use the account ID, namespace root, exact existing folder path and folder ID from the read-only inspection. Inspect each additional folder. Put the following structure in the private configuration file. Replace the example cutoff with your rollout instant in UTC. Earlier originals are skipped. Set a past date only after reviewing the intended backfill.

```json
{
  "company": "11111111-1111-4111-8111-111111111111",
  "since": "2027-01-01T00:00:00Z",
  "account": "dbid:COMPANY_ACCOUNT",
  "root": "12345678",
  "routes": [
    {"job":"JOB_ID","kind":"proposal","path":"/Jobs/Example/Agreements","id":"id:FOLDER_ID"},
    {"job":"JOB_ID","kind":"change-order","path":"/Jobs/Example/Agreements","id":"id:FOLDER_ID"}
  ]
}
```

Use a BuildTrack job ID and a document kind such as `invoice`, `bid-package` or `packet` for a standalone packet. Each pair has one route. No fallback folder is inferred. The cutoff applies to the packet’s sent timestamp or the signed file’s upload timestamp.

### Verify and schedule

Run `node "$worker" --plan` first. This reads records and local receipts without downloading or publishing files. Protect the output because it includes names and destinations. Check all planned rows and counts. Test with a disposable workspace and private folder first. The command `node "$worker" --publish` writes **every eligible mapped copy**. Compare the original with the Dropbox copy, run again and check that completed copies are skipped.

For Linux, adapt the [oneshot service](examples/buildtrack-filing.service) and [five-minute timer](examples/buildtrack-filing.timer). Create a dedicated service user with read access to the build and configuration and ownership of the private state. Match the absolute Node path, checkout, environment file and state directory. Install both units under `/etc/systemd/system`. After the sample test, run `systemctl daemon-reload` and `systemctl enable --now buildtrack-filing.timer`. Check `journalctl -u buildtrack-filing.service` for counts. To stop scheduled runs use `systemctl disable --now buildtrack-filing.timer`. On a Mac mini use launchd with absolute paths, a private environment and StartInterval 300. Mac deployment and live Dropbox uploads have not been tested.

The worker scans current records on each pass. A record undone or removed before a pass will not publish. A completed copy is independent. Later renames, moves or deletions do not propagate in either direction. Back up BuildTrack storage separately. The publisher never edits the source, and it does not add an immutable retention policy to BuildTrack.

Each pending attempt pins the destination, name and source digest. Local receipts retain the original ID, path and SHA-256. Dropbox API receipts also retain the Dropbox ID, revision and [Dropbox content hash](https://www.dropbox.com/developers/reference/content-hash). An identical file at that path counts as delivered. Different content blocks the upload. A failed or unmapped count returns a nonzero exit code. Inspect the private plan and pending files, correct missing routes, credentials or folder permissions and retry. If a pending destination changed, reconcile both locations before archiving its pending file. Never discard receipts during an upgrade. To stop delivery, disable the timer and, for API mode, revoke the company app grant. A sync client can still upload previously staged files. No database migration or removal of originals is needed.
