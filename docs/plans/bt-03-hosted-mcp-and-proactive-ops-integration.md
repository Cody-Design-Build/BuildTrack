# BT-03: Hosted `/mcp` Contract for `cdb-operations` & Proactive Automation

**Status:** Proposed integration contract (depends on [BT-01](bt-01-buildtrack-vs-cdb-operations-boundary.md))  
**Related:** [Master Epic Index](README.md) · `docs/agents.md` · `src/agent/tools.ts` · `cdb-operations/docs/plans/pi-proactive-runner.md` · `cdb-operations/docs/plans/estimating-data-engine.md`

## Purpose

Define exactly what BuildTrack's hosted `/mcp` server (`https://app.buildtrack.run/mcp`) should expose so an external automation stack (`cdb-operations`'s `pi` Proactive Runner and `ConstructionDataStore` adapter) can treat BuildTrack as a clean, reliable system of record without duplicating business rules or scraping the UI.

## What BuildTrack `/mcp` ALREADY provides today

| Capability | Existing `/mcp` surface | Notes |
|---|---|---|
| Company discovery & active plugins | `company_overview` | Lists enabled plugins, record counts, jobs, and active skills |
| Cross-plugin action brief | `operations_pulse` | Respects active plugins; returns blocked/waiting projects, overdue/due-soon tasks, schedule risk, unsigned proposals, overdue invoices, draft/overdue bills, and `byJob` roll-up |
| Generic record reads & search | `list_records`, `get_record`, `search_records` | Covers every active plugin's collections |
| Domain mutations with rules | Jobs, Contacts, Projects, Tasks, Notes, Budgets, Invoices, Bills, Bids, Documents, Packages | Enforces BuildTrack's exact money, locking, and status rules plus `confirm()` gates on consequential actions |
| Company skills & write guardrails | `list_skills`, `read_skill`, `ack_skill`, `save_skill`, `SkillGate` | Live skills served over MCP (`skill://<name>/SKILL.md`), no local disk sync required |

## What hosted `/mcp`, mail rules, and agent tools mean under a thinned BuildTrack

1. **Hosted `/mcp` is the permanent spine.** Even if BuildTrack thins out its local desktop companion later (BT-01 Path 2), hosted `/mcp` becomes *more* important, not less. It is the exact typed contract that `cdb-operations/adapters/buildtrack/` plugs into to swap off JobTread.
2. **Company-wide vs personal boundaries stay sharp.**
   - **Shared company records** (`jobs`, `projects`, `tasks`, `notes`, `people`, `accounts`, `budgets`, `invoices`, `bills`, `bids`, `costCodes`, `scheduleEntries`, `skills`) belong on hosted `/mcp` and obey Supabase company RLS + admin role checks.
   - **Personal mail rules (`user_mail_state`)** are per-user privacy state, not shared company data.
     - Under **BT-01 Path 2** (retire BuildTrack mail sync once `cdb-operations` owns Gmail/Slack/Quo), hosted `mail_rule_*` MCP tools are **not needed** and should not be built.
     - Under **BT-01 Path 1** (keep BuildTrack Local Companion mail triage alongside `cdb-operations`), hosted `mail_rule_*` tools are optional and should only be added when `cdb-operations` actually wants to read/write `user_mail_state` rather than `tripwires.json`.
3. **Keep generic BuildTrack skills in BuildTrack, CDB policy in `cdb-operations`.**
   - BuildTrack ships generic software-mechanics skills (`buildtrack-basics`, `progress-billing`, `proposals-and-change-orders`, `operations-radar`).
   - `cdb-operations` owns CDB-specific estimating rates, trade rulebooks, commercial wording, and multi-channel operations triage.

## Small gaps to close on BuildTrack `/mcp` for `cdb-operations`

1. **Deterministic delta queries (`updated_since`) for `EP-01` Signal Ledger.**
   - Right now `list_records` filters by exact field equality (`where`), and `read_history` reads audit rows. Adding an optional `updatedSince` filter (or a dedicated `recent_changes_digest` / `operations_pulse` delta cursor) lets `cdb-operations` poll DB deltas cheaply every hour with 100% ID-level accounting.
2. **Unattended runner auth for `pi` / systemd timers (`EP-02`).**
   - Interactive MCP clients use Supabase OAuth (`/oauth/consent`). An unattended Linux systemd timer running `pi` needs either a renewable OAuth refresh flow handled cleanly by `buildtrack-mcp` gateway or a scoped per-user personal access token (PAT) with explicit read-only vs write scopes (requires a DB migration and David's review before merging).
3. **Admin enforcement on `save_skill` / `reset_skill` over `/mcp`.**
   - The web UI now gates company skill edits to owners/admins (`useIsAdmin()` in `src/pages/AgentSettings.tsx`). Mirror that check on the `/mcp` `save_skill` and `reset_skill` tools so non-admin user tokens cannot bypass the UI rule over MCP.
4. **Estimating import parity for `EP-03` / `EP-04`.**
   - Verify `create_budget` + bulk line-item creation/update tools support clean, idempotent pushing of structured estimates (Cost Code, Group, Description, Qty, Unit, Unit Cost, Markup/Price, Allowances) from `cdb-operations`'s `ConstructionDataStore` adapter.

## Spawnable Tasks

- [ ] **BT-03-T1: Enforce owner/admin check on `/mcp` `save_skill` and `reset_skill` tools**
  - Mirror UI admin check in `src/agent/tools.ts` with tests in `scripts/agent.test.ts` (zero DB migrations).
- [ ] **BT-03-T2: Audit `create_budget` / budget-line `/mcp` tools against `cdb-operations` `ConstructionDataStore` contract**
  - Produce a gap list and verify round-trip estimate push in `scripts/agent.test.ts`.
- [ ] **BT-03-T3: Design unattended runner auth (OAuth refresh vs scoped PAT) for `cdb-operations` EP-02**
  - Write migration + RLS security design before any code changes; confirm with David before `db:push`.
- [ ] **BT-03-T4: Add deterministic `since` delta query support for `baseline_ledger.py` DB-delta collection**
  - Verify 100% ID-level pagination with zero missed records.
