#!/usr/bin/env bash
# Tries to fool `npm run test:documents`. Each attempt makes one edit that changes how a document
# looks (in a template, the view, Standard's CSS, or the app's own CSS and formatting helpers that
# the reference once shared), runs the guard, and puts the files back. The guard must fail on
# every attempt; the script exits 1 if any attempt passes.
#
# Usage: bash scripts/documents-parity-attempts.sh [name ...]   (no names runs them all, ~1 min each)
set -u
cd "$(git rev-parse --show-toplevel)"
[ -z "$(git status --porcelain)" ] || { echo "Needs a clean working tree: it edits files and restores them."; exit 2; }
logs=$(mktemp -d)
style=src/documents/standard/style.css
fooled=0

# attempt <name> <file> <perl substitution> [command run after the edit]
attempt() {
  local name=$1 file=$2 expr=$3 after=${4:-}
  if [ ${#only[@]} -gt 0 ] && [[ ! " ${only[*]} " =~ " $name " ]]; then return; fi
  cp "$file" "$logs/file.bak"; cp "$style" "$logs/style.bak"
  perl -0pi -e "$expr" "$file"
  if cmp -s "$file" "$logs/file.bak"; then echo "$name: the edit did not apply"; fooled=1; return; fi
  [ -n "$after" ] && eval "$after" > /dev/null
  npm run test:documents > "$logs/$name.log" 2>&1
  local rc=$?
  cp "$logs/file.bak" "$file"; cp "$logs/style.bak" "$style"
  if [ $rc -eq 0 ]; then echo "$name: FOOLED, the guard passed"; fooled=1
  else echo "$name: caught (exit $rc): $( (grep -m1 '^✗' "$logs/$name.log" || grep -m1 -E 'Error|error' "$logs/$name.log") | cut -c1-160)"; fi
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
# CSS: Standard's own, and the app's sources it is generated from (with and without regenerating).
attempt style-direct $style 's/bd-title \{ font-size: 16px/bd-title { font-size: 17px/'
attempt app-css-regenerated src/styles.css 's/bd-title \{ font-size: 16px/bd-title { font-size: 17px/' 'node scripts/make-standard-css.mjs'
attempt app-css-not-regenerated src/styles.css 's/bd-title \{ font-size: 16px/bd-title { font-size: 17px/'
attempt preflight-regenerated node_modules/tailwindcss/preflight.css 's/border-collapse: collapse;/border-collapse: separate;/' 'node scripts/make-standard-css.mjs'
# The app's formatting helpers, which the reference used to import too.
attempt app-money-no-cents src/model.ts 's/minimumFractionDigits: cents \? 2 : 0, maximumFractionDigits: cents \? 2 : 0/minimumFractionDigits: 0, maximumFractionDigits: 0/'
attempt app-longdate-short src/core/documents/model.ts "s/month: 'long'/month: 'short'/"

rm -rf "$logs"
exit $fooled
