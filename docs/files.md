# Files and Dropbox

The Files page lists every file BuildTrack stores, with the company's tags and links. A company can also connect its Dropbox, so that BuildTrack can show the Dropbox folders an owner or admin chooses. This page covers the connection and browsing.

## Connecting

An owner or admin connects in **Settings → Files**:

1. **Connect Dropbox** opens Dropbox, which asks them to allow BuildTrack.
2. Dropbox sends them back to `/api/dropbox/callback`. That function has no BuildTrack sign-in, because the app keeps its session in the browser's storage. It only sends the browser on to `/files/connected` with Dropbox's `code`, `state` and `error`. It reads no data, holds no secret and sets no cookie.
3. `/files/connected` posts the code and state to `/api/files` with the person's token. The server checks the state, exchanges the code for a refresh token, reads the account, seals the token and stores it through `connect_files`.
4. Back in Settings, they choose the **Jobs** folder (required) and optionally **Customers**, **Vendors** and **Company**. Folders are stored by Dropbox id, so they survive renames and moves.

Members see who the connection acts as, what kind of Dropbox it is, when it was connected and by whom. Anyone can press **Test**, which reaches each chosen folder by id. Only owners and admins see **Connect**, the folder picker and **Disconnect**. The database enforces the same rule.

Local, preview and demo have no Supabase and no Dropbox. Settings says "Connect Dropbox on the live app" there.

## Browsing

On the Files page, **Dropbox** shows the chosen folders to everyone in the company: **Folders** browses them (a breadcrumb, folders, then files with thumbnails, size, modified and Open in Dropbox) and searches across them, and **Linked to** and **Tags** list the Dropbox files that have tags or links. A file's side panel previews an image as a large thumbnail, and opens any file with **Open** (a temporary link in a new tab) or **Open in Dropbox**. Dropbox makes no thumbnails of PDFs, so a PDF shows its kind and opens in a tab. File bytes never pass through BuildTrack; only thumbnails do.

### Only the chosen folders

Every operation that takes a Dropbox id proves it is inside a chosen folder before it answers anything about it (`src/files-server/confine.ts`). Dropbox metadata has no parent id, so the check is by path: the item and then the chosen folders are looked up by id in the same request, and the item's `path_lower` must equal a chosen folder's or start with it plus `/`. The two are compared exactly as Dropbox wrote them, with no case folding of BuildTrack's own, which could only add matches (the Kelvin sign `K` folds to `k`). Both paths are read at that moment, so renaming or moving a chosen folder doesn't break it. The chosen folders are read after the item, never alongside it: otherwise a chosen folder renamed, a new folder made with its old name and a private file moved into it, all after the folders were read, would let that file through. A null path (an item that isn't mounted), a relative path, and a path with an empty, `.` or `..` segment are refused. Requests name items only by id (`id:…`): a path, or a path from an id (`id:abc/../x`), is refused before Dropbox is asked.

- A folder's listing and search results are filtered by the same check.
- Thumbnails: only files inside are sent to `get_thumbnail_batch`. Dropbox takes longer to make a thumbnail than to refuse a missing id, so sending an outside id would show that it exists. Files that `list`, `search` or `file` showed a member as inside in the last 2 minutes are remembered in the function instance's memory, by connection (so by company) and Dropbox id, at most 20,000, oldest dropped (`src/files-server/remembered.ts`). Those go straight to the batch. Any other id (a cold instance, or one the member didn't get from BuildTrack) is looked up and checked first. Every answer is then checked against the chosen folders read in that request, and matched to its file by the id in Dropbox's answer, not by order, so a file that moved out since it was shown gets no thumbnail. The memory only decides which ids are worth asking Dropbox about, never what comes back. 25 ids just listed, with one chosen folder, take 2 Dropbox calls (the folder and the batch). 25 ids never listed take 27 (25 lookups, the folder and the batch).
- A temporary link is made only after the file passed the check. Its metadata is then checked again, against the chosen folders looked up again, before the link is passed on.
- An id outside the chosen folders and an id that isn't in Dropbox get the same answer (`outside`) after the same Dropbox calls, so a refusal says nothing about what lies outside.

### One person at a time

All requests share the connected account's Dropbox rate limit, so the server limits how often one person browses: `test`, `list`, `search`, `file`, `thumbnails` and `link` (`src/files-server/throttle.ts`). Each person gets 60 requests at once, then one more every 2 seconds. 60 covers opening a folder of 1,400 images, whose thumbnails are all asked for at once in batches of 25. 30 a minute is more than a person clicking asks for, and holds a loop to about 800 Dropbox calls a minute. Past that, the server answers 429 `too_many_requests` with a `Retry-After` and "Try again in *n* seconds", without asking Dropbox. Owners' and admins' own operations (`start`, `finish`, `folders`, `roots`, `disconnect`) and `status` are never limited, so an admin can always disconnect.

