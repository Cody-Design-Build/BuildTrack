# Files and personal Dropbox accounts

Open **Files** in the main menu, or **Job files** from a job’s Documents page. The library belongs to the workspace. Use **Upload file** for a nonempty file up to 25 MiB. Uploading with a job selected links the file to that job. Choose **Organize** to add comma-separated tags or link a job, company, packet or document. Search by name, tag or record and narrow the list by job or folder. You can remove manual links. The record that owns an attachment controls its original link.

Shared installations use the existing private Supabase files bucket and company membership rules. Workspace members who can edit records can organize files. The Documents module owns the new libraryFiles collection, stored through normal record sync. No extra SQL migration is required. A disabled source module stops contributing attachments. Annotations alone do not restore access to missing source records. Back up both the database and the private bucket. Settings exports do not include file bytes. Browser-only demos store uploads in that browser. An offline upload can remain local until the next successful sync.

## Filing rules

The library indexes existing files. It never moves the original. Issuing a packet with a saved PDF adds the exact sent copy. A signed copy and a signing certificate appear separately when saved. The same file ID appears once with its record links. A status change without a stored file creates no PDF. Template preview links expire after ten minutes. Each new preview attempts to remove up to 100 temporary images older than one hour in the same company’s preview-tmp folder. Images can remain until the next successful cleanup. Older preview keys are untouched. A manual PDF download is also excluded, although the PDF service can retain its bytes after its temporary link expires.

Generated downloads use the date, record label, stage and a short file identifier. For example, a proposal might appear under **Oak Street / Proposals** as **2026-06-12 - P-12 - Issued - 1234567890.pdf**. The issue date comes from the packet. Other dates come from the stored file. The folder is a view based on the current job and category. Changing a job name changes the view. The underlying storage key stays the same. Uploads keep their original names.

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

BuildTrack holds the original. An optional [company publisher](#automatic-company-publishing) sends an independent copy to Dropbox. Google Drive and Dropbox-only storage are not implemented. The browser and Agent use the same naming rule as the publisher. Only the server operator controls physical delivery. Neither tagging nor browsing a personal account can trigger a copy.

## Automatic company publishing

The publisher is a separate scheduled Node process. Leave it off for BuildTrack-only storage. It reads saved recipient PDFs on sent packets, executed packet copies, and signed proposals and change orders. It excludes previews, signing certificates, ordinary attachments, manual downloads, and records without a saved original. Every distinct recipient PDF goes to the configured company folder. Use internal folders whose entire audience can see every recipient’s terms. A packet that includes several documents follows its primary document's route.

### Connect the company account

1. On a trusted server use Node 22 or newer, run `npm ci` and `node scripts/build-file-publisher.mjs` from the checkout. Rebuild after upgrades. The generated module needs node_modules. Run `node scripts/agent-test.mjs scripts/file-publishing.test.ts` for an offline simulation.
2. Register a **separate** scoped Full Dropbox app in the [App Console](https://www.dropbox.com/developers/apps) with only `account_info.read`, `files.metadata.read` and `files.content.write`. Authorize a dedicated company account limited to approved folders. Keep the personal app read-only. This uses the [offline code flow](https://developers.dropbox.com/oauth-guide) without a redirect URI. No writable server mount is required.
3. Set these variables in a private environment for one unprivileged worker. Keep its state directory outside the checkout, mode 0700, with files mode 0600. The Supabase service credential bypasses row policies. Never put it in browser or Agent settings. Use the same business timezone for local timestamps as the installation.

```sh
FILING_STATE=/var/lib/example/filing
FILING_CONFIG=/etc/example/filing.json
FILING_APP_KEY=COMPANY_APP_KEY
FILING_APP_SECRET=COMPANY_APP_SECRET
FILING_COMPANY_ID=11111111-1111-4111-8111-111111111111
FILING_URL=https://supabase.example.org
FILING_SERVICE_KEY=SUPABASE_SERVER_SERVICE_KEY
TZ=America/Los_Angeles
```

4. With these variables exported, run the following in a private Bash terminal. Open the printed URL yourself, verify the company account and enter the one-time code at the hidden prompt. The worker saves a refresh token locally. Keep it and the receipts in encrypted backups.

```bash
worker=node_modules/.cache/buildtrack/publish-files.mjs
node "$worker" --authorize
read -rs -p 'Dropbox code ' code
printf '%s' "$code" | node "$worker" --exchange
unset code
FILING_FOLDER='/Jobs/Example/Agreements' node "$worker" --inspect
```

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

Each pending attempt pins the destination, name and source digest. Successful receipts retain the original ID, SHA-256, Dropbox ID, revision, path and [Dropbox content hash](https://www.dropbox.com/developers/reference/content-hash). An identical file at that path counts as delivered. Different content blocks the upload. A failed or unmapped count returns a nonzero exit code. Inspect the private plan and pending files, correct missing routes, credentials or folder permissions and retry. If a pending destination changed, reconcile both locations before archiving its pending file. Never discard receipts during an upgrade. To stop delivery, disable the timer and revoke the company app grant. No database migration or removal of originals is needed.
