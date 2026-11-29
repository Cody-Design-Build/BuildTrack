# Packages

A package is one PDF put together from parts of one job: its documents, written pages, data pages and files. People make a draft with **Customize…** under a document's Download PDF, or **New package** on the Packages list, then on the package page add, remove and reorder parts, choose who it goes to, see a live preview of every part and its warnings, and download or print it. The Documents page and a job's Documents tab switch between **Documents** and **Packages**.

## Sub-features

- `package-customize` makes a draft from a document: `Customize…` in Download PDF's menu (on a phone, a row of the actions menu) opens `/packages/<id>` with the kind's first layout's parts (`Proposal + contract`: Cover letter, the proposal, Construction agreement), or the document alone for a kind with no layout.
- `package-parts` adds a part (`Add a part`: the job's documents, data pages, pages, the job's files), moves it (`Move <part> up` / `down`, or drag), removes it (`Remove <part>`), or starts over from a layout (`Start from a layout`). Moving isn't listed on the Changes page; adding and removing are.
- `package-preview` draws every part in a sealed frame titled `Part: <part>`, in the parts' order; a file part is a card ("Added when the PDF is made"); a part that can't be drawn (deleted document, feature off) is a warning card and is listed under `Warnings`.
- `package-for` chooses who it goes to (the `For` group of checkboxes; the document's party is ticked at first).
- `package-download` downloads the draft as one PDF numbered "Page N of M" in the parts' order (`bt start --pdf`); without a server `Print / PDF` prints its documents and pages in one frame.
- `package-lists` lists packages under `Packages` on `/documents` (`?view=packages`) and on a job's Documents tab (`doc-view=packages`), drafts first; `New package` asks for the job first.
- `package-delete` deletes the package with its parts (`Delete package`, confirmed).

## How to get to it (user POV)

- A document's page (a proposal, change order, invoice, bill or bid package): the menu button beside `Print / PDF` or `Download PDF` (`More ways to print` / `More ways to download or print`), then `Customize…`.
- `Documents` in the sidebar, then `Packages` in the `Show` switcher; or a job's `Documents` tab, then `Packages`. A package's name opens its page.

## Driving it with bt

Preconditions:

- Baseline run. `Proposal 2-1` (697 Ridge - Remodel, `/budgets/bud-j2`) is a Draft for Sam Ortiz; the sample data has one draft package, `Proposal 12-1 - Proposal + contract` (2243 Lincoln - Remodel).

- **Customize.** Run `bt goto /budgets/bud-j2`, `bt click --role button --name "More ways to print"` and `bt click --role menuitem --name "Customize"`, then `bt wait --text "Start from a layout"`. `bt url` is `/packages/<id>`; `bt text --role list --name Parts` lists `Cover letter`, `Proposal 2-1`, `Construction agreement`.
- **Add a data page.** Run `bt select --label "Add a part" --value "Job summary"`. It is part 4, and the preview gains `iframe "Part: Job summary"`.
- **Move it first.** Run `bt click --role button --name "Move Job summary up"` three times. `bt text --role list --name Parts` reads `1 Job summary … 2 Cover letter … 3 Proposal 2-1 … 4 Construction agreement`, and the preview shows the Job summary page at the top (`bt screenshot`).
- **Saved and survives.** Run `bt reload` and `bt wait --text "Start from a layout"`: the order is the same. `bt db packageParts --where packageId=<id> --fields part` lists `job_summary`, `cover-letter`, `this`, `construction-agreement` in that order.
- **History.** `bt goto /changes`: `Added Job summary to Proposal 2-1 - Proposal + contract` and `Created package Proposal 2-1 - Proposal + contract`, and no entry for the moves.
- **Listed.** Run `bt goto "/jobs?job=j2&tab=documents"` and `bt click --in "group:Show" --role button --name Packages`; `bt text --role table --name Packages` has `Proposal 2-1 - Proposal + contract` with 4 parts, Draft. The same under `bt goto /documents`, then `Packages`, beside the sample `Proposal 12-1 - Proposal + contract`.
- **Print, no server.** On the package page, `bt click --role button --name "Print / PDF"`, then `bt text`: after the parts' frames comes `[frame "Proposal 2-1 - Proposal + contract"]` (the one print was called on) holding `Job summary`, `Dear Sam Ortiz,`, the proposal and `Construction agreement`, in that order.
- **Download.** Needs `bt stop` then `bt start --pdf`, then the steps above with `More ways to download or print`. Run `bt download --role button --name "Download PDF" --path packages/draft-package.pdf`: it prints `saved Proposal 2-1 - Package.pdf`, and `pdftotext -f N -l N` on pages 1 to 4 reads `Job summary`, `Dear Sam Ortiz`, `Proposal` with `Total $37,622.50`, `Construction agreement`, each with `Page N of 4`.
- **On a phone.** `bt viewport --width 390 --height 800`, `bt goto /budgets/bud-j2`, `bt click --role button --name Menu`: `Customize…` is a row beside `Print / PDF`, `Proposal + contract` and `History`.
- **New package.** Under `Packages`, `bt click --role button --name "New package"`; the `New package` dialog's `Create package` is disabled until a `Job` is chosen (`bt select --in "dialog:New package" --label Job --value "697 Ridge - Remodel"`).
- **Proof.** `bt snapshot --in main --path packages/package-page.aria.txt`, `bt screenshot --path packages/package-page.png` and `bt errors`.

## Gotchas

- `bt start --pdf`'s function draws its own fresh sample data, not this browser's: the page sends the draft's parts with the request, so a draft made in the browser downloads, but an edit to a document in the browser doesn't reach the PDF.
- After a download, `bt errors` lists `request failed: …/__dev/pdf/object/sign/…`: the browser dropped the navigation because the link became a download. That line is expected.
- The preview's frames stay in the page in a fixed order and are placed by the parts' order, so `bt text` lists the `Part:` frames in that fixed order, not the package's. Read the order from `list "Parts"`, the screenshot or the printed frame.
- `Add a part` and `Start from a layout` act on choosing: there's no separate Add button. Only what the rules allow is offered: the job's own documents and files, and pages and data pages of features that are on.
- The two-browser check (two people adding parts to one draft at once) needs `npm run dev:live`; bt runs one browser on sample data.
