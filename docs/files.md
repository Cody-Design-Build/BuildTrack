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

The root namespace is stored in `file_connections.root_namespace`. If Dropbox answers 422 `invalid_root` (the team moved to a new team space), the server retries the call once with the root Dropbox names.

## The token

- Dropbox gives a refresh token that lasts until it is revoked, and access tokens that last about 4 hours.
- The refresh token is sealed with AES-256-GCM under `FILES_TOKEN_KEY`, with the company and provider bound in as associated data. A value copied into another company's row does not open. `key_id` is a short hash of the key that sealed the row.
- Members can read the row, because the server reads it with the person's own token and holds no Supabase secret key. Without `FILES_TOKEN_KEY`, the row is useless.
- Each function instance keeps the access tokens it got in memory. It refreshes with 5 minutes left, and once more when Dropbox answers `expired_access_token`.
- No reply from `/api/files` contains a Dropbox token, the app secret or the sealed value.
- **Disconnect** revokes the token at Dropbox (`auth/token/revoke`), then deletes the row through `disconnect_files`. Tags and links stay. A token that Dropbox already refuses, or that the server can no longer open, cannot be revoked, so the row is deleted anyway.

To rotate the key, move the old value to `FILES_TOKEN_KEY_PREVIOUS` and put a new one in `FILES_TOKEN_KEY`. Rows sealed with the old key still open, and new connections use the new one. Rotating does not answer a leak: an old copy of the row and the old key still give a working token. After a leak, disconnect and connect again.

## The OAuth state

The `state` is the only thing that ties Dropbox's redirect to the person who started connecting. It needs no table:

- It is JSON with the company id, the person's user id, the redirect address, the connection row's `updated_at` when connecting started (empty with no row), 16 random bytes, and an expiry 10 minutes later.
- It is signed with HMAC-SHA256. The signing key is derived from `FILES_TOKEN_KEY` with HKDF for this one purpose, so signing and sealing never share key material. Only the server holds that key, so nobody else can make a state that verifies. A state signed with `FILES_TOKEN_KEY_PREVIOUS` also verifies during a rotation.
- On finish, the server refuses a state that it did not sign, that has expired, that another person or company started, that started on another address, or whose `updated_at` no longer matches the row. Connecting changes `updated_at`, so a state works once. Choosing folders or disconnecting in the meantime also ends it.
- Dropbox also lets each code be exchanged once.

Two finishes that arrive at the same moment with the same state could both pass the `updated_at` check. Both would need the person's own BuildTrack token and two codes from Dropbox. This is accepted.

## `/api/files`

`api/files.js` runs `src/files-server/http.ts`. Every request is a `POST` of one JSON operation with `Authorization: Bearer <Supabase token>` and `X-BuildTrack-Company`. The types are in `src/files-server/api.ts`.

| `op` | Who | Does |
|---|---|---|
| `status` | any member | The connection, from the row and a live `users/get_current_account`. `problem` says when Dropbox no longer accepts it |
| `start` | owners and admins | The Dropbox authorize address, with a signed state |
| `finish` | the person who started | Checks the state, exchanges the code, reads the account, seals the token, calls `connect_files`. If the database refuses, the new token is revoked |
| `test` | any member | Reaches each chosen folder by id. Says which ones the account can no longer reach |
| `folders` | owners and admins | A folder's subfolders by id (`''` is the top), every page |
| `roots` | owners and admins | Looks up each chosen id, then calls `set_file_roots` |
| `disconnect` | owners and admins | Revokes at Dropbox, then calls `disconnect_files` |

Dropbox errors become sentences. A 429 with `Retry-After` up to 10 seconds is waited out once. A 401 means Dropbox no longer accepts the connection, and an owner or admin connects again.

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
