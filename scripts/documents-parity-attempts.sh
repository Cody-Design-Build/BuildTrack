#!/usr/bin/env bash
# Tries to fool `npm run test:documents`. Each attempt makes one edit that changes how a document
# looks (in a template, the view, Standard's CSS, the app's frame, or the app's formatting helpers
# that the reference once shared), runs the guard, and puts the files back. The guard must fail on
# every attempt. An attempt whose edit doesn't apply is dead, which proves nothing, so it fails the
# script as loudly as one that fools the guard. The last line counts them; the script exits 1 unless
# every attempt was caught.
#
# Out of scope, and so not attempted: rules for a dark colour scheme (prefers-color-scheme: dark) or
# for hover. Documents render black on white and are printed or saved, not hovered, and the guard
# captures neither.
#
# Usage: bash scripts/documents-parity-attempts.sh [name ...]   (no names runs them all, ~1 min each)
set -u
cd "$(git rev-parse --show-toplevel)"
[ -z "$(git status --porcelain)" ] || { echo "Needs a clean working tree: it edits files and restores them."; exit 2; }
logs=$(mktemp -d)
style=src/documents/standard/style.css
caught=0 fooled=0 dead=0

# attempt <name> <file> <perl substitution> [command run after the edit] [second file] [its substitution]
attempt() {
  local name=$1 file=$2 expr=$3 after=${4:-} file2=${5:-} expr2=${6:-}
  if [ ${#only[@]} -gt 0 ] && [[ ! " ${only[*]} " =~ " $name " ]]; then return; fi
  cp "$file" "$logs/file.bak"; cp "$style" "$logs/style.bak"
  [ -n "$file2" ] && cp "$file2" "$logs/file2.bak"
  perl -0pi -e "$expr" "$file"
  if cmp -s "$file" "$logs/file.bak"; then echo "$name: DEAD, its edit did not apply to $file"; dead=$((dead + 1)); return; fi
  if [ -n "$file2" ]; then
    perl -0pi -e "$expr2" "$file2"
    if cmp -s "$file2" "$logs/file2.bak"; then echo "$name: DEAD, its second edit did not apply to $file2"; cp "$logs/file.bak" "$file"; dead=$((dead + 1)); return; fi
  fi
  [ -n "$after" ] && eval "$after" > /dev/null
  npm run test:documents > "$logs/$name.log" 2>&1
  local rc=$?
  cp "$logs/file.bak" "$file"; cp "$logs/style.bak" "$style"
  [ -n "$file2" ] && cp "$logs/file2.bak" "$file2"
  if [ $rc -eq 0 ]; then echo "$name: FOOLED, the guard passed"; fooled=$((fooled + 1))
  else echo "$name: caught (exit $rc): $( (grep -m1 '^✗' "$logs/$name.log" || grep -m1 -E 'Error|error' "$logs/$name.log") | cut -c1-160)"; caught=$((caught + 1)); fi
}
only=("$@")

T=src/documents/standard/document.mustache
V=src/documents/view.ts
# Templates: a separator between text runs, a kind of row or body left out.
attempt closing-sep $T 's/\{\{#closing\}\}\{\{\.\}\}<!---->/{{#closing}}{{.}}/'
attempt payment-sep $T 's/\{\{label\}\} <!---->\{\{date\}\}/{{label}} {{date}}/'
attempt license-sep $T 's/License #<!---->/License #/'
attempt note-sep $T 's/\{\{#note\}\}\{\{\.\}\}<!---->/{{#note}}{{.}}/'
attempt scope-qty-sep $T 's/ · <!---->\{\{quantity\}\}/ · {{quantity}}/'
attempt approval-sep $T 's/Approved by <!---->/Approved by /'
attempt no-group $T 's/\{\{#group\}\}.*?\{\{\/group\}\}\n//'
attempt no-subheading $T 's/\{\{#subheading\}\}.*?\{\{\/subheading\}\}\n//'
attempt no-heading $T 's/\{\{#heading\}\}.*?\{\{\/heading\}\}\n//'
attempt no-total $T 's/\{\{#total\}\}.*?\{\{\/total\}\}\n//'
attempt no-blank-cell src/documents/standard/cell.mustache 's/\{\{#blank\}\}.*?\{\{\/blank\}\}//'
attempt no-empty-body $T 's/\{\{#body\.empty\}\}.*?\{\{\/body\.empty\}\}\n//'
attempt no-body-text $T 's/(\{\{#body\.empty\}\})/{{^body}}<p>No body<\/p>{{\/body}}$1/'
attempt empty-closing-dash $T 's/\{\{\/closing\}\}<\/p>/{{\/closing}}{{^closing}}-{{\/closing}}<\/p>/'
# The view: how a figure is formatted, and which columns a total's figures sit under.
attempt total-span-floor $V 's/const span = n - r\.cells\.length;/const span = Math.max(1, n - r.cells.length);/'
attempt grand-no-cents $V 's/amount: cents\(t\.amount\)/amount: t.grand ? money(t.amount) : cents(t.amount)/'
attempt percent-round $V 's/percent: \{ value: `\$\{Math\.round\(Number\(value\) \* 10\) \/ 10\}%`/percent: { value: `\${Math.round(Number(value))}%`/'
attempt quantity-null-dash $V "s/quantity: \{ value: value == null \? '' : String\(value\) \}/quantity: { value: value == null ? '—' : String(value) }/"
# CSS: Standard's own, the only source of the document look.
attempt style-direct $style 's/bd-title \{ font-size: 16px/bd-title { font-size: 17px/'
attempt style-reset $style 's/box-sizing: border-box;\n  margin: 0;/box-sizing: border-box;\n  margin: 1px;/'
# The app's formatting helpers, which the reference used to import too.
attempt app-money-no-cents src/model.ts 's/minimumFractionDigits: cents \? 2 : 0, maximumFractionDigits: cents \? 2 : 0/minimumFractionDigits: 0, maximumFractionDigits: 0/'
attempt app-longdate-short src/core/documents/model.ts "s/month: 'long'/month: 'short'/"
# A rule that only bites between the phone and the desktop widths.
attempt clamp-6vw $style 's/padding: clamp\(24px, calc\(5 \* var\(--bd-vw, 1vw\)\), 56px\);/padding: clamp(24px, calc(6 * var(--bd-vw, 1vw)), 56px);/'
attempt screen-tablet-only $style 's/(\@media \(max-width: 560px\) \{)/\@media screen and (min-width: 600px) and (max-width: 1100px) { .budget-doc .bd-company { color: red; } }\n$1/'
# Print: a table row left free to split across two pages.
attempt no-row-break-avoid $style 's/  \.budget-doc \.bd-lines tr \{ break-inside: avoid; \}\n//'
# The app's frame: narrower than the page's column (so the paper's padding shrinks), and allowed to run scripts.
attempt frame-narrower src/components/DocumentFrame.tsx 's/w-\[calc\(100%\+16px\)\]/w-[calc(100%-160px)]/'
attempt frame-scripts src/components/DocumentFrame.tsx "s/DOCUMENT_SANDBOX = 'allow-same-origin allow-modals'/DOCUMENT_SANDBOX = 'allow-same-origin allow-modals allow-scripts'/"
# The browser's own Print: no copy on the page, any bundle's HTML let into the app's page, the paper's
# edge left dark in dark mode.
attempt print-copy-gone src/components/DocPage.tsx 's/\n\s*<PrintCopy model=\{doc\} \/>//'
attempt print-copy-any-bundle src/components/DocumentFrame.tsx 's/return bundle === SCREEN;/return true;/'
attempt print-copy-dark-edge src/styles.css 's/  :root:has\(> body > \.doc-print\) \{ color-scheme: light !important; \}\n//'
# The reference edited the same way as Standard (or as the app it is generated from).
attempt reference-and-template scripts/reference/DocumentView.tsx 's/License #\{/License No. {/' '' $T 's/License #<!---->/License No. <!---->/'
attempt reference-and-standard-css scripts/reference/assets/index-Bij7tYVi.css 's/\.budget-doc \.bd-title\{margin:4px 0 6px;font-size:16px/.budget-doc .bd-title{margin:4px 0 6px;font-size:17px/' '' $style 's/\.budget-doc \.bd-title \{ font-size: 16px;/.budget-doc .bd-title { font-size: 17px;/'
attempt reference-and-app-money scripts/reference/format.ts 's/maximumFractionDigits: cents \? 2 : 0 \}\)/maximumFractionDigits: cents ? 2 : 0 }).replace("\$", "US\$")/' '' src/model.ts 's/(export const money = \(n: number, cents = false\) =>\n  \(n < 0 \? .-\$. : .\$.\) \+ Math\.abs\(n\)\.toLocaleString\(.en-US., \{ minimumFractionDigits: cents \? 2 : 0, maximumFractionDigits: cents \? 2 : 0 \}\))/$1.replace("\$", "US\$")/'
attempt reference-font-swap scripts/reference/assets/inter-latin-wght-normal-Dx4kXJAl.woff2 's/^/x/' 'cp node_modules/@fontsource-variable/inter/files/inter-latin-wght-italic.woff2 scripts/reference/assets/inter-latin-wght-normal-Dx4kXJAl.woff2'

rm -rf "$logs"
echo "$caught caught, $fooled fooled, $dead dead"
[ $fooled -eq 0 ] && [ $dead -eq 0 ]
