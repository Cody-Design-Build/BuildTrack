# Customer documents

A document's page (a proposal, change order, invoice, bill or bid package) shows the customer document in its Document view, as the customer gets it: drawn with the company's active document templates (Standard, black on white, unless one is activated in [Settings → Document templates](./document-templates.md); if the active one can't be drawn, a banner above the document says why and it is Standard), on its own paper whatever the app's theme, following edits as they are made, printed with Print / PDF, and on the live app downloaded as a PDF the server makes.

## Sub-features

- `document-view` shows the document, sealed in a frame titled after the document (`Invoice 12-1 - Deposit`), black on white in light and dark themes.
- `document-live` shows an edit (a line's quantity, `Show quantities`, `Customer sees`) without a reload.
- `document-download` downloads the document as a PDF named after it (`Invoice 12-1.pdf`) with `Download PDF`, the file the server makes; its menu offers `<Kind> only` and `Print`. Only where there is a server: here, `bt start --pdf`.
- `document-package` downloads a package from a layout of the document's kind: `Proposal + contract` on a proposal (the cover letter, the proposal and the construction agreement, numbered "Page N of M" through), `Change order + agreement` on a change order, listed under `<Kind> only`. Without a server it prints the package's documents and pages in one frame, without job files or page numbers, and the menu says so.
- `document-print` prints the document alone, from any view, with `Print / PDF` or Ctrl+P, and with the browser's own Print (its menu, the share sheet), which prints a copy kept on the page.

## How to get to it (user POV)

- Open a proposal or change order (`Budgets`), an invoice (`Invoices`), a bill (`Bills`) or a bid package (`Bids`), then `Document` in the `View` switcher.
- `Print / PDF` at the top of any document's page, in any view. On the live app (and under `bt start --pdf`) the button is `Download PDF`, with a menu button beside it, `More ways to download or print`.

## Driving it with bt

Preconditions:

- Baseline run. `Invoice 12-1` (2243 Lincoln - Remodel) is `Paid`; `Proposal 2-1` (697 Ridge - Remodel) is a `Draft` whose `Selective demolition` line is 40 hr at $85 with 25% markup, so its `Demolition subtotal` is `$4,250.00`.

- **Open a document.** Run `bt goto /invoices/inv-j12-1` and `bt click --in "group:View" --role button --name Document --exact`. `bt snapshot --in main` shows `iframe "Invoice 12-1 - Deposit":` with the document's tree under it, and `bt text --role row --name Demolition` prints `Demolition	$8,015.25	$0.00	10%	$801.52`.
- **The paper alone.** Run `bt screenshot --frame "Invoice 12-1 - Deposit" --path documents/invoice-12-1-frame.png`. The image is the paper and its shadow, nothing of the app.
- **Dark theme.** Run `bt goto "/settings?section=appearance"`, `bt click --role button --name Dark --exact`, then open the invoice's Document view again. The paper is still white with black text and the page around it dark, with no white box around the paper.
- **Edit a line.** Run `bt goto /budgets/bud-j2`, `bt click --in "group:View" --role button --name Lines --exact`, `bt fill --in "row:Selective demolition" --label Quantity --value 50` and `bt press --key Tab`.
- **See it on the document.** Run `bt click --in "group:View" --role button --name Document --exact` and `bt text --role row --name "Demolition subtotal"`. It prints `Demolition subtotal	$5,312.50`.
- **Follow an option live.** Run `bt click --label "Show quantities"` and `bt text --role row --name "Selective demolition"`. The quantity `50 hr` is gone from the row, without a reload (`bt url` is unchanged).
- **Saved.** Run `bt db budgetLines --where "name=Selective demolition" --fields budgetId,quantity`: the `bud-j2` line has `quantity` 50.
- **Narrow window.** Run `bt viewport --width 800`, open the Document view again and `bt screenshot --full --path documents/proposal-800.png`; `bt viewport --width 1440` to go back.
- **Download a PDF.** Needs `bt stop` then `bt start --pdf`: `/api/pdf` is then the real function on a fake database holding fresh sample data (`scripts/dev-pdf.ts`), so it draws the baseline documents, not this browser's edits. Run `bt goto /invoices/inv-j12-1` and `bt download --role button --name "Download PDF" --exact --path documents/invoice-12-1.pdf`. It prints `saved Invoice 12-1.pdf`, and `pdftotext` on the file finds `12-1`.
- **The menu.** Run `bt click --role button --name "More ways to download or print"`; `bt snapshot --in menu` lists `Invoice only`, `Customize…` (see [packages.md](./packages.md)) and `Print`. `bt download --role menuitem --name "Invoice only" --path documents/invoice-only.pdf` saves the same bytes (`sha256sum`).
- **A package, printed.** Under plain `bt start`: `bt goto /budgets/bud-j2`, `bt click --role button --name "More ways to print"`; `bt snapshot --in menu` lists `Proposal only`, `Proposal + contract`, `Customize…` and the line `Printed here, a package leaves out job files and page numbers…`. `bt click --role menuitem --name "Proposal + contract"`, then `bt text`: after the page's text comes `[frame "Proposal 2-1 - Proposal + contract"]` (the frame print was called on, off screen) holding `Dear Sam Ortiz,`, then the proposal, then `Construction agreement`, in that order.
- **A package, downloaded.** Under `bt start --pdf`: `bt goto /budgets/bud-j6`, `bt click --role button --name "More ways to download or print"`, `bt download --role menuitem --name "Proposal + contract" --path documents/proposal-6-1-contract.pdf`. It prints `saved Proposal 6-1 - Proposal + contract.pdf`; `pdftotext -layout` on it reads `The contract price is $85,520.00` (the proposal's `Total`, `$85,520.00`) and its last page `Page 5 of 5`. Anything left out of a package (a data page with nothing to show) is listed in a dialog named `<file name>: notes` after the download.
- **A failure.** Run `curl -X POST -d '{"fail":"The browser that draws PDFs did not start."}' <the run's address>/__dev/pdf`, then `bt click --role button --name "Download PDF" --exact`. `bt text --role dialog` shows `The PDF couldn't be made`, that sentence, and `Print instead`.
- **On a phone.** Run `bt viewport --width 390 --height 800` and `bt click --role button --name Menu`: the list has `Download PDF`, `Print`, `Customize…` and `History` as rows (on a proposal, `Proposal + contract` too), and each works from there.
- **Proof.** Run `bt snapshot --in main --path documents/live.aria.txt`, `bt screenshot --path documents/live.png` and `bt errors`.

## Gotchas

- After a download, `bt errors` lists `request failed: …/__dev/pdf/object/sign/…`: the browser dropped the navigation because the link became a download. That line is expected; anything else is not.
- Without `--pdf` (and on previews and the demo) there is no server, so the button is `Print / PDF` and no `Download PDF` exists.
- The document's rows and cells are inside the frame: `bt text`, `count`, `click` and `snapshot` find them there, but `--in "<role>:<name>"` only narrows within one frame or the page, not across them.
- Print / PDF opens the browser's print dialog on a frame of its own, off screen; headless runs show no dialog. Prove printing by comparing PDFs, not with bt. The browser's own Print prints the app's page, where a copy of the document (`body > .doc-print`, in a shadow root, hidden on screen) is all that shows in print: `page.pdf()` of the page itself is that print.
- The frame is drawn the moment the Document view opens: its fonts are the app's own files, already loaded, so `bt snapshot` straight after the click shows the document's tree. A print that can't load the font doesn't print; the page says why in an `alert` above the view (`bt text --role alert`).
- The sample agreement's contract price is the job's approved contract (`contract_summary`), so on a draft proposal it reads `$0.00` and "Nothing is approved on this job yet". Check the price against an approved proposal (`Proposal 6-1`, whose job has no change orders).
- `bt snapshot` without `--in` fails on a document's page (`locator('body') resolved to 2 elements`: the hidden print copy has a `<body>` of its own); use `--in main` or `--in menu`.
- `Customer sees` and `Show quantities` are disabled on sent, approved and paid documents; use a draft (`Proposal 2-1`).
