# Files

Files lets a person see every file BuildTrack stores (bill attachments, bid package files, bid quotes and signed copies of proposals and change orders) in one place, each under the record it belongs to, search them, and open one in a side panel to preview it, see where it is used and download it.

## Sub-features

- `files-empty` says where files come from when nothing is attached yet.
- `files-list` lists each file under its kind of record, with the record, its job, size and date added.
- `files-search` narrows the list by file name, record, job or party.
- `files-panel` previews a file, lists the records it is used on, and offers Download.
- `files-off` with the Files plugin off, the menu entry is gone and `/files` says the plugin is off.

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
- **Proof.** Run `bt goto /files`, `bt reload`, then `bt snapshot --in main --path files/files-list.aria.txt`, `bt screenshot --path files/files-list.png` and `bt errors`.

## Gotchas

- The sample data has no files, so attach one before expecting rows; a fresh `bt start` is empty again.
- Files stay in the browser they were uploaded from in a browser-only run: the panel's preview works in the same run, never across runs.
- A file used on two records appears once per record, and the toolbar counts it once.
- Each kind draws 50 rows, then a `Show all <N>` button; count rows only after clicking it, or search.
- The Attachments file input is hidden; reach it with `--css "input[type=file]"`, not by label.
- Turning Bids or Bills off hides their files from the page; the files are kept.
