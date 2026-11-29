# Files and Dropbox

The Files page lists every file BuildTrack stores, with the company's tags and links. A company can also connect its Dropbox, so that BuildTrack can show the Dropbox folders an owner or admin chooses. This page covers the connection. Browsing Dropbox files comes next.

## Connecting

An owner or admin connects in **Settings → Files**:

1. **Connect Dropbox** opens Dropbox, which asks them to allow BuildTrack.
2. Dropbox sends them back to `/api/dropbox/callback`. That function has no BuildTrack sign-in, because the app keeps its session in the browser's storage. It only sends the browser on to `/files/connected` with Dropbox's `code`, `state` and `error`. It reads no data, holds no secret and sets no cookie.
3. `/files/connected` posts the code and state to `/api/files` with the person's token. The server checks the state, exchanges the code for a refresh token, reads the account, seals the token and stores it through `connect_files`.
4. Back in Settings, they choose the **Jobs** folder (required) and optionally **Customers**, **Vendors** and **Company**. Folders are stored by Dropbox id, so they survive renames and moves.

Members see who the connection acts as, what kind of Dropbox it is, when it was connected and by whom. Anyone can press **Test**, which reaches each chosen folder by id. Only owners and admins see **Connect**, the folder picker and **Disconnect**. The database enforces the same rule.

Local, preview and demo have no Supabase and no Dropbox. Settings says "Connect Dropbox on the live app" there.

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

The server parses each request into one of the operations in `src/files-server/api.ts`, with its fields checked, before anything runs. Any other `op`, including names every JavaScript object has such as `constructor`, gets a 400.

Dropbox errors become BuildTrack's own sentences. Dropbox's text reaches people only as the `user_message` of a JSON error, with tokens removed and cut to 300 characters. The server logs everything else Dropbox says, with tokens removed. A 200 answer that isn't JSON is logged the same way and reported as an answer BuildTrack couldn't read.

- A 401 `expired_access_token` or `invalid_access_token` makes the server refresh once. If the refresh gets `invalid_grant`, or the fresh token is refused too, Dropbox no longer accepts the connection. `status` returns `problem.fix: "reconnect"`, and Settings offers owners and admins **Connect again**.
- A row sealed with a key the server doesn't have, or Dropbox settings that are missing or not valid, return `problem.fix: "server"`. Settings shows the sentence, which names the setting, with **Try again** and no **Connect again**. The connection still shows, and owners and admins can still disconnect.
- Anything that passes (Dropbox down, a rate limit, another refusal) returns `problem.fix: "retry"`. Settings shows the sentence, such as "Dropbox can't be reached right now", with **Try again**.
- A 429 from the API or the token endpoint, with `Retry-After` up to 10 seconds, is waited out once. `Retry-After` can be seconds or an HTTP date.

BuildTrack never deletes in Dropbox. `scripts/build-agent.mjs` fails the build, and `scripts/files.test.ts` fails, when `api/_files.mjs` names a Dropbox delete route.

In development, `vite.config.ts` does the callback's redirect and serves `/api/files` with the mode's settings. `npm run dev:live` connects with the Dropbox app's settings in `.env.live.local`.

## Tests

`scripts/files.test.ts` (in `npm run test:agent`) runs the real `handleFilesRequest` against `scripts/fake-dropbox.ts` and `scripts/fake-supabase.ts`. The fake Dropbox follows Dropbox's documented OAuth, the routes above, and their errors. It refuses any delete route.

## Not yet tried with a real Dropbox

These were read from Dropbox's docs and need a real account. Write the answers here once they are known:

- An id survives a move between a member folder and a team folder.
- `id:<folder>/name` works as an upload and a move destination.
- A temporary link sends a file name, and a browser tab opens a PDF from it.
- A temporary upload link takes a 200 MB file, or refuses it at 150 MiB.
- How a folder rename looks in the change feed.
- Refreshing does not return a new refresh token.
- `sharing/get_file_metadata/batch` answers for files that were never shared.
- Each kind of account connects and lists its folders: personal, a Business team space, and the older Business model if such an account can be found.
