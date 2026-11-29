# Dropbox production review

> **DRAFT.** Text for the operator to paste into Dropbox's production application for their BuildTrack Dropbox app. Nothing here has been sent to Dropbox. Before applying, settle every item in [legal.md](legal.md) and publish the privacy policy and terms.

## Why the app needs it

The Dropbox app is in development status. Dropbox's [developer guide](https://docs.dropboxapi.com/dropbox-api/docs/developer-resources/developer-guide) ("Production approval", read 2026-11-29) says:

- "once your app links 50 Dropbox users, you will have two weeks to apply for and receive production status approval". After that, linking freezes, and "the only way to unfreeze your app is to apply for and receive production status".
- "it will not be reviewed until your app has linked with at least 50 Dropbox users", though "some apps may be eligible for production status review before reaching 50 linked Dropbox users".
- The review checks the app follows the branding guidelines and terms, and "that your app doesn't request an unnecessarily broad permission". The form asks "how your app uses the API".
- Its list of good practice adds: "include a clear privacy policy that's specific to your app".

BuildTrack connects one Dropbox account per company, so each company is one of the 50. A self-hosted install with one company never gets near that. The application matters before an install offers Dropbox to many companies, as the hosted version would.

## What the app does

Paste as the app's description:

> BuildTrack is job management for construction companies. An owner or admin connects the company's Dropbox once and chooses the folders that hold its job files. Everyone in the company can then browse and search those folders in BuildTrack, open files, upload into them and make new folders, and tag files or link them to jobs, customers and vendors. Tags and links are kept in BuildTrack, not written to Dropbox. Only owners and admins see folder names outside the chosen folders, while choosing them. When browsing, searching, previewing or opening, members see nothing outside the chosen folders. Settings shows every member the connected account's name and email address, the team's name, who connected it, and the chosen folders' full paths. An AI agent a person connects to BuildTrack can browse, search, tag and link inside the chosen folders and make job folders, as that person and with no more access. BuildTrack keeps no copies of files, and never deletes in Dropbox. The connection's token is stored encrypted, and Disconnect revokes it.

## Scopes

