# BT-01: BuildTrack Commercial Ledger Core vs `cdb-operations` & `ProjectTrack`

**Status:** Accepted & Executed (2026-12-09 — Commercial Ledger + Portal Core)  
**Pre-strip snapshot:** tag `archive/pre-strip-v1.5.5` / branch `archive-pre-strip-v1.5.5` (`538ffed`)  
**Extracted standalone repo:** `Cody-Design-Build/ProjectTrack` (private)  
**Executed PRs:** #177 (Wave 1: `-42,254 LOC`), #178 (Wave 2: `-2,100 LOC`), #179 (Wave 3: `-3,248 LOC`) — **~47,602 LOC removed**

## Decided 3-Layer Boundary

1. **BuildTrack (`Cody-Design-Build/BuildTrack`) — Commercial Ledger + Client/Vendor Portal:**
   - Owns authoritative multiplayer commercial truth: Jobs, Contacts/Companies, Schedule, Procurement (Selections & Supplier Orders), Budgets/Proposals/Change Orders, Bid Packages, Vendor Bills, Progress Billing/Invoices, Job Costing, Notes, History, PDF Packages, Live Share Links (`/share/:token`), Hosted `/mcp`, and `cli/`.
   - Enforces accounting and locking invariants in server/CLI code (15 clean compile-time plugins; zero Electron desktop app, zero email/IMAP sync, zero third-party plugin sandbox, zero companion skill-sync machinery).
   - **Next focus to replace JobTread:** deepen **Job Costing** (`src/plugins/costing/`) and finish **Document Delivery & Live Share Links** ([BT-04](bt-04-documents-packets-and-live-share-links.md)).

2. **Dropbox (`cdb-dropbox-management` in `cdb-operations`) — Job Files:**
   - Dropbox owns multiplayer job file storage natively; BuildTrack retains only internal blob storage (`src/files.ts`) for signed PDFs, bill/bid attachments, backups, and company logos.

3. **`cdb-operations` & `ProjectTrack` — Proactive Ops, Signals, Estimating & Future Multiplayer PM:**
   - `cdb-operations` owns the auditable SQLite Signal Ledger (`EP-01`), Pi Proactive Runner across Gmail/Slack/Quo (`EP-02`), Dual-Lens Estimating Data Engine (`EP-03`), Estimating Skills (`EP-04`), and Obsidian Dev Board (`EP-05`).
   - `Cody-Design-Build/ProjectTrack` preserves the full pre-strip Projects/Tasks, Email Triage, and Local Companion codebase as a standalone incubator if/when multiplayer project management is built separately.

## Follow-up (deferred, non-blocking)
- Live Supabase tables `user_mail_state` and `file_connections` remain untouched and harmless (retired record collections are preserved via `RETIRED_LISTS` in `src/seed.ts`). Drop them in a dedicated additive-safe DB cleanup PR only after the stripped BuildTrack has been running cleanly in production.
