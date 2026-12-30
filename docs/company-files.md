# Company file sync with Dropbox

**Files → Company search** lets workspace members find Dropbox files by path, filename, tag or job. From **Job files**, select **Company search** to keep the current job filter. An open search checks for updates once a minute while visible. Select a filename to open Dropbox with your own browser account. **Organize** edits BuildTrack tags and record links. Dropbox permissions, names and contents stay unchanged when you edit those details.

**Who can see the index?** After [operator opt-in](files.md#enable-files), only the selected pilot member or, in team mode, everyone with enabled workspace access in that company can see all indexed names, paths, revisions, tags and links. Opening content still requires Dropbox access. The index does not reproduce per-person Dropbox folder permissions. Choose a folder whose entire tree is suitable for all workspace users. Exclude private, payroll and restricted subfolders by choosing a narrower root. Rules classify files, they do not restrict visibility.

## How files move between systems

| Action | Result |
| --- | --- |
| Someone adds or revises a file in Dropbox | The next scan indexes its metadata without downloading its contents. |
| Someone renames or moves a file within the approved tree | Manual tags and record links follow its Dropbox ID. Folder rules are recalculated. |
| A file leaves the tree or is deleted | Search hides it. Manual details stay available if that ID returns. A new file with the same name starts with its own details. |
| A member edits tags or links | The change is shared in BuildTrack. The file in Dropbox stays intact. |
| An admin queues a rename | With renames enabled, the next publishing pass attempts to rename the original in Dropbox. The change is visible to everyone sharing that folder. |
| BuildTrack issues a PDF or receives a signed copy | The [publisher](files.md#automatic-company-publishing) keeps the saved original and sends a copy to its mapped folder. A copy inside the tree appears in search. |
| A member uses **Upload file** | This remains a BuildTrack library upload. It does not go to Dropbox. |

The index is optional and starts off. It uses the company's authorization independently of personal connections and the chat attachment mount. The Library, Team Dropbox and My Dropbox views remain separate. Switching off indexing leaves those views and stored originals intact. This release does not automatically create job folders, move files between folders, propagate deletions or infer document approval from a filename.

## Set up one company

1. Apply the [database migrations](self-hosting.md) through [company files](../supabase/migrations/20261230120000_company_files.sql) first. This creates a private schema, a service-only worker function and a workspace function. Back up the private schema with the database. It holds sensitive provider cursors, metadata, manual details, edit history and rename requests. No file bytes or Dropbox credentials go in it.
2. Follow [company Dropbox API setup](files.md#alternative-company-dropbox-api-connection) with Node 22 or newer. The worker reuses its offline authorization and exact company, account and root namespace checks. Run one worker per company with a separate private state directory, configuration and service environment. Use the Dropbox API configuration, not local folder mode. The worker needs no public webhook. Use `--inspect` on the intended folder and verify the ID and exact displayed path.
3. Add an `index` object to the publisher's private configuration file. For an indexing-only trial, the following example has no publishing routes. Use a disposable team folder and replace the company UUID, account, namespace, folder ID and job ID. Keep existing publishing routes if already configured. The issue cutoff controls outgoing copies only. The initial scan includes **all existing files** below the chosen folder.

   ```json
   {
     "company": "11111111-1111-4111-8111-111111111111",
     "since": "2027-01-01T00:00:00Z",
     "account": "dbid:COMPANY_ACCOUNT",
     "root": "12345678",
     "routes": [],
     "index": {
       "path": "/Team/Shared jobs",
       "id": "id:APPROVED_FOLDER_ID",
       "allowRename": false,
       "rules": [
         {"folder":"/Oak Street","job":"JOB_ID"},
         {"folder":"/Oak Street/Plans","tags":["plans"]},
         {"folder":"/Oak Street/Permits","tags":["permit"]}
       ]
     }
   }
   ```

   Rule folders are relative to the indexed folder. Whole folder names match without regard to case. The most specific matching job wins and tags accumulate from matching parent folders. Unmatched files are still indexed. Use job IDs from BuildTrack. A rule change triggers a rescan. Source paths are Dropbox paths, independent of local mount paths.

4. Build with `node scripts/build-file-publisher.mjs`. Set `worker=node_modules/.cache/buildtrack/publish-files.mjs` in the same shell. Run `node "$worker" --index`. This reads Dropbox and writes metadata to the configured database. It never uploads or renames. Build the web client with `VITE_COMPANY_FILES=1` and deploy the matching Agent tools. That flag controls the tab in team mode. A pilot automatically sees the tab. Backend authorization and index activation control access.
5. For read-only synchronization, use the [service](examples/buildtrack-filing.service) with **--index** in place of **--publish**, and the [timer](examples/buildtrack-filing.timer). For outgoing copies and optional approved renames use **--publish** after reviewing the routes with **--plan**. The plan covers outgoing document copies only. Use one scheduler. Linux VPS setup uses systemd. On a Mac mini use launchd with absolute paths and a five-minute interval. The Mac path and live Dropbox changes remain untested.

## Verify and recover

- From a clean checkout install dependencies with `npm ci`. Run `npm run test:db` and `node scripts/agent-test.mjs scripts/dropbox-index.test.ts`. These use disposable PostgreSQL and simulated Dropbox responses. For the UI simulation, run `VITE_COMPANY_FILES=1 npm run dev -- --host 127.0.0.1 --port 5216` and in another shell `node scripts/team-files-browser.mjs` with Chromium installed. Set CHROMIUM_PATH if needed.
- In a test workspace, place a sample PDF under a mapped folder. Run **--index**, check the last sync time, add a manual tag and link, then rename it in Dropbox and scan again. Refresh the view. Check the new name, preserved details and correct job. A user without workspace access must be denied.
- Pages and their cursors commit together. An unfinished scan is hidden until the last page commits. Stale cursors trigger a rescan. Check worker logs and the company, folder ID and path if search is unavailable. After 30 minutes without a successful sync new searches and edits are blocked. Check credentials and restart the timer. An expired login or missing migration can also block access.
- To enable admin renames set `allowRename` to true and run the publisher. Use **Rename in Dropbox** on a disposable file, preserve the extension and review the confirmation. Only owners and admins can queue one pending rename per file. The worker processes up to 20 per pass. It checks the requester's role, file ID, path and revision before acting. A conflicting destination, changed revision or provider error can block a rename. Dropbox's metadata check and move are separate requests. If a concurrent change or network failure occurs, check Dropbox and refresh before retrying. No automatic overwrite or duplicate naming is requested. Requests expire after one day. Changing index configuration cancels outstanding requests.
- To disable, stop the timer, let a running pass finish and run `node "$worker" --disable-index` with the original company configuration. Remove the index configuration before restarting publishing, or leave the timer disabled. Removing the browser flag alone cannot disable the index. Re-enabling starts a fresh scan and retains manual annotations by ID. To reverse a completed rename, review and rename the file back. Disabling does not undo changes made in Dropbox.
