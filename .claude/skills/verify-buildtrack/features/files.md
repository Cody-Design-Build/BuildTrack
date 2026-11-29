# Files

Files lets a person see every file BuildTrack stores (bill attachments, bid package files, bid quotes and signed copies of proposals and change orders) in one place, each under the record it belongs to, search them, and open one in a side panel to preview it, see where it is used and download it. Files take the company's tags and links to any job, person, company or document; Settings → Files keeps the list of tags.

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

## How to get to it (user POV)

- Choose `Files` in the sidebar, under Records.
- Go to `/files`.
- A file attached on a bill's, bid package's or bid's page, or a signed copy on a proposal, appears there.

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
