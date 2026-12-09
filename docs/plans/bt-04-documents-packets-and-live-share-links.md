# BT-04: Documents, Packets & Live Share Links Follow-Ups

**Status:** Active (Core v1 shipped in PRs #167, #169, #170, #172; follow-ups tracked below)  
**Related:** [Master Epic Index](README.md) · [BT-01 Repo Boundary](bt-01-buildtrack-vs-cdb-operations-boundary.md) · [BT-02 Overlay System](bt-02-overlay-system-sheet-vs-modal.md) · [Superseded Dropbox Plan](files-managed.md)

## What already shipped on `main`

The core post-Dropbox redesign of Files, Documents, Packets, and Live Share Links is live in production:

| PR | Commit | Delivered |
|---|---|---|
| **#167** | `a9a4eb1` | Decoupled `/local-files` into kernel (`src/pages/local-files/`), retired the cluttered `Files` sidebar/job/record chrome with a permanent `/files -> /documents?view=attached` redirect, shipped the top-level `Documents` hub (`/documents`: `All` + `By job`, `Packets`, read-only `Signed & Attached`) and `Job -> Documents`, upgraded `PackagePage` with direct PDF/image uploads, `LocalFilePickerModal`, inline written pages (`updateTextPart`), optional `signedCopy` on Sent packets, and optional `receipt` on Payments. |
| **#169** | `59b72b9` | Added Companion `fetchMailAttachmentBytes` (confined IMAP cache + Gmail API + 25 MB cap), real `create_bill` and `attach_file` execution in `/email` triage, checkable attachment pills on proposals, and one-click `Attach...` modal on email message attachments. |
| **#170** | `b19021d` | Added `supabase/migrations/20261207180000_share_links.sql` (`public.share_links` with SHA-256 `token_hash`, company-member RLS, zero `anon` table access, `read_share_link` live payment projection, `sign_share_link` single-sign + budget auto-approval), `/api/share` (`api/_share.mjs`, zero secret key), standalone public `/share/:token` page, and `Share link` dialogs on Sent Packets, Invoices, and Proposals/Change Orders. Applied to live Supabase. |
| **#172** | `b0f2b22` | Automated Companion GitHub Releases on `main` merges touching Companion paths (`desktop-v1.5.4` and `desktop-v1.5.5` published) and fixed `npm run db:push` for Supabase CLI 3.4+ via `scripts/db-push.mjs` (reads `.env.live.local` from `cwd` or main git checkout). |

## Remaining gaps and planned follow-ups

1. **Live production smoke test of `/share/:token` and Companion `v1.5.5`.**
   - `/api/share` returned verified live HTTP 400 (missing token) and HTTP 404 (unknown hash against live `read_share_link`), and `/share/:token` returned HTTP 200, but nobody has run a full create -> view -> record payment -> sign -> revoke walkthrough on a real test job in production yet.
   - Desktop machines still running `1.5.1` need to update to `1.5.5` and verify email attachment pull, rule sync, and auto-link end to end.
2. **Dead retired UI files still in `src/plugins/files/`.**
   - PR #167 removed `FilesPage`, `FilePanel`, `FileSettings`, `RecordFiles`, and `Tagging` from `src/plugins/files/index.tsx`, leaving six unreferenced `.tsx`/`.ts` files on disk (`FilesPage.tsx`, `FilePanel.tsx`, `FileSettings.tsx`, `RecordFiles.tsx`, `Tagging.tsx`, `useFileEntries.ts`). Removing them cuts dead code while keeping `buildtrack.files` collections (`fileTags`, `fileTaggings`, `fileLinks`, `fileRefs`, legacy folder lists), `filesInUse`, and MCP tools (`scripts/agent.test.ts`) intact.
3. **Immutable executed PDF on in-browser signing.**
   - `sign_share_link` records `signed_at`, `signed_by`, and `signature_data` on `share_links`, transitions the linked Proposal/CO to `Approved` in `public.records`, and shows a printable Signed & Approved certificate on `/share/:token`.
   - It does not yet render and store a frozen executed PDF (`signedCopy`) in the company's Supabase `files` bucket so the executed PDF automatically appears inside `Documents -> Signed & Attached` and on the Budget/Packet.
4. **Optional 6-digit Resend email OTP gate (`require_otp`) on Share Links.**
   - Deferred from PR #170 to ship capability links first. Adding an optional `require_otp` toggle (backed by a locked `share_link_otps` table + Resend 6-digit code) lets sensitive contracts require email verification without creating customer accounts. Requires a Supabase migration and David's review before merging.
5. **One-link Job Summary Portal (`/share/<job-token>`).**
   - A single bookmarkable link per job listing all shared Packets (Needs Signature / Signed) and live Invoices (Open / Paid) with zero customer passwords or Dropbox file sync. Builds directly on `public.share_links` by extending `target_kind` to include `'job'`. Requires a Supabase migration and David's review before merging.

## Spawnable Tasks

- [ ] **BT-04-T1: Run live production smoke test of `/share/:token` and Companion `v1.5.5`**
  - Verify creating a Share Link on a test Invoice and Proposal in `https://app.buildtrack.run`, confirming live payment updates, in-browser signing -> `Approved` status reflection, and link revocation. Verify Companion `v1.5.5` email attachment pull and rule sync on Mac and Linux.
- [ ] **BT-04-T2: Delete unreferenced retired `Files` UI files in `src/plugins/files/`**
  - Delete `FilesPage.tsx`, `FilePanel.tsx`, `FileSettings.tsx`, `RecordFiles.tsx`, `Tagging.tsx`, and `useFileEntries.ts` while preserving `base.ts`, `files.ts`, `sample.ts`, `tools.ts`, `types.ts`, and `index.tsx`. Verify with `node scripts/boundaries.test.mjs`, `npm run check`, and `npm run test:agent` (zero DB migration).
- [ ] **BT-04-T3: Freeze an executed PDF (`signedCopy`) into Supabase `files` on in-browser sign**
  - On `POST /api/share` sign completion (or server-side PDF stamp via `/api/pdf`), render the signed document with its signature certificate page, store the PDF in Supabase `files`, and attach it as `signedCopy` on the Budget and Sent Packet. Verify with `npm run test:db`, `npm run check`, and `npm run test:agent`.
- [ ] **BT-04-T4: Add optional 6-digit email OTP gate (`require_otp`) to Share Links**
  - Add migration for `require_otp` + locked `share_link_otps` table + `SECURITY DEFINER` verify/issue RPCs with PGlite RLS tests (`npm run test:db`). Do not enable auto-merge (requires `npm run db:push -- --yes`).
- [ ] **BT-04-T5: Add one-link Job Summary Portal (`/share/<job-token>`)**
  - Extend `share_links.target_kind` to include `'job'` and render all shared Packets and live Invoices for that job on one read-only summary page with links into each item. Do not enable auto-merge (requires `npm run db:push -- --yes`).
