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

Today BuildTrack storage holds generated originals. Dropbox is a reference source only. For future company publishing, keep a separate admin-selected destination per workspace with an explicit job-to-folder mapping. Never choose a destination from the person who clicked Send. An eligible event must identify an actual stored issued or signed file. Use the full workspace, record, stage and file IDs for retries. Store each provider’s item ID, revision and verified digest separately. Refuse overwrites and flag missing mappings or conflicts for review. A provider outage should leave the original available and the copy pending. Dropbox publishing, provider-only storage, custom rule editing and Google Drive are not implemented.
