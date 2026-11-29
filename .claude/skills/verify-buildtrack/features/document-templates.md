# Settings: document templates

Settings → Document templates downloads the templates documents are drawn with as a kit: a zip with a guide, the templates, sample documents and a `preview.html` that draws every sample from disk.

## Sub-features

- `kit-download` saves `<company>-documents.zip` and says its size.
- `kit-preview` opens the unzipped `preview.html` from `file://` and shows any sample, at screen or print size, with its data.

## How to get to it (user POV)

- Choose `Settings` in the sidebar, then `Document templates` in the settings sections.
- Go to `/settings?section=document-templates`.

## Driving it with bt

Preconditions:

- Run started and healthy. `unzip` on the machine.

- **Open.** Run `bt goto /settings`, then `bt click --in "navigation:Settings sections" --role button --name "Document templates"`. The card `Standard` lists `GUIDE.md`, `theme/`, `documents/`, `samples/` and `preview.html`.
- **Download.** Run `bt download --role button --name "Download kit" --path document-templates/kit.zip`. It prints `saved acme-design-build-co-documents.zip as …`, and `bt text --role status` reads `Saved acme-design-build-co-documents.zip (… KB).`
- **Unzip.** In the evidence folder, `unzip document-templates/kit.zip -d document-templates/unzipped`. It holds one folder, `acme-design-build-co-documents/`.
- **Preview.** Run `bt goto file://<absolute path>/acme-design-build-co-documents/preview.html`, then `bt click --in "navigation:Documents" --role link --name "Invoice 12-1" --nth 0`. `bt text --css "#doc-name"` reads `Invoice 12-1`, and the drawn document reads `Invoice`: `bt text --css "#doc >> internal:control=enter-frame >> .bt-doc-col .bd-kind"`.
- **Print size and data.** `bt click --role button --name "Print size"`, then `--name Data`; take a `bt screenshot` of each.
- **Proof.** `bt screenshot --path document-templates/preview.png` and `bt errors` (reads `none`).

## Gotchas

- The document is inside a frame: `bt snapshot` and plain `bt text` don't see into it. Use the `internal:control=enter-frame` selector above, or a screenshot.
- `bt goto` with a `file://` address doesn't wait for the app's sidebar; go back to the app with `bt goto /settings`.
- **Use my folder…** opens the machine's folder picker, which a headless run can't answer. `npm run test:documents` covers it.