The count is kept in each function instance's memory, so it is best-effort: requests that land on different instances are counted separately, and a new instance starts everyone afresh.

### Tags and links on Dropbox files

A Dropbox file's id in BuildTrack's records is `dropbox:` and its Dropbox id. Its tags and links are records like a stored file's (`fileTaggings`, `fileLinks`). Its first tag or link also writes one `fileRefs` record of last-known facts (name, path, size, modified), so the file can be listed and searched without asking Dropbox. Later tag and link changes leave that record alone. When the file is shown (in a folder, in search, or in its panel) and Dropbox's facts differ, the record is refreshed. The Files page, record pages and Settings → Files all count from one list (`fileEntries`), which includes tagged or linked Dropbox files.

### Dropbox files as attachments

On a bill, a bid package or a bid, **Link from Files** sits beside Attach files while Dropbox is connected. It browses and searches the chosen folders, and the record keeps the chosen file as a `StoredFile` whose `fileId` is the Dropbox file's id here (`dropbox:id:…`), with its name, type, size and modified date as they were when it was picked. No copy is made: `getFile()` (`src/files.ts`) returns nothing for such an id, so it never reaches the browser's file store or the bucket. Opening it asks `/api/files` for a temporary link, so a file moved out of the chosen folders or deleted opens as "isn't in the chosen Dropbox folders any more". The attachment is the same file the Files page tags and links: one entry, with the record under **Attached to**. A browser tab still running older code lists such an attachment, says it can't open it, and keeps it when another attachment is added or removed. Where there is no Files service (local, previews, the demo) the button says to connect Dropbox on the live app.

A proposal's signed copy is always uploaded, never linked. It is the record of what the customer agreed to, and a Dropbox file can be changed, replaced or deleted by anyone with access to it there. A signed copy that holds a linked file anyway (written by hand or by an early build) still shows its name, reads "In Dropbox" and opens from Dropbox.

### Fresh names: renames, moves and deletes

People rename, move and delete files in Dropbox, and save files anew. When someone opens Files or a job's Files tab, the app asks `/api/files` for `changes` with every tagged or linked Dropbox file (its id and the path it was last seen at), the ones on screen first, and writes what came back with `applyChanges` (`src/plugins/files/files.ts`) through the normal store. At most once a minute per company in a browser, and never in a browser-only run. `applyChanges` writes only facts that changed, never tags or links, so the same answer applied twice, or by two people at once, writes nothing the second time.

The server (`src/files-server/feed.ts`) keeps one recursive cursor per chosen folder and reads `list_folder/continue` at most once a minute per connection, at most 5 pages a folder per request; the rest waits for the next request. A file the feed shows by id gets its new name and path. A deletion carries only a path, and a rename looks like a deletion plus a file with the same id at the new path, so a deletion never marks a file missing by itself: every file at or under a deleted path, or with another file now at its path, is looked up by id, and only one found in no chosen folder is reported `gone`. A file moved out of the chosen folders appears in the feed only as a deletion; the lookup finds it outside and it is reported exactly as a deleted one, with nothing about where it went. When a chosen folder can't be reached, nothing is reported gone.

A `gone` file's `fileRef` gets `missing: { since }` and keeps where it was last seen; lists show "Missing in Dropbox, last seen in …", and its tags and links stay. If it comes back (restored, or moved back in), the mark clears. When a different file now sits at its last path (same name, same folder: an app that saves by writing a new file), the reply names it as `candidate` and the panel asks **Is this the same file?**. Yes moves every tag and link to the new id in one change (History: "Moved the tags and links of … to the file now in its place in …", undoable), and leaves nothing under the old id. Never automatic.

The cursors live in the function instance's memory, by connection, never in the database or a reply. Members ask for changes, and only owners and admins can write the connection row, so a cursor could only live in a record members write: a History entry and a sync to every browser behind each read, every old cursor kept in History, and a cursor any member could choose (Dropbox ties a cursor to the app and account, so a forged one could at worst replay changes or read a folder no longer chosen, whose entries the server drops). A cold instance starts fresh cursors with `list_folder/get_latest_cursor` and looks files up by id instead, at most 100 a request, on-screen files first. A file counts as covered by the feed only after it has been looked up, or seen in the feed, since its cursor started. An expired cursor (409 `reset`) starts its folder over the same way.

