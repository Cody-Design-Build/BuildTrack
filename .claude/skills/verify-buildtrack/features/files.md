# Files

Files lets a person see every file BuildTrack stores (bill attachments, bid package files, bid quotes and signed copies of proposals and change orders) in one place, each under the record it belongs to, search them, and open one in a side panel to preview it, see where it is used and download it. Files take the company's tags and links to any job, person, company or document; Settings → Files keeps the list of tags. Each job has a Files tab, and each person, company and document page a Files section, listing that record's files with `Link a file` and `Unlink`.

## Sub-features

- `files-empty` says where files come from when nothing is attached yet.
- `files-list` lists each file under its kind of record, with the record, its job, size and date added.
- `files-search` narrows the list by file name, record, job or party.
- `files-panel` previews a file, lists the records it is used on, and offers Download.
- `files-off` with the Files plugin off, the menu entry is gone and `/files` says the plugin is off.
- `files-views` switches between **Linked to** (each file under each kind of record it's on or linked to) and **Tags** (each file under each tag, then `No tags`). The choice is remembered in this browser.
- `files-tag` chooses files by their checkboxes and tags them from the `Tag` menu; a tag every chosen file has is ticked, and choosing it takes it off. `New tag…` in the menu makes a tag and puts it on the chosen files. The `Chosen files` bar stays at the top while the list scrolls.
- `files-link` links chosen files to a record with `Link` (a dialog with a finder), or one file from its panel's finder; the panel lists links with `Unlink`.
- `files-history` the panel's `History` lists each tag and link change to the file, and each undoes on its own.
- `files-settings` Settings → Files adds, edits and deletes tags (name of at most 40 characters, colour, what it's for), and counts each tag's files from the same list the page shows.
- `files-on-records` a job's `Files` tab lists the files on its bills, bid packages, bids and signed proposals and the files linked to the job or its documents; a person's or company's `Files` section lists the files on their documents and linked to them; a budget's, invoice's, bill's or bid package's `Files` section lists its attachments and the files linked to it. Each file opens the side panel; `Link a file` links any stored file; `Unlink <file>` removes a link to this record.
- `files-dropbox` Settings → Files starts with a `Dropbox` card. In a browser-only run (and on previews and the demo) it says `Connect Dropbox on the live app`, and `/files/connected` says the same; neither calls `/api/files`. Connecting, the folder picker, Test and Disconnect need the live app and a real Dropbox; `scripts/files.test.ts` proves them on a fake Dropbox.

## How to get to it (user POV)

- Choose `Files` in the sidebar, under Records.
- Go to `/files`.
- A file attached on a bill's, bid package's or bid's page, or a signed copy on a proposal, appears there.
- On a job, the `Files` tab (last, after Documents) in `navigation:Job sections`.
- On a person's page (`/people?id=…`) or a company's (`/accounts?id=…`), the `Files` section.
- On a bill's or bid package's page, the `Files` section above the Log; on a budget's or invoice's page, the same section in its `Details` view (`group:View`).

## Driving it with bt

Preconditions:

- Baseline run. The sample data has no files. The recipe attaches `public/favicon.svg` (an image) to the sample bill `Bill 12-1` on job `2243 Lincoln - Remodel`.

- **Empty.** Run `bt goto /files`. The heading `Files` appears and the page says files attached to bills, bid packages and bids, and signed copies, show here.
- **Attach a file.** Run `bt goto /bills/bill-j12-1`, then `bt upload --css "input[type=file]" --file public/favicon.svg`. The Attachments card lists `favicon.svg`.
- **Listed.** Run `bt goto /files`. A section `Bills` with count `1` has a row `favicon.svg` whose Attached to column links `Bill 12-1`, and the Job column reads `2243 Lincoln - Remodel`. The toolbar reads `1 file`.
- **Search.** Run `bt fill --label "Search files" --value "lincoln"`; the row stays. Run `bt fill --label "Search files" --value "nothing like this"`; the page says `No files match`. Clear it with `bt fill --label "Search files" --value ""`.
- **Panel.** Run `bt click --role button --name favicon.svg`. A dialog titled `favicon.svg` shows the image, Size, Type `image/svg+xml`, Added, `Used on` with a link `Bill 12-1`, and a `Download` link. Run `bt snapshot --in "dialog:favicon.svg" --path files/files-panel.aria.txt`.
- **Its link.** Run `bt click --in "dialog:favicon.svg" --role link --name "Bill 12-1"`. `bt url` prints `/bills/bill-j12-1`.
- **Saved.** Run `bt db bills --where "id=bill-j12-1" --fields attachments`. One attachment named `favicon.svg`.
- **Off.** Run `bt goto "/settings?section=plugins"`, `bt click --role switch --name "Files on"`. The sidebar has no `Files` entry. Run `bt goto /files`; the page says `The Files plugin is turned off`. Turn it back on with the same click.
- **Another plugin off, after a reload.** Attach a file on a bid package (`bt goto /bids/bp-j7-1`, `bt click --role button --name Scope`, then the upload above). Turn Bids off in `/settings?section=plugins`, then `bt goto /files` and `bt reload`: the bid package's file is not listed. Turn Bids back on and reload: it is. A direct visit or reload draws the page before the company's plugin choices apply, so checking only from the sidebar misses a stale list.
- **Phone.** At 400×800 (a Playwright page; `bt` has no window size), open a PDF in the panel and scroll it to the bottom: `Download` sits above the bottom tab bar.
- **Tag.** On `/files`, run `bt click --role checkbox --name "Choose <file>"` for two or more files. A group `Chosen files` reads `<n> files chosen`. Run `bt click --in "group:Chosen files" --role button --name Tag`, then `bt click --role menuitemcheckbox --name Permit` and `bt press --key Escape`. Each chosen row's Tags column shows `Permit`. `bt db fileTaggings` has one record per file, id `stored:<fileId>|tag:tag-permit`; `bt db fileRefs` stays empty.
- **Link.** Choose one file, `bt click --in "group:Chosen files" --role button --name Link`, `bt fill --label "Find a record to link" --value "maya"`, `bt click --role button --name "Link to Maya Harper"`. A section `People` lists the file, `On` reads `Maya Harper` and `Linked`. `bt db fileLinks` has one record, id `stored:<fileId>|people:p1`.
- **Views.** `bt click --role button --name Tags --exact`: a section named `Permit` lists the tagged files once each, then `No tags`. `bt reload`: Tags is still pressed.
- **Panel.** Open a file from its row (`--in "region:People"` when it is listed twice). Region `Tags` has `Remove tag Permit`; region `Linked to` has `Unlink Maya Harper` and a `Find a record to link` box that skips records the file is already on. `bt click --in "dialog:<file>" --role button --name History` lists `Linked <file> to Maya Harper` and `Tagged 2 files “Permit”`.
- **Settings.** `bt goto "/settings?section=files"`: a list `Tags` with the starter tags (Plans, Permit, Contract, Insurance, Photo). `New tag` opens a form `New tag` (Name, Colour, What it's for, `Add tag`); a name another tag has is refused with `There's already a tag called …`, and a name over 40 characters with `A tag's name is at most 40 characters`. `Delete <tag>` on a tag in use asks first (`bt dialog accept`) and takes it off every file.
- **New tag from the menu.** Choose files, open `Tag`, `bt click --role menuitem --name "New tag…"`. A dialog `New tag for <n> files` holds the same form; `Add tag` makes the tag and the chosen rows show it. History lists `Created tag “<name>” and tagged <n> files with it`.
- **Undo one change alone.** Tag three files `Permit`, then link the same three to a job. Open one file's panel, `History`, and Undo `Tagged 3 files “Permit”`: the dialog says `Removes 3 tags on files` (or `1 tag on a file` from a one-file History) with nothing left alone, and afterwards the files are still linked.
- **Removed attachment.** Tag a file `Photo`, then remove it from its bill. `/files` has no `Photo` group and `/settings?section=files` reads `0 files` beside Photo; the tagging stays in `bt db fileTaggings`.
- **Files on a job.** Attach `favicon.svg` to `Bill 8-1` (`bt goto /bills/bill-j8-1`, then the upload above). `bt goto "/jobs?job=j8&tab=files"`: a row `favicon.svg` whose On column links `Bill 8-1`, with no `Unlink` button. `bt goto "/jobs?job=j12&tab=files"`: the tab says files attached to this job's bills, bid packages, bids and signed proposals show here.
- **Link a file from another job.** On j12's Files tab, `bt click --role button --name "Link a file"`. A dialog `Link a file to 2243 Lincoln - Remodel` lists `Link favicon.svg`; `bt fill --in "dialog:Link a file" --label "Find a file" --value "FAV"` keeps it, `--value "nothing like this"` says `No file matches.` Clear it, then `bt click --in "dialog:Link a file" --role button --name "Link favicon.svg"`. The dialog closes; the row `favicon.svg` reads `Linked` and has `Unlink favicon.svg`. j8's tab still lists it under `Bill 8-1`. On `/files` (Linked to) it is under `Bills` and under `Jobs` (`2243 Lincoln - Remodel`). `bt db fileLinks` has one record, id `stored:<fileId>|jobs:j12`. Opening `Link a file` again says every stored file is already on 2243 Lincoln - Remodel.
- **Panel from a record.** `bt click --role button --name favicon.svg` on the tab opens the dialog `favicon.svg`; its `Linked to` lists `2243 Lincoln - Remodel`. Tag it there (`Add a tag`, `Permit`) and close: the row's Tags column shows `Permit` without a reload.
- **Unlink.** `bt click --role button --name "Unlink favicon.svg"`. j12's tab is empty again; `bt db fileLinks` is empty; `/files` lists the file only under `Bills`. History in the panel lists `Unlinked favicon.svg from 2243 Lincoln - Remodel`.
- **Person and company.** `bt goto "/people?id=p1"`: a section `Files` with count `0` and `No files`. `Link a file` → `Link favicon.svg`: `list:Files` has `favicon.svg` reading `Linked` with `Unlink favicon.svg`; the count reads `1`. `bt goto "/accounts?id=v1"` (Stoneworks Tile Co., Bill 8-1's vendor): `list:Files` has `favicon.svg` reading `Bill 8-1`, no Unlink.
- **Document.** `bt goto /bills/bill-j8-1`: the `Files` section lists `favicon.svg` reading `Attached`, no Unlink. `bt goto /bills/bill-j12-1`, `Link a file` (dialog `Link a file to Bill 12-1`) → `Link favicon.svg`: it reads `Linked` with `Unlink favicon.svg`, and j12's Files tab lists it again, its On column linking `Bill 12-1`. The same section is on `/bids/<id>`, and on `/budgets/<id>` and `/invoices/<id>` after `bt click --in "group:View" --role button --name Details`.
- **Files off.** Turn `Files on` off in `/settings?section=plugins`. `bt count --in "navigation:Job sections" --role button --name Files --exact` prints `0` on a job; on `/people?id=p1` and `/bills/bill-j8-1`, `bt count --role list --name Files --exact` prints `0`. Turn it back on: both print `1`.
- **Bills off, after a reload.** With `favicon.svg` on `Bill 8-1`, turn Bills off in `/settings?section=plugins` (Bids goes off with it), then `bt goto "/jobs?job=j8&tab=files"` and `bt reload`: the tab is empty. Turn Bills back on and reload: the row is back.
- **Phone.** At 400×800 (a Playwright page) with a file whose name is longer than the screen: the job's Files tab, a company's and a bill's Files section leave the page 400 px wide (the job's table scrolls inside its own box); in `Link a file` the long name truncates inside the dialog; the side panel's `Download` sits above the bottom tab bar; Escape closes the panel (pause a moment after Escape before checking).
- **Dropbox, browser-only.** `bt goto "/settings?section=files"`: heading `Dropbox` (level 2) above `Tags`, with `Connect Dropbox on the live app`. `bt goto "/files/connected?code=x&state=y"`: heading `Connecting Dropbox` and the same sentence, with `Back to Settings → Files`. `bt errors` reads `none` (no request to `/api/files`).
- **Proof.** Run `bt goto /files`, `bt reload`, then `bt snapshot --in main --path files/files-list.aria.txt`, `bt screenshot --path files/files-list.png` and `bt errors`.

## Gotchas

- The sample data has no files, so attach one before expecting rows; a fresh `bt start` is empty again.
- Files stay in the browser they were uploaded from in a browser-only run: the panel's preview works in the same run, never across runs.
- A file used on two records appears once per record, and the toolbar counts it once.
- Each kind draws 50 rows, then a `Show all <N>` button; count rows only after clicking it, or search.
- The Attachments file input is hidden; reach it with `--css "input[type=file]"`, not by label.
- Turning Bids or Bills off hides their files from the page; the files are kept.
- In Linked to, a file linked to a job is listed twice (under its bill and under Jobs), so its name button is ambiguous: narrow with `--in "region:Jobs"`.
- The sample data has starter tags but no tagged or linked files: there are no files to tag until one is attached.
- Tags and links are each their own record (`fileTaggings`, `fileLinks`), with ids starting `<file>|`; a file's History is every change to those. No tag or link change writes `fileRefs`, which is for Dropbox files later.
- Taggings and links of a removed attachment stay in the data (so undoing the removal brings them back) and are ignored by the page and Settings alike.
- `Unlink` shows only on the record the file is linked to. On the record that holds it the row reads `Attached` (or the holding document's name, on its job, person or company) and has no Unlink: remove it from that document's Attachments instead.
- A file held by a job's bill and also linked to the job is one row, reading `Bill …, Linked`, with Unlink (which removes only the link).
- `Link a file` lists only files not already on this page, the newest 8 until you type; a file linked to a job's bill is already on the job, so it is not offered there.
- Budget and invoice pages open on `Lines` and draw the `Files` section (like the Log) only in `Details`; the choice is remembered in this browser, so set it back to `Lines` before comparing snapshots. It is never in the Document view or print.
- Two Escapes in quick succession after closing a menu inside the side panel leave the panel open (the same on `/files`); pause between them.
- `list:Files` names the list in a person's, company's or document's section; the job tab is a table with no list. With the Link a file dialog open, `--name Files` also matches its `Files to link` list: add `--exact`.
