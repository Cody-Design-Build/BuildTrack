# Files and Dropbox

The Files page lists every file BuildTrack stores, with the company's tags and links. A company can also connect its Dropbox, so that BuildTrack can show the Dropbox folders an owner or admin chooses. This page covers the connection, browsing, uploading, job folders and the folder check.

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

Beginning an upload, committing one, looking one up, making a folder, making a job's folder and the folder check (`upload`, `commit`, `uploaded`, `mkdir`, `jobFolder`, `check`) count against the same allowance. Upload chunks (`chunk`) have their own: 60 at once, then 4 a second (`CHUNK_BURST`, `CHUNK_PER_SECOND` in `src/files-server/upload.ts`), so a 200 MB file's 48 chunks never wait on browsing, and browsing never waits on them. Each chunk is one Dropbox call, and only a confined `upload` begins a session. The page waits out a 429 by its `Retry-After`. Every chunk, like every upload, is also a Dropbox *data transport call*, which some Dropbox Business plans cap per team per month (Dropbox's data transport limit page); past the cap Dropbox refuses uploads with a message, which the row shows. A 200 MB file is about 50 such calls; a file sent by link is one.

A `changes` request counts as one of those requests, which pays for its chosen folders and the change feed (read at most once a minute per connection). The files it looks up by id (up to 100, each with one more call for the file now at a gone one's path) come out of a second allowance per person: 300 at once, then 5 a second. A request with fewer left looks up what it may and answers `more`, so `changes` is never refused for its lookups. 300 a minute is three times what one open browser asks for, and holds a member looping with made-up ids to about 670 Dropbox calls a minute (1,370 in its first minute), where it made about 6,000 (18,000) before. `scripts/files-feed.test.ts` measures both, and that a company of 20, each asking once a minute about 300 files on an instance that starts cold, is never held back.

What shares what, per person: every operation above but `chunk` counts against the 60-then-30-a-minute requests. Beyond that, each kind of work that can cost many Dropbox calls per request has an allowance that nothing else draws on: the lookups of `changes` (300, then 5 a second), the folders `jobFolder` makes (`FOLDER_BURST`: 120, then one every 2 seconds), the job folders `check` reads (`CHECK_BURST`: 150, then 2 a second; see The folder check), and upload chunks (60, then 4 a second). So a company check never slows the same person's fresh names, job folders or uploads, and the other way round. A member looping several kinds at once gets each allowance: alternating `check` and `changes` with four chosen folders made 1,328, 653 and 753 Dropbox calls in its first three minutes (`scripts/files-check.test.ts`): under 800 a minute once the first minute's allowances are spent, not in that first minute.

The count is kept in each function instance's memory, so it is best-effort: requests that land on different instances are counted separately, and a new instance starts everyone afresh.

### Tags and links on Dropbox files

A Dropbox file's id in BuildTrack's records is `dropbox:` and its Dropbox id. Its tags and links are records like a stored file's (`fileTaggings`, `fileLinks`). Its first tag or link also writes one `fileRefs` record of last-known facts (name, path, size, modified), so the file can be listed and searched without asking Dropbox. Later tag and link changes leave that record alone. When the file is shown (in a folder, in search, or in its panel) and Dropbox's facts differ, the record is refreshed. The Files page, record pages and Settings → Files all count from one list (`fileEntries`), which includes tagged or linked Dropbox files.

### Dropbox files as attachments

On a bill, a bid package or a bid, **Link from Files** sits beside Attach files while Dropbox is connected. It browses and searches the chosen folders, and the record keeps the chosen file as a `StoredFile` whose `fileId` is the Dropbox file's id here (`dropbox:id:…`), with its name, type, size and modified date as they were when it was picked. No copy is made: `getFile()` (`src/files.ts`) returns nothing for such an id, so it never reaches the browser's file store or the bucket. Opening it asks `/api/files` for a temporary link, so a file moved out of the chosen folders or deleted opens as "isn't in the chosen Dropbox folders any more". The attachment is the same file the Files page tags and links: one entry, with the record under **Attached to**. A browser tab still running older code lists such an attachment, says it can't open it, and keeps it when another attachment is added or removed. Where there is no Files service (local, previews, the demo) the button says to connect Dropbox on the live app.

A proposal's signed copy is always uploaded, never linked. It is the record of what the customer agreed to, and a Dropbox file can be changed, replaced or deleted by anyone with access to it there. A signed copy that holds a linked file anyway (written by hand or by an early build) still shows its name, reads "In Dropbox" and opens from Dropbox.

### Fresh names: renames, moves and deletes

People rename, move and delete files in Dropbox, and save files anew. When someone opens Files or a job's Files tab, the app asks `/api/files` for `changes` with every tagged or linked Dropbox file (its id, the path it was last seen at, and whether it is marked missing), the ones on screen first, and writes what came back with `applyChanges` (`src/plugins/files/files.ts`) through the normal store. At most once a minute per company in a browser, and never in a browser-only run. `applyChanges` writes only facts that changed, never tags or links, so the same answer applied twice, or by two people at once, writes nothing the second time.

The server (`src/files-server/feed.ts`) keeps one recursive cursor per chosen folder and reads `list_folder/continue` at most once a minute per connection, at most 5 pages a folder per request; the rest waits for the next request. A file the feed shows by id gets its new name and path. A deletion carries only a path, and a rename looks like a deletion plus a file with the same id at the new path, so a deletion never marks a file missing by itself: every file at or under a deleted path, or with another file now at its path, is looked up by id, and only one found in no chosen folder is reported `gone`. A file moved out of the chosen folders appears in the feed only as a deletion; the lookup finds it outside and it is reported exactly as a deleted one, with nothing about where it went. When a chosen folder can't be reached, nothing is reported gone.

A `gone` file's `fileRef` gets `missing: { since }` and keeps where it was last seen; lists show "Missing in Dropbox, last seen in …", and its tags and links stay. Its panel shows that from the mark without asking Dropbox, and **Check again** asks. If it comes back (restored, or moved back in), the mark clears. When a different file now sits at its last path (same name, same folder: an app that saves by writing a new file), the reply names it as `candidate` and the panel asks **Is this the same file?**. Yes moves every tag and link to the new id in one change (History: "Moved the tags and links of … to the file now in its place in …", undoable), and leaves nothing under the old id. Never automatic. The new file's `fileRef` keeps the old one's facts in `replaced`.

Two people at once: if someone who loaded before the relink tags or links the old file, the sync keeps that tag or link on the old id, which no longer has a `fileRef`. The app sends such a file with no path and no mark, the server looks it up even when it was checked, and `applyChanges` gives the `gone` answer the old facts back from `replaced`: the row reads like any other missing file and offers the same relink. Someone who untags or unlinks the old file during a relink loses that change, because the relink already moved the tag or link to the new id: last save wins, as for any two edits of the same thing.

The cursors live in the function instance's memory, by connection, never in the database or a reply. Members ask for changes, and only owners and admins can write the connection row, so a cursor could only live in a record members write: a History entry and a sync to every browser behind each read, every old cursor kept in History, and a cursor any member could choose (Dropbox ties a cursor to the app and account, so a forged one could at worst replay changes or read a folder no longer chosen, whose entries the server drops). A cold instance starts fresh cursors with `list_folder/get_latest_cursor` and looks files up by id instead, at most 100 a request, on-screen files first. A file counts as covered by the feed only after it has been looked up, or seen in the feed, since its cursor started. An expired cursor (409 `reset`) starts its folder over the same way.

A reply is lost when its browser closes or goes offline before saving it, and by then the feed has moved on. So the instance remembers what it answered about each file whose browser knew otherwise, and answers the same again, without asking Dropbox, while a browser still sends the old path or mark. Once a request shows the new facts, it forgets. A deletion in the feed, whichever request reads it, makes every file last found at or under it unchecked and forgets what was answered about it, and so does another file put at a file's path; so a browser that missed a rename still hears the file is gone once the renamed file is deleted or moved out (the two answered alike). A lookup made while another request read deletions or files put at paths isn't counted as checked, so its file is looked up again by the next request that asks. A file found inside is answered from memory only while its path is inside a folder chosen and reachable now; otherwise it is looked up again, so nothing outside the current folders is ever told from memory. Size and modified time aren't compared, so a lost change to only those waits until the file is next shown. What an instance remembers per connection is bounded: 10,000 checked files and 5,000 answers, the oldest forgotten first and looked up again when asked about. Files Dropbox has nothing for are logged as one count per request.

### Connection health

- `status` says when Dropbox refuses the connection (`problem.fix: "reconnect"`), when the server's own settings are at fault (`"server"`), or has passing trouble (`"retry"`). The Files page shows **Dropbox is no longer connected** with Dropbox's sentence to everyone, and no folder list; owners and admins get **Connect again**. The other two show their sentence with **Try again**.
- `list` of the top says which chosen folders the account can still reach. One it can't reach shows "*folder* can no longer be reached by *account*", and the other folders still list.

## Uploading and new folders

In **Folders**, with a folder open, any member can **Upload files** (several at once, or dropped anywhere on the page) and make a **New folder**. Members can already add attachments, so writing into the chosen folders is theirs too. Each upload has a row with its progress and **Cancel**; when it is saved the row says so, and names the file Dropbox saved it as when a file of that name was already there. Uploads go one at a time into the folder that was open when they were added, and the folder's list is read again after each.

- **The destination is BuildTrack's.** The request names the folder by its Dropbox id and gives a name. The server confines the folder (as above), checks the name (`src/files-server/names.ts`: no `/` or `\`, no control characters, not `.` or `..`, no leading space, no trailing space or period, none of the names Dropbox never syncs such as `desktop.ini` or `~$…`, a whole path under 260 characters, and none of the characters that can make a name read as something else: C1 controls, line and paragraph separators, bidirectional overrides and isolates (U+202A to U+202E, U+2066 to U+2069), broken surrogates, and invisible characters (U+200B to U+200D, U+2060, U+FEFF, U+00AD), except a zero-width joiner between two emoji, as in 👨‍👩‍👧), builds the path from the folder's path and that name, and checks that the path is inside a chosen folder. A name Dropbox can't take is refused with the reason, never changed. Look-alike slashes and dots (`∕`, `／`, `․`) are allowed: inside one name they are ordinary characters, Dropbox treats them so, and since the server builds the path they can't add a folder. This happens before a link is made, a session started or a folder created, and again when an upload is committed or looked up.
- **Never overwrite.** Files are written with mode `add` and `autorename`: a different file under a name that exists is saved as Dropbox's numbered name (`plan (1).pdf`), and an identical one is left as it is. New folders use `create_folder_v2` without autorename: a folder of that name already there is the answer (`existed`), never a second one.
- **Up to 150 MiB** (`UPLOAD_DIRECT_MAX`, one constant): the server makes a one-use temporary upload link (`get_temporary_upload_link`, its CommitInfo fixed by the server) and the browser POSTs the file straight to Dropbox. The link answers only with the content hash, so the server then looks the file up at the path it builds now, or, when Dropbox renamed it, reads the folder for the numbered copy with that hash. The 150 MiB is Dropbox's limit for `files/upload`; that the link shares it is inferred.
- **A link lasts 60 seconds** (`LINK_SECONDS`, Dropbox's shortest). The browser hashes the file before it asks for the link and POSTs at once, so a minute is plenty. Dropbox's limit is on *starting* the upload: one that started in time runs to the end however slow the line (as documented; not tried on a real account). A link that runs out first answers 410, and the browser asks for a fresh one once.
- **The window that remains.** A link's path is fixed when it is made. If an owner or admin renames, moves or deselects a chosen folder in the minute between the link and the POST, Dropbox can still write there: into the folder that is no longer chosen, or, after a rename, at the old path (Dropbox makes the missing folders again). The look-up afterwards checks the folder against the folders chosen *now*: a folder no longer among them gets `no_longer_chosen` ("BuildTrack can't confirm this upload…; if it reached Dropbox, it is in that folder in Dropbox itself"), and a file not where the folder now is gets `not_found_after_upload`, which says it may be where the folder used to be. Neither names a path, and the row doesn't show the file as saved. An upload session has no such window: its commit is confined again.
- **Above that**, the browser sends 4 MiB chunks to `/api/files` (an `application/octet-stream` body, its arguments in the `X-BuildTrack-Files-Arg` header), each relayed into an upload session (`upload_session/start`, `append_v2`, `finish`). No request to `/api/files` is over 4,194,304 bytes plus headers, under Vercel's 4.5 MB.
- **Checked end to end.** The browser hashes the file as Dropbox does (SHA-256 of each 4 MiB block's SHA-256). Each chunk carries its own hash, which the server and Dropbox both check, and the saved file's `content_hash` must equal the browser's. When it doesn't, Dropbox has saved a damaged copy, which BuildTrack can't delete: the row names it ("A damaged copy named … was saved in Dropbox … remove it in Dropbox") and, after **Try again** saves the good copy beside it (`name (1).ext`), names both. `content_hash` is optional in Dropbox's answers: when `finish` gives none, the file's metadata is read for it, and when neither has one the upload is reported saved without a hash.
- **Failures.** A step that fails passingly (no answer, an outage) is tried once more, then the row shows the sentence and **Try again**. A chunk whose answer was lost is sent again and accepted when Dropbox says it already has those bytes (`incorrect_offset` at the chunk's end), or, for the closing chunk, that the session is closed; the commit's whole-file hash still checks what arrived. A commit whose answer was lost has saved the file, and committing again is refused: after any commit failure that could mean that, the page looks the file up by folder, name and hash before committing again or giving up, and the server does the same when Dropbox refuses a commit. A rate limit, Dropbox's or BuildTrack's own (429 or `dropbox_busy`, with `Retry-After`), is waited out up to a minute at a time without counting as a failure. An unfinished upload session is left alone: it was never written into a folder, and Dropbox lets it go after 7 days.
- The temporary upload link goes only in the reply to the member who asked for it, and is never logged (logged Dropbox text has `apitul/…` removed).

## Job folders

Each job can have its own folder inside the **Jobs** folder, named and laid out from the company's **job folder template** (Settings → Files → Job folders). The template is company data, one `folderTemplates` record with id `jobs`: a name made of `{name}`, `{address}` and `{year}` (the job's start year), and up to 20 subfolders, each with what goes in it. Every company starts with the sample template, `{address}` with Plans, Photos, Contracts, Invoices and Bids. Everyone sees it; only owners and admins see **Edit template** and **Link existing jobs** (the database doesn't enforce this: like tags, the template is an ordinary record, and History shows and undoes any change).

A job's folder is a `recordFolders` record, id `dropbox|jobs:<job id>`: the folder's Dropbox id, the path it was last seen at, and each template subfolder's Dropbox id by the subfolder's own id in the template. Ids, never paths, so:

- **A job renamed in BuildTrack** keeps its folder. BuildTrack never renames anything in Dropbox.
- **The folder renamed or moved in Dropbox**, inside the chosen folders, keeps its job. Its Files tab shows where it is now and saves the new path.
- **A subfolder renamed in Dropbox** (Plans to Drawings) keeps its id and shows as `Plans: called “Drawings” in Dropbox`. A subfolder renamed in the template keeps its id too, and the job's folder shows the old name as differing.
- **The folder moved outside the chosen folders, or deleted** (the two look the same, by design): the tab says the folder isn't in the chosen folders any more, with **Try again** and **Make “<name>”**. Nothing is made until someone presses it. A subfolder moved away shows as missing.
- **Two jobs never share a folder.** When the template gives two jobs the same name (a repeat customer at one address under `{address}`), the second job's tab says which job has the folder of that name and offers **Make “<name> - <job's name>”** instead (its start date, then its id, when its name adds nothing), made only when pressed. Use this folder, Or link a folder, Link existing jobs and saving what Make folder found all refuse another job's folder with that job's name (`folderOwner`, `src/plugins/files/folders.ts`), and the browser names the folders other jobs have in the request (`others`), so the server refuses one before anything is listed or made in it.
- **A name the template can't make** (empty because the job has no address under `{address}`, or one Dropbox can't take) is said, with what to fill in, instead of a Make button. A folder made by hand whose name differs only by case or by spaces at its ends is the same folder.

**On the job's Files tab** (any member), below its files:

- With a folder: its path, Open in Dropbox, each template subfolder as there, renamed or missing, the **Folder check** (see The folder check) with **Make missing folders** when one is missing, and the folder to browse, with Upload files and New folder in any folder inside it.
- Without one: the folder in Jobs with the template's name for the job, or that looks like the job's (**Use this folder**), **Make folder** with the name the template gives when no folder has it, **Or link a folder already in Jobs**, and **Needs no folder** to leave it out of the folder check. Linking reads the folder first and stores the template subfolders found in it. Opening the tab makes nothing: a job made before job folders may have a folder named some other way, and making one beside it would be a duplicate.

**Link existing jobs** (owners and admins, in Settings → Files) reads the Jobs folder once and lists every job without a folder, each with the folder that fits it best: the template's name for it, then the job's name, then its house number and street ("2243 Lincoln") or its whole address. A folder is suggested only when exactly one fits a job that well and no other job fits it as well. The person checks, changes and unchecks, then **Link** writes the links in one change. Each chosen folder is read once (one `list` each, waiting out the allowance when it runs low) and the template subfolders found in it by name are stored with the link, so renaming one in the template later still finds it by id. Nothing is made in Dropbox; the missing ones are made from the job's tab. A folder that couldn't be read leaves its job unlinked, and says why. What remains: a template subfolder renamed before a job's folder had a folder by its old name is looked for under its new name only, and made under it when missing.

**Making a folder** (`jobFolder`, `src/files-server/folders.ts`) is safe to repeat and safe when two people do it at once:

1. Every name goes through `names.ts` before anything is written.
2. The folder by its stored id when there is one, read before the chosen folders: it must be a folder inside them, or the request is refused as `outside` and nothing is made. Otherwise the folder of that name in Jobs (Dropbox ignores case), made with `create_folder_v2` and no autorename when there is none. A conflict means someone made it a moment ago: that one is adopted, counted in one log line per request. One that is another job's (`others`) is refused (`other_jobs_folder`).
3. The job's folder, made or found, is read by its id and checked against the folders chosen now before any subfolder is made. If an owner renames or moves Jobs between the lookup and the write, Dropbox makes the job's folder at Jobs' old path (with the parent it needs), outside the chosen folders, and the request stops there: one folder, as with New folder. Jobs renamed while the subfolders are being made can still leave the rest at the old path.
4. A folder found is listed once; each template subfolder is the one with its stored id, else the one with its name (ignoring case and spaces at its ends), else made, one at a time.
5. The folder and subfolders are checked against the chosen folders as they are after the writes, so nothing outside is handed back.

It never makes a second folder or a numbered copy, and an existing folder (made by hand, or by an earlier try that stopped halfway) is adopted with only its missing subfolders made. With R chosen folders and N subfolders it costs 2R + 2 Dropbox calls by stored id plus one per missing subfolder, and at most 2R + N + 4 by name, plus a page per 2,000 entries past the first: 13 for a new job with five subfolders and two chosen folders, 6 by id or 8 by name when everything is there. Each folder another person made in the same moment adds the lookup after the conflict, and the job's folder one more listing: at most 2R + 2N + 6 (52 measured with R = 4, N = 20). A request refused for its allowance has cost at most R + 4.

It counts once against the person's allowance (One person at a time). The folders it would make come out of an allowance of their own (`FOLDER_BURST` in `src/files-server/folders.ts`): 120 at once, then one every 2 seconds, all of a request's or none, before anything is written; short of it, nothing is made and the reply says how long to wait. 120 is an owner making folders for six new jobs with 20 subfolders each in a minute, never refused; 30 a minute after that is what New folder lets a looping member make (one folder a request, 30 requests a minute). Measured on the fake (`scripts/files-folders.test.ts`, and the review's attack test with four chosen folders), a member looping new names with 20 subfolders each, a request every 2 seconds: 147 folders in the first minute, then 21 to 42 a minute (New folder looped: 30); with two chosen folders 86 to 112 Dropbox calls a minute after the first, with four 90 to 120 (270 in the first). The browser saves what came back with `saveJobFolder` (`src/plugins/files/folders.ts`), which writes nothing when it is already saved, and nothing when another job has the folder.

### Attachments go to the job's folder

A file attached with **Attach files** to a bill, a bid package or a bid goes to its job's Dropbox folder when Dropbox is connected and the job's folder is stored (`recordFolders`). The record keeps it as a linked file (`dropbox:id:…`), exactly as if it had been linked from Files, and nothing is stored in BuildTrack's file store or bucket. Files already attached stay where they are: nothing is moved.

- **Which subfolder** is the template's choice, per kind of record: `uploads` on the `jobs` template maps the record's list (`bills`, `bidPackages`, `bids`) to a template subfolder's id. The starter template sends bills to Invoices and bid packages and bids to Bids. A kind with no choice, or one naming a subfolder no longer in the template, goes to the job's folder itself. A template saved before `uploads` existed is read with the starter template's choices for the subfolders it has (`uploadsTo` in `src/plugins/files/folders.ts`). Owners and admins change it in the template form under **Where attachments go**; everyone sees it on the Job folders card. The kinds come from the plugins that are on (`attachmentKinds` in their `base.ts`).
- **Which folder in Dropbox**: the subfolder's stored id. When BuildTrack has none yet (a folder linked from **Link existing jobs** whose tab hasn't listed it), the job's folder is listed once and the subfolder found by name; when it isn't there, the file goes to the job's folder itself and the note says so ("The job's folder has no Invoices folder yet: make it from the job's Files tab"). An upload never makes a folder, and never makes the job's folder: only the Files tab does.
- **The upload** is the same as from the Folders view (`sendFile`, mode `add` with autorename, confined by the server). Attachments are still limited to 25 MB each, so a file Dropbox doesn't take can always be stored instead.
- **What the person sees**: while it goes, a line under the attachments ("Sending Invoice 1042.pdf to Dropbox: 40% of 2.0 MB"); then "Invoice 1042.pdf is in Dropbox, in /Jobs/2243 Lincoln Way/Invoices.", or Dropbox's numbered name when a file of that name was there. The row reads `In Dropbox`. Leaving the page while a file is on its way asks first.

**Stored as before, with nothing said**: no Dropbox connected, a connection Dropbox refuses (`status` with `problem`), a job with no folder, a record with no job, the Files plugin off, and every place with no Files service (local, previews, the demo). A job with no folder, and a browser-only run, ask `/api/files` nothing.

**Stored in BuildTrack instead, with the reason** ("Receipt.pdf couldn't go to Dropbox. … It's saved in BuildTrack instead."), when Dropbox doesn't take a file:

| What happened | Where the file is | The reason the person reads |
|---|---|---|
| The job's folder, or the subfolder, was moved out of the chosen folders, deleted, or its stored id is stale (`outside`) | BuildTrack | *path* can no longer be found in the chosen Dropbox folders. |
| Dropbox or the service is down, or a rate limit lasted past the waits | BuildTrack | The service's sentence, without "try again" |
| The connection dropped, or the browser went offline, mid-upload | BuildTrack | The upload was cut off. Check the connection. |
| A name Dropbox can't take (`names.ts`) | BuildTrack | Why Dropbox can't take it |
| Dropbox saved other bytes than were sent (`hash_mismatch`) | BuildTrack; a damaged copy in Dropbox | It saved a damaged copy named … in *path*: remove it in Dropbox. |
| The upload can't be confirmed (`no_longer_chosen`, `not_found_after_upload`) | BuildTrack, and maybe Dropbox too | BuildTrack couldn't confirm it reached *path*. If it did, it is in Dropbox as well. |
| BuildTrack's own store fails too | Nowhere: the person still has their file | It isn't attached: add it again. |

**The same file again.** Dropbox's `add` mode gives back the identical file already in the folder, so attaching the same file twice (or a file already linked with Link from Files) comes back with an id the record already holds. It isn't added a second time, and the note says "<file> is already attached." Link from Files says the same for a file already on the record. Each row has its own key, and Remove takes exactly one row, even when old data holds the same file twice.

**Saved against the record as it is then.** `Attachments` hands its caller a change (`AttachmentsChange`) that the caller applies inside `update()` to the record's attachments as they are at that moment (`withAdded`, `withoutOne` in `src/components/attach.ts`). So a removal or a link made while a file is on its way, here or from another tab or person, stays when the upload ends. The stored path saves the same way.

The last but one can leave the file in both places. That is the one case where a copy may be duplicated, chosen over the alternative of not storing a file BuildTrack can't confirm arrived.

A proposal's signed copy never goes to Dropbox: Approve and Replace signed copy keep calling `storeUpload` (see Dropbox files as attachments).

The folder check (below) counts a file attached into the job's folder itself, because its kind is sent to the job's folder or its subfolder isn't made yet, as a loose file in the top folder, with the subfolder it belongs in.

## The folder check

**What doesn't fit the template, and a fix.** On a job's Files tab, under its folder's path, **Folder check** lists what about the folder doesn't fit the company's template, read from the listing the tab already made (no Dropbox call of its own). On the Files page (Dropbox, any member), **Check job folders** does every job: the rules are `folderCheck` in `src/plugins/files/check.ts`, pure, so agents can run the same ones.

| Finding | Fix |
|---|---|
| A job with no folder | **Use this folder**, **Make folder** or link one (the tab's own buttons), or **Needs no folder** |
| Its folder isn't in the chosen folders (moved out or deleted, told apart from nothing) | **Make “<name>”** or **Try again** (the tab's notice). Not ignorable: the link is broken |
| Its folder is in Customers, Vendors or Company, not Jobs | Say so, with **Open in Dropbox**: move it into Jobs there. The job keeps its folder by id wherever it is |
| A template folder missing | **Make missing folders** (all the missing ones not ignored, one request) |
| A folder that isn't in the template | **Use as** a missing template folder (BuildTrack keeps that folder's id for it: Permits stands for Contracts, called by its own name), or move what it holds in Dropbox |
| A file loose in the job's top folder | Say which template folder it belongs in, from the words of its name and of each subfolder's name and description (a picture counts as a photo, a CAD file as a drawing; none when nothing fits or two tie), with **Open in Dropbox**: move it there |
| A file linked to the job that is missing in Dropbox | **Open** (its panel: Check again, and Is this the same file?), **Unlink** when it is linked to the job |
| Its folder is also another job's (saved before two jobs were kept from sharing one) | Say so: link or make another folder for one of them. Not ignorable |
| A folder more than one page long (over 2,000 items, company check only) | Say it was checked in part. Not ignorable, so such a job never counts as fitting |

A job with no folder whose template name is already another job's folder in Jobs reads `no folder (“<name>” is <job>'s)` in the company check; its tab shows #99's alert and the suffixed **Make** button, with the check's **Needs no folder** under them.

Every other finding has **Ignore**, and ignored ones are listed under the check with **Stop ignoring**. An ignore counts for the job its record names (`of`), never by its id. **BuildTrack never moves, renames or deletes anything in Dropbox**, so the plan's "move it" fix is the words for what to move, never a button: the server has no move route, and `dropbox-scopes.test.ts` fails on one.

Checking changes nothing. Each fix is one change in History: Use as and Make rewrite the job's `recordFolders` record, Unlink removes a link, Ignore and Stop ignoring add or remove one `folderIgnores` record. A folder made in Dropbox stays there when its change is undone: BuildTrack never deletes.

An ignored finding is its own record, `{ id, of, finding }`, id `dropbox|jobs:<job id>|<finding key>`, in the plugin's list `folderIgnores`. The key names a file or folder by its Dropbox id (`loose:id:…`, `extra:id:…`, `missing-file:dropbox:id:…`) or a template folder by its template id (`missing:plans`), so a file renamed in Dropbox stays ignored. Not a field of the `RecordFolder`: a job with no folder has none, and every listing of the folder may rewrite that record, so two people at once would lose one change. Two people ignoring two findings at once keep both, as with tags.

**The company's check** reads the Jobs folder once (for jobs without a folder, to suggest the one that fits) and the jobs' folders through `check`, `CHECK_MAX` (10) a request (`src/files-server/check.ts`): each folder is looked up by id, then the chosen folders, and one inside is listed (one page of up to 2,000; a bigger folder says it was checked in part). One outside, one Dropbox doesn't have and an id that isn't a folder all answer `outside` after the same single call. The page shows `Checked n of N jobs` with a progress bar, waits out the person's allowance rather than failing, has **Stop**, and **Continue** reads only what is left, after a stop or a failed request. Each job that doesn't fit links to its Files tab, where the fixes are; a job with no folder can be marked **Needs no folder** from the list.

What it costs in Dropbox calls, with R chosen folders and F job folders:

- One job, on its tab: none beyond the tab's own listing.
- The company: at least ⌈F/10⌉ `check` requests (more when some folders come back `later`), 2F calls for the folders and R a request, plus 1 + R (and a page per 2,000 entries) for the Jobs folder when a job has no folder (`scripts/files-check.test.ts`).
- Each `check` request is one of the person's 30 a minute (One person at a time), and each folder takes one from the person's allowance for checks, which nothing else draws on (`CHECK_BURST` in `src/files-server/check.ts`: 150 at once, then 2 a second). A folder it has no room for comes back `later` with a `retryAfter`; nothing is refused for it. Measured on the fake with two chosen folders: 50 folders take 5 requests, 110 calls and 3 seconds; 200 take 23 requests, 446 calls and 27 seconds with the waits. Straight after the 200, the same person's `changes` answered 50 of 50 files at once, and `jobFolder` and `upload` went through.
- A member looping `check` on real folders (two calls each, the dearest kind), in minutes 1, 2 and 3: with two chosen folders 356, 120, 124 calls at one folder a request, 644, 240, 248 at three and 634, 302, 302 at ten; with four, 534, 180, 186, then 808, 300, 310, then 734, 360, 360. Steady, well under the 800 a minute `throttle.ts` documents; the first minute, up to about 810 with four chosen folders.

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
| `changes` | any member | Up to 5,000 `{ id, path, missing? }` of tagged or linked files: what changed for them (see Fresh names). `seen` with current facts, or `gone` with `since` and maybe a `candidate`; `more` when Dropbox had more or files were left unchecked |
| `upload` | any member | `folder` (id), `name`, `size`: a one-use upload link for the path the server built (up to 150 MiB), or an upload session |
| `chunk` | any member | An `application/octet-stream` body of up to 4 MiB with `{session, offset, hash, close}` in `X-BuildTrack-Files-Arg`: `append_v2` |
| `commit` | any member | `folder`, `name`, `size`, `session`, `hash`: confines again and saves the session (`finish`, mode `add`, autorename) |
| `uploaded` | any member | `folder`, `name`, `hash`: the file a link saved, at the path the server fixed or as Dropbox's numbered copy |
| `mkdir` | any member | `folder`, `name`: `create_folder_v2` without autorename; an existing folder of that name comes back with `existed` |
| `jobFolder` | any member | `name`, `folder` (the stored id, if any), `others` (folders other jobs have), `subfolders` (`key`, `name`, stored `id`): makes or finds the job's folder in Jobs and its subfolders, never one of `others` (see Job folders) |
| `check` | any member | `folders`: 1 to 10 job folder ids. Each `listed` (where it is, the chosen folder it is in, one page of what is directly in it, `more`), `outside`, or `later` with `retryAfter` (see The folder check) |

`list`, `search`, `file`, `thumbnails`, `link`, `upload`, `commit`, `uploaded`, `mkdir`, `jobFolder` and `check` answer only about what is inside the chosen folders, and refuse anything else with 404 `outside`. `changes` reports a file outside them as `gone`, the same as a deleted one, and asks Dropbox about a path only when it is inside a chosen folder. With `test`, they (and `changes`, one request each, plus allowances of their own for the lookups of `changes`, the folders `jobFolder` makes and the job folders `check` reads) are limited per person (429 `too_many_requests`, see One person at a time); `chunk` has its own allowance there.

The server parses each request into one of the operations in `src/files-server/api.ts`, with its fields checked, before anything runs. Any other `op`, including names every JavaScript object has such as `constructor`, gets a 400.

Dropbox errors become BuildTrack's own sentences. Dropbox's text reaches people only as the `user_message` of a JSON error, with tokens removed and cut to 300 characters. The server logs everything else Dropbox says, with tokens removed. A 200 answer that isn't JSON is logged the same way and reported as an answer BuildTrack couldn't read.

- A 401 `expired_access_token` or `invalid_access_token` makes the server refresh once. If the refresh gets `invalid_grant`, or the fresh token is refused too, Dropbox no longer accepts the connection. `status` returns `problem.fix: "reconnect"`, and Settings offers owners and admins **Connect again**.
- A row sealed with a key the server doesn't have, or Dropbox settings that are missing or not valid, return `problem.fix: "server"`. Settings shows the sentence, which names the setting, with **Try again** and no **Connect again**. The connection still shows, and owners and admins can still disconnect.
- Anything that passes (Dropbox down, a rate limit, another refusal) returns `problem.fix: "retry"`. Settings shows the sentence, such as "Dropbox can't be reached right now", with **Try again**.
- A 429 from the API or the token endpoint, with `Retry-After` up to 10 seconds, is waited out once. `Retry-After` can be seconds or an HTTP date. A longer one is answered as `dropbox_busy` with the same `Retry-After`.

BuildTrack never deletes in Dropbox. `scripts/build-agent.mjs` fails the build, and `scripts/files.test.ts` fails, when `api/_files.mjs` names a Dropbox delete route.

In development, `vite.config.ts` does the callback's redirect and serves `/api/files` with the mode's settings. `npm run dev:live` connects with the Dropbox app's settings in `.env.live.local`.

## Looking at the connected screens without Dropbox

`npm run dev:dropbox` runs the app on its browser sample data, with `/api/files` served by the real Files service on `scripts/fake-dropbox.ts` and `scripts/fake-supabase.ts` (`scripts/dev-dropbox.ts`, loaded by `vite.config.ts` only in `--mode dropbox`). It starts connected as the owner with Jobs and Customers chosen. POST JSON to `/__dev/dropbox` to sign in as a member, revoke the connection, lose a chosen folder, rename, move, delete, restore or replace a file, expire the change-feed cursors, rate-limit or fail upload calls, lose an upload answer, damage the next upload, or start over. GET it to see how many times each operation was asked for, and the largest request that reached `/api/files`. Temporary upload links point at a second small server on another port, so the browser's upload is cross-origin as it is to Dropbox. Connect goes the whole way round through a stand-in for Dropbox's page. Nothing of it is in a build: `vite.config.ts` loads it only in the dev server, and the app's own switch (`DEV_DROPBOX` in `src/plugins/files/client.ts`) needs both `import.meta.env.DEV` and the `dropbox` mode. Every build sets `DEV` to false, so even `vite build --mode dropbox` leaves the switch out, which `scripts/files.test.ts` checks in that build's output.

## Tests

`scripts/files.test.ts` (in `npm run test:agent`) runs the real `handleFilesRequest` against `scripts/fake-dropbox.ts` and `scripts/fake-supabase.ts`. The fake Dropbox follows Dropbox's documented OAuth, the routes above, their arguments and their errors, each on its own host. It refuses any delete route. The confinement checks in it cover a file outside every chosen folder, a `..` path, a renamed chosen folder (a file inside it allowed, one at its old path refused), a deleted one, a sibling whose name starts with the chosen folder's (`/Jobs` against `/Jobs Archive`), a look-alike name with the Kelvin sign, a chosen folder swapped for a look-alike between the lookups of one request, which ids reach `get_thumbnail_batch` and how many calls that takes, the remembered ids, and the throttle.

`scripts/files-feed.test.ts` runs `changes` on the fake's change feed (recursive cursors that remember the folder, deletions folded as Dropbox says to apply them, `has_more`, 409 `reset`) and applies the answers with `applyChanges` and `relinkFile`: rename, move within and between chosen folders, a folder renamed, a move out, delete and restore, a folder deleted, delete then a new file with the same name, a file saved anew and relinked, a forged request for a file and path outside, an expired cursor, a feed longer than one request reads, more files than one request looks up, an unreachable chosen folder, a reply lost before its browser saved it (told again, but not from a folder that can't be reached now), a link added to a file during its relink, one log line for many files Dropbox doesn't have, made-up ids past what an instance remembers, a member looping (Dropbox calls a minute against the throttle), a company of 20 never held back, and `applyChanges` twice. `scripts/files-race.test.ts` has two people applying the same changes at once through the real sync, a relink undone from History, and a relink racing another person's tag or link on the old file.

`scripts/files-folders.test.ts` (also in `npm run test:agent`) makes job folders the same way: a new job's folder and subfolders and the calls it takes, the same again with stored ids and without, a folder made by hand with some subfolders, a folder another person made between the lookup and the write, two people at once, a subfolder and the job's folder renamed and moved by hand, a folder moved out, a file in the way, names Dropbox can't take, more than 20 subfolders, another job's folder refused before anything is written, hand-made names with spaces at their ends, Jobs renamed between the lookup and the write (one folder outside), a stored id read before the chosen folders, one log line for folders adopted after a conflict, and the allowances (six new jobs from an owner in a minute, a member looping beside New folder looped); then the rules: the template and its names, saving what was found twice, a listing that adopts and moves, matching existing jobs, two jobs that the template names the same, subfolder ids stored when a job is linked, and invisible characters in names.

`scripts/files-check.test.ts` (also in `npm run test:agent`) runs the folder check on the fake: one case per finding, the company's check through `check` with what stays outside told apart from nothing, each fix applied and the check run again, ignoring (after a reload, after a rename in Dropbox, never across jobs, never a partial check), Use as refusing anything but a folder directly in the job's folder that is no job's, that nothing is moved, copied or deleted and a fix into a folder outside is refused, the calls for 50 and 200 job folders and what the same person can do straight after, members looping with two and four chosen folders, and `folderCheck` on 2,000 entries.

`scripts/files-attach.test.ts` (also in `npm run test:agent`) covers attachments into the job's folder: the subfolder for each kind from the template and from a template saved before it chose, the plan decided without asking Dropbox, a bill's file saved in Invoices through the real service and listed once under the bill, a subfolder found by name and a missing one, a job folder moved out, the words for each failure, and `attachFile` storing the file in BuildTrack whenever Dropbox doesn't take it.

`scripts/files-upload.test.ts` (also in `npm run test:agent`) covers uploading and new folders the same way: a 5 MB file through a temporary upload link and a 200 MB one in chunks (the largest request it measures), a name that exists, identical contents, a failed and a lost chunk, a folder moved out between start and commit, names Dropbox can't take, and a folder that already exists.

## Not yet tried with a real Dropbox

These were read from Dropbox's docs and need a real account. Write the answers here once they are known:

- An id survives a move between a member folder and a team folder.
- `id:<folder>/name` works as an upload and a move destination.
- A temporary link sends a file name, and a browser tab opens a PDF from it.
- A temporary upload link takes a 200 MB file, or refuses it at 150 MiB. If it takes it, `UPLOAD_DIRECT_MAX` can rise.
- How a folder rename looks in the change feed (the fake re-sends everything under the new path).
- A cursor from `list_folder/get_latest_cursor` with `recursive` returns deletions, not only new and changed files, from `list_folder/continue`.
- A file restored in Dropbox keeps its id; one saved by Word or AutoCAD gets a new one (the relink case).
- Whether a recursive cursor's paths follow a renamed chosen folder.
- A temporary upload link's CommitInfo path is read under the path root it was made with (a team space).
- Dropbox's autorename names a copy `name (1).ext` (its docs show `document (2).txt`); the look-up after a link accepts any number.
- A browser POST to a real link answers with CORS (measured on a made-up link only).
- A 4 MiB chunk plus headers gets through a Vercel function.
- What Dropbox answers to a closing `append_v2` sent again (the fake answers `closed`).
- What Dropbox answers to `finish` on a session already finished (the fake answers `lookup_failed/closed`; the server looks the file up after any refusal).
- Whether `finish` always returns `content_hash`.
- How Dropbox treats names with look-alike characters (`∕`, `／`, `․`).
- That a link that started its POST within 60 seconds completes however long the upload takes.
- Refreshing does not return a new refresh token.
- `sharing/get_file_metadata/batch` answers for files that were never shared.
- Each kind of account connects and lists its folders: personal, a Business team space, and the older Business model if such an account can be found.
- `create_folder_v2` without autorename answers `path/conflict/folder` for a folder that differs only in case, and `files/get_metadata` by path finds it.
- `create_folder_v2` makes missing parent folders (the fake does): a Jobs folder renamed between the lookup and the write gets the job's folder at its old path, which is found outside before any subfolder is made.
- Making five subfolders one after another in a new folder stays under 3 seconds (the plan's limit), and never meets `too_many_write_operations`.