Facts the app got from a request are lost if the browser closes before saving them; the file's panel still looks it up by id when opened, and the next cold start checks every file again.

### Connection health

- `status` says when Dropbox refuses the connection (`problem.fix: "reconnect"`), when the server's own settings are at fault (`"server"`), or has passing trouble (`"retry"`). The Files page shows **Dropbox is no longer connected** with Dropbox's sentence to everyone, and no folder list; owners and admins get **Connect again**. The other two show their sentence with **Try again**.
- `list` of the top says which chosen folders the account can still reach. One it can't reach shows "*folder* can no longer be reached by *account*", and the other folders still list.

## One account for the company

The connection acts as the Dropbox account that allowed it. Everyone in the company sees what that account can see, inside the chosen folders, and all requests share that account's rate limit. If the account loses access to a folder, BuildTrack loses it too. So connect with an admin or shared office account that can see every job folder.

BuildTrack reads `root_info` from `users/get_current_account` when it connects:

| What Dropbox reports | Settings shows | `Dropbox-API-Path-Root` |
|---|---|---|
| No team | Personal Dropbox | not sent |
| A team, root namespace differs from home | Team space: *team name* | `{".tag": "root", "root": <root namespace>}` on every call |
| A team, root equals home (team folders inside each member's folder) | Dropbox team: *team name* | not sent |

The root namespace is stored in `file_connections.root_namespace`. If Dropbox answers 422 `invalid_root` (the team moved to a new team space), the server retries the call once with the root Dropbox names. That function instance keeps using the new root, so its later calls skip the 422. The new root is not stored: `connect_files` would also rewrite who connected and when, and `set_file_roots` changes only the folders. Storing it needs a migration.

## The token

- Dropbox gives a refresh token that lasts until it is revoked, and access tokens that last about 4 hours.
- The refresh token is sealed with AES-256-GCM under `FILES_TOKEN_KEY`, with the company and provider bound in as associated data. A value copied into another company's row does not open. `key_id` is a short hash of the key that sealed the row.
- Members can read the row, because the server reads it with the person's own token and holds no Supabase secret key. Without `FILES_TOKEN_KEY`, the row is useless.
- Each function instance keeps the access tokens it got in memory. It refreshes with 5 minutes left, and once more when Dropbox answers `expired_access_token`.
- No reply from `/api/files` contains a Dropbox token, the app secret or the sealed value. No log line does either: the server removes anything that looks like a token from what Dropbox says before it logs it or shows it.
- If anything fails after the code exchange and before `connect_files` stores the row (Dropbox, the state check or the database), the new grant is revoked.
- Connecting again revokes the grant it replaces. If that revoke fails (Dropbox is down, it refuses the app's secret, or the server lacks the key that sealed the old row), the old grant stays live at Dropbox, the server logs why, and `finish` replies with a `warning`. `/files/connected` shows it instead of going back to Settings: remove BuildTrack under Dropbox's connected apps, then connect again.
- If reading the row back after `connect_files` fails, the server can't tell which grant is stored. It revokes neither and answers 503 `unconfirmed`, and Settings shows what is connected. The grant that isn't stored stays live at Dropbox until BuildTrack is removed under connected apps.
- **Disconnect** revokes the current grant at Dropbox (`auth/token/revoke`), then deletes the row through `disconnect_files`. Tags and links stay. If the held access token has expired, the server refreshes it and revokes again. A grant Dropbox already refuses counts as revoked.
- Disconnect deletes the row even when Dropbox can't be told: it is down, it refuses the app's secret, the server can't open the row, or the server has no Dropbox app or a `FILES_TOKEN_KEY` that isn't valid. The server logs why, and Settings tells the admin to remove BuildTrack from Dropbox's connected apps. Only the database refusing `disconnect_files` keeps the row.
- A revoke that fails is logged, without the token.

The surest reset is to remove BuildTrack under connected apps in the Dropbox account's settings (dropbox.com/account/connected_apps). That ends every grant the app holds for the account, including any that BuildTrack failed to revoke.

To rotate the key, move the old value to `FILES_TOKEN_KEY_PREVIOUS` and put a new one in `FILES_TOKEN_KEY`. Rows sealed with the old key still open, and new connections use the new one. If the key that sealed the row is missing, `status` returns `problem.fix: "server"`: whoever runs BuildTrack sets that key again, as either setting. Connecting again would leave the old grant live, because only that key opens it. Rotating does not answer a leak: an old copy of the row and the old key give a working token until that grant is revoked. After a leak, disconnect, then remove BuildTrack from Dropbox's connected apps.

## The OAuth state

The `state` is the only thing that ties Dropbox's redirect to the person who started connecting. It needs no table:

- It is JSON with the company id, the person's user id, the redirect address, the connection row's `updated_at` when connecting started (empty with no row), 16 random bytes, and an expiry 10 minutes later.
- It is signed with HMAC-SHA256. The signing key is derived from `FILES_TOKEN_KEY` with HKDF for this one purpose, so signing and sealing never share key material. Only the server holds that key, so nobody else can make a state that verifies. A state signed with `FILES_TOKEN_KEY_PREVIOUS` also verifies during a rotation.
- On finish, the server refuses a state that it did not sign, that has expired, that another person or company started, that started on another address, or whose `updated_at` no longer matches the row. Connecting changes `updated_at`, so a state works once. Choosing folders or disconnecting in the meantime also ends it.
- Dropbox also lets each code be exchanged once.

The same Dropbox page can be allowed twice, which gives two codes for one state. Finish checks the state again just before `connect_files`, and reads the row back after it. A finish whose row another finish has already overwritten revokes its own grant. One small window is left: if both finishes pass the second check before either writes, and the first reads its row back before the second writes, the first grant stays live at Dropbox. Nothing stores its token. Closing the window needs a compare-and-set in `connect_files`, which is a migration. Both finishes also need the person's own BuildTrack token.

BuildTrack does not use PKCE. Dropbox's OAuth guide offers the `code_verifier` to public clients in place of the app secret, behind the app's **Allow public clients** setting. The guide does not say a server that sends its secret may send a verifier as well.

## `/api/files`

`api/files.js` runs `src/files-server/http.ts`. Every request is a `POST` of one JSON operation with `Authorization: Bearer <Supabase token>` and `X-BuildTrack-Company`. The types are in `src/files-server/api.ts`.

| `op` | Who | Does |
|---|---|---|
| `status` | any member | The connection, from the row and a live `users/get_current_account`. `problem` says when Dropbox no longer accepts it, or when the server's Dropbox settings are missing or not valid |
| `start` | owners and admins | The Dropbox authorize address, with a signed state |
| `finish` | the person who started | Checks the state, exchanges the code, reads the account, seals the token, calls `connect_files`. Revokes the grant it replaced, or says in `warning` that it couldn't. If a step after the exchange fails before the row is stored, revokes the new grant |
| `test` | any member | Reaches each chosen folder by id. Says which ones the account can no longer reach |
| `folders` | owners and admins | A folder's subfolders by id (`''` is the top), every page |
| `roots` | owners and admins | Looks up each chosen id, then calls `set_file_roots` |
| `disconnect` | owners and admins | Revokes at Dropbox, then calls `disconnect_files`, even without the server's Dropbox settings. `warning` says when Dropbox couldn't be told |
| `list` | any member | `folder: ''`: the chosen folders, each reachable or not. A folder id inside one: everything in it, every page (`list_folder`, `list_folder/continue`), folders first |
| `search` | any member | `search_v2` scoped to each reachable chosen folder by id, paged with `search/continue_v2`, at most 200 matches, each id once |
| `file` | any member | One item's facts by id |
| `thumbnails` | any member | Up to 25 ids, each checked first (or recently shown as inside), `small` (`w128h128`) or `large` (`w960h640`), from `get_thumbnail_batch` on the content host for those inside. Base64 JPEG |
| `link` | any member | A temporary link (`get_temporary_link`, about 4 hours) to a file |
| `changes` | any member | Up to 5,000 `{ id, path }` of tagged or linked files: what changed for them (see Fresh names). `seen` with current facts, or `gone` with `since` and maybe a `candidate`; `more` when Dropbox had more or files were left unchecked |

`list`, `search`, `file`, `thumbnails` and `link` answer only about what is inside the chosen folders, and refuse anything else with 404 `outside`. `changes` reports a file outside them as `gone`, the same as a deleted one, and asks Dropbox about a path only when it is inside a chosen folder. With `test`, they (and `changes`, one request each) are limited per person (429 `too_many_requests`, see One person at a time).

The server parses each request into one of the operations in `src/files-server/api.ts`, with its fields checked, before anything runs. Any other `op`, including names every JavaScript object has such as `constructor`, gets a 400.

Dropbox errors become BuildTrack's own sentences. Dropbox's text reaches people only as the `user_message` of a JSON error, with tokens removed and cut to 300 characters. The server logs everything else Dropbox says, with tokens removed. A 200 answer that isn't JSON is logged the same way and reported as an answer BuildTrack couldn't read.

- A 401 `expired_access_token` or `invalid_access_token` makes the server refresh once. If the refresh gets `invalid_grant`, or the fresh token is refused too, Dropbox no longer accepts the connection. `status` returns `problem.fix: "reconnect"`, and Settings offers owners and admins **Connect again**.
- A row sealed with a key the server doesn't have, or Dropbox settings that are missing or not valid, return `problem.fix: "server"`. Settings shows the sentence, which names the setting, with **Try again** and no **Connect again**. The connection still shows, and owners and admins can still disconnect.
- Anything that passes (Dropbox down, a rate limit, another refusal) returns `problem.fix: "retry"`. Settings shows the sentence, such as "Dropbox can't be reached right now", with **Try again**.
- A 429 from the API or the token endpoint, with `Retry-After` up to 10 seconds, is waited out once. `Retry-After` can be seconds or an HTTP date.

BuildTrack never deletes in Dropbox. `scripts/build-agent.mjs` fails the build, and `scripts/files.test.ts` fails, when `api/_files.mjs` names a Dropbox delete route.

In development, `vite.config.ts` does the callback's redirect and serves `/api/files` with the mode's settings. `npm run dev:live` connects with the Dropbox app's settings in `.env.live.local`.

## Looking at the connected screens without Dropbox

`npm run dev:dropbox` runs the app on its browser sample data, with `/api/files` served by the real Files service on `scripts/fake-dropbox.ts` and `scripts/fake-supabase.ts` (`scripts/dev-dropbox.ts`, loaded by `vite.config.ts` only in `--mode dropbox`). It starts connected as the owner with Jobs and Customers chosen. POST JSON to `/__dev/dropbox` to sign in as a member, revoke the connection, lose a chosen folder, rename, move, delete, restore or replace a file, expire the change-feed cursors, or start over. GET it to see how many times each operation was asked for. Connect goes the whole way round through a stand-in for Dropbox's page. Nothing of it is in a build: `vite.config.ts` loads it only in the dev server, and the app's own switch (`DEV_DROPBOX` in `src/plugins/files/client.ts`) needs both `import.meta.env.DEV` and the `dropbox` mode. Every build sets `DEV` to false, so even `vite build --mode dropbox` leaves the switch out, which `scripts/files.test.ts` checks in that build's output.

## Tests

`scripts/files.test.ts` (in `npm run test:agent`) runs the real `handleFilesRequest` against `scripts/fake-dropbox.ts` and `scripts/fake-supabase.ts`. The fake Dropbox follows Dropbox's documented OAuth, the routes above, their arguments and their errors, each on its own host. It refuses any delete route. The confinement checks in it cover a file outside every chosen folder, a `..` path, a renamed chosen folder (a file inside it allowed, one at its old path refused), a deleted one, a sibling whose name starts with the chosen folder's (`/Jobs` against `/Jobs Archive`), a look-alike name with the Kelvin sign, a chosen folder swapped for a look-alike between the lookups of one request, which ids reach `get_thumbnail_batch` and how many calls that takes, the remembered ids, and the throttle.

`scripts/files-feed.test.ts` runs `changes` on the fake's change feed (recursive cursors that remember the folder, deletions folded as Dropbox says to apply them, `has_more`, 409 `reset`) and applies the answers with `applyChanges` and `relinkFile`: rename, move within and between chosen folders, a folder renamed, a move out, delete and restore, a folder deleted, delete then a new file with the same name, a file saved anew and relinked, a forged request for a file and path outside, an expired cursor, a feed longer than one request reads, more files than one request looks up, an unreachable chosen folder, and `applyChanges` twice. `scripts/files-race.test.ts` has two people applying the same changes at once through the real sync, and a relink undone from History.

## Not yet tried with a real Dropbox

These were read from Dropbox's docs and need a real account. Write the answers here once they are known:

- An id survives a move between a member folder and a team folder.
- `id:<folder>/name` works as an upload and a move destination.
- A temporary link sends a file name, and a browser tab opens a PDF from it.
- A temporary upload link takes a 200 MB file, or refuses it at 150 MiB.
- How a folder rename looks in the change feed (the fake re-sends everything under the new path).
- A cursor from `list_folder/get_latest_cursor` with `recursive` returns deletions, not only new and changed files, from `list_folder/continue`.
- A file restored in Dropbox keeps its id; one saved by Word or AutoCAD gets a new one (the relink case).
- Whether a recursive cursor's paths follow a renamed chosen folder.
- Refreshing does not return a new refresh token.
- `sharing/get_file_metadata/batch` answers for files that were never shared.
- Each kind of account connects and lists its folders: personal, a Business team space, and the older Business model if such an account can be found.