BuildTrack's authorize link names the registered scopes (`SCOPES` in `src/files-server/oauth.ts`), so Dropbox grants exactly those. Naming none would grant every scope the app has: if a team scope were ever ticked, a team admin connecting would get a token for the whole team, which BuildTrack can't use. Each Dropbox route's scope is from Dropbox's API spec ([dropbox-api-spec](https://github.com/dropbox/dropbox-api-spec), `files.stone`, `users.stone`, `sharing.stone`). `scripts/dropbox-scopes.test.ts` checks this table against the server (see below).

| Scope | Ask for it? | What to tell Dropbox | Where in BuildTrack | Routes |
|---|---|---|---|---|
| `account_info.read` | Keep | We read the connected account's name and whether it is a personal or team account, to show who the connection acts as and to reach team folders. | Settings → Files: "Connected as", the kind of account, whether Dropbox still accepts the connection | `users/get_current_account` |
| `files.metadata.read` | Keep | We list the folders the company chooses and the files in them, and search them, so people can find job files. We follow changes in those folders, so renamed, moved and deleted files show correctly. | Settings → Files folder picker. Files → Dropbox: Folders, search, a tagged or linked file's current name. **Link from Files** on bills, bid packages and bids | `files/get_metadata`, `files/list_folder`, `files/list_folder/continue`, `files/list_folder/get_latest_cursor`, `files/search_v2`, `files/search/continue_v2` |
| `files.content.read` | Keep | We show thumbnails of images, open a file with a temporary link, and read PDF and image files to include them in a PDF package (such as a proposal with a plan set). | Files → Dropbox: thumbnails, a file's **Open**. Packages: **Download PDF** and **Mark as sent** with Dropbox files | `files/download`, `files/get_temporary_link`, `files/get_thumbnail_batch` |
| `files.content.write` | Keep | People upload files into the chosen folders and make new folders there, and BuildTrack makes each job's folder and its subfolders from the company's template. BuildTrack never overwrites or deletes. | Files → Dropbox → Folders: **Upload files**, **New folder**. A job's Files tab: **Make folder**, **Make missing folders** | `files/get_temporary_upload_link`, `files/upload_session/start`, `files/upload_session/append_v2`, `files/upload_session/finish`, `files/create_folder_v2` |
| `files.metadata.write` | Drop | Not used. | Nothing | |
| `sharing.read` | Drop | Not used. | Nothing | |

Needs no scope: `auth/token/revoke`, which Disconnect calls.

### The two scopes to drop

- **`sharing.read`.** The plan kept it for `sharing/get_file_metadata/batch`, a quick way to refresh many file names at once. Nothing calls it.
- **`files.metadata.write`.** The routes that need it are file properties and Dropbox's own tags (`file_properties/properties/*`, `file_properties/templates/*_for_user`, the older `files/properties/*`, and `files/tags/add` and `files/tags/remove`). BuildTrack keeps its tags in its own records and calls none of them. Moving and making folders need `files.content.write`, not this.

Dropbox's docs don't say whether the App Console lets you untick `files.metadata.write` while `files.content.write` is on. Check on the app's **Permissions** tab.

Dropbox's developer guide says "Saved permission changes do not affect existing access tokens." So after unticking, every company already connected keeps the old scopes until an owner or admin connects again in Settings → Files. Connecting again with the same Dropbox account keeps the chosen folders. Self-hosters register the same list (`docs/self-hosting.md`): change it there in the same pull request.

### What the server never does

- It calls no Dropbox route that deletes. `scripts/build-agent.mjs` and `scripts/files.test.ts` fail if the server's bundle names one (`scripts/dropbox-deletes.mjs`).
- Browsing, search, thumbnails and links answer only about items inside the chosen folders, checked on every request (`src/files-server/confine.ts`). The folder picker, for owners and admins only, lists folder names anywhere in the account. Settings → Files shows every member the account's name and email, the team's name, who connected it and the chosen folders' full paths (`status` in `src/files-server/http.ts`, `src/plugins/files/DropboxSettings.tsx`).
- It never sends a Dropbox token to the browser. File bytes go between Dropbox and the browser by temporary links, except thumbnails, uploads over 150 MiB in 4 MiB pieces (which pass through and are not kept), and PDF or image files merged into a PDF package (read by id inside the chosen folders, verified before and after downloading).

## Other answers the form may ask for

- **Privacy policy:** [PRIVACY URL], published from `docs/privacy.md`.
- **Terms of service:** [TERMS URL], published from `docs/terms.md`.
- **App name and icon:** BuildTrack. Check both against Dropbox's branding guidelines before applying.
- **Who uses it:** construction companies on app.buildtrack.run, one connection per company, made by an owner or admin. Personal and Business accounts, team spaces included.
- **How a reviewer can try it:** [REVIEWER ACCESS]. app.buildtrack.run is invite-only.

## Keeping this true

`npm run test:agent` runs `scripts/dropbox-scopes.test.ts`. It reads every file under `src/files-server/`, every source file bundled into the three server functions (`scripts/server-functions.mjs`), and any other file in `src/` or `api/` that imports from `src/files-server/` beyond its types or names a Dropbox API host. In those files it finds each Dropbox route written as a string: a route such as `files/list_folder`, or a full or partial address with `/2/` in it. It fails when:

- a route string can't be read whole, such as `` `files/${op}` `` or `'files/' + op`, or a `call()` whose route isn't written as a string;
- the authorize link names anything but the registered scopes, or a team scope;
- the scopes in the table above differ from the list in `docs/self-hosting.md`;
- the server names a route this table doesn't list under its scope, or a route whose scope the test doesn't know;
- a row lists a route under the wrong scope;
- a scope marked Drop is needed by a route the server names.

It warns, without failing, about routes the table lists that the server doesn't name yet (the upload routes until #94 merges). It reads only what is written in those files: an address put together entirely from values that aren't strings, such as one read from a setting, would get past it.
