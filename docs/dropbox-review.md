# Dropbox production review

> **DRAFT.** Text for David to paste into Dropbox's production application for the BuildTrack Dropbox app (owner apps@buildtrack.run). Nothing here has been sent to Dropbox. Before applying, settle every item in [legal.md](legal.md) and publish the privacy policy and terms.

## Why the app needs it

The Dropbox app is in development status. Dropbox's [developer guide](https://docs.dropboxapi.com/dropbox-api/docs/developer-resources/developer-guide) ("Production approval", read 2026-11-29) says:

- "once your app links 50 Dropbox users, you will have two weeks to apply for and receive production status approval". After that, linking freezes, and "the only way to unfreeze your app is to apply for and receive production status".
- "it will not be reviewed until your app has linked with at least 50 Dropbox users", though "some apps may be eligible for production status review before reaching 50 linked Dropbox users".
- The review checks the app follows the branding guidelines and terms, and "that your app doesn't request an unnecessarily broad permission". The form asks "how your app uses the API".
- Its list of good practice adds: "include a clear privacy policy that's specific to your app".

BuildTrack connects one Dropbox account per company, so Cody Design Build alone is one of the 50. The application matters before the hosted version offers Dropbox to other companies.

## What the app does

Paste as the app's description:

> BuildTrack is job management for construction companies. An owner or admin connects the company's Dropbox once and chooses the folders that hold its job files. Everyone in the company can then browse and search those folders in BuildTrack, open files, upload into them and make new folders, and tag files or link them to jobs, customers and vendors. Tags and links are kept in BuildTrack, not written to Dropbox. Only owners and admins see folder names outside the chosen folders, while choosing them. BuildTrack shows members nothing outside the chosen folders, keeps no copies of files, and never deletes in Dropbox. The connection's token is stored encrypted, and Disconnect revokes it.

"upload into them and make new folders" needs #94 merged. Without it, cut those words.

## Scopes

Dropbox grants every scope the app has registered: BuildTrack's authorize link names none (`authorizeUrl` in `src/files-server/oauth.ts`). Each Dropbox route's scope is from Dropbox's API spec ([dropbox-api-spec](https://github.com/dropbox/dropbox-api-spec), `files.stone`, `users.stone`, `sharing.stone`). `scripts/dropbox-scopes.test.ts` checks this table against the server (see below).

| Scope | Ask for it? | What to tell Dropbox | Where in BuildTrack | Routes |
|---|---|---|---|---|
| `account_info.read` | Keep | We read the connected account's name and whether it is a personal or team account, to show who the connection acts as and to reach team folders. | Settings → Files: "Connected as", the kind of account, whether Dropbox still accepts the connection | `users/get_current_account` |
| `files.metadata.read` | Keep | We list the folders the company chooses and the files in them, and search them, so people can find job files. | Settings → Files folder picker. Files → Dropbox: Folders, search. **Link from Files** on bills and bids | `files/get_metadata`, `files/list_folder`, `files/list_folder/continue`, `files/search_v2`, `files/search/continue_v2` |
| `files.content.read` | Keep | We show thumbnails of images and open a file with a temporary link, so people can see job files without downloading them. | Files → Dropbox: thumbnails, a file's **Open** | `files/get_temporary_link`, `files/get_thumbnail_batch` |
| `files.content.write` | Keep | People upload files into the chosen folders and make new folders there. BuildTrack never overwrites or deletes. | Files → Dropbox → Folders: **Upload files**, **New folder** [needs #94] | `files/get_temporary_upload_link`, `files/upload_session/start`, `files/upload_session/append_v2`, `files/upload_session/finish`, `files/create_folder_v2` |
| `files.metadata.write` | Drop | Not used. | Nothing | |
| `sharing.read` | Drop | Not used. | Nothing | |

Needs no scope: `auth/token/revoke`, which Disconnect calls.

### The two scopes to drop

- **`sharing.read`.** The plan kept it for `sharing/get_file_metadata/batch`, a quick way to refresh many file names at once. Nothing calls it.
- **`files.metadata.write`.** The routes that need it are file properties and Dropbox's own tags (`files/tags/add`, `files/properties/*`). BuildTrack keeps its tags in its own records and calls none of them. Moving and making folders need `files.content.write`, not this.

Dropbox's docs don't say whether the App Console lets you untick `files.metadata.write` while `files.content.write` is on. Check on the app's **Permissions** tab.

Dropbox's guide says scope changes do not reach tokens already given. So after unticking, Cody Design Build's connection still holds the old scopes until an owner or admin connects again in Settings → Files. Connecting again keeps the chosen folders. Self-hosters register the same list (`docs/self-hosting.md`): change it there in the same pull request.

### What the server never does

- It calls no Dropbox route that deletes. `scripts/build-agent.mjs` and `scripts/files.test.ts` fail if the server's bundle names one (`scripts/dropbox-deletes.mjs`).
- Browsing, search, thumbnails and links answer only about items inside the chosen folders, checked on every request (`src/files-server/confine.ts`). The folder picker, for owners and admins only, lists folder names anywhere in the account.
- It never sends a Dropbox token to the browser. File bytes go between Dropbox and the browser by temporary links, except thumbnails, and large uploads in 4 MiB pieces [needs #94], which pass through and are not kept.

## Other answers the form may ask for

- **Privacy policy:** [PRIVACY URL], published from `docs/privacy.md`.
- **Terms of service:** [TERMS URL], published from `docs/terms.md`.
- **App name and icon:** BuildTrack. Check both against Dropbox's branding guidelines before applying.
- **Who uses it:** construction companies on app.buildtrack.run, one connection per company, made by an owner or admin. Personal and Business accounts, team spaces included.
- **How a reviewer can try it:** [REVIEWER ACCESS]. app.buildtrack.run is invite-only.

## Keeping this true

`npm run test:agent` runs `scripts/dropbox-scopes.test.ts`. It fails when:

- the authorize link starts naming scopes, so Dropbox would no longer grant the registered set;
- the scopes in the table above differ from the list in `docs/self-hosting.md`;
- the server calls a Dropbox route this table doesn't list under its scope, or a route whose scope the test doesn't know;
- a row lists a route under the wrong scope;
- a scope marked Drop is needed by a route the server calls.

It warns, without failing, about routes the table lists that the server doesn't call yet (the upload routes until #94 merges).
