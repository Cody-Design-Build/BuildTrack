# BT-01: Thinning BuildTrack vs Merging with `cdb-operations`

**Status:** Proposed architecture assessment and decision gate (no code removed or moved until approved)  
**Related:** [Master Epic Index](README.md) · [BT-03 Hosted `/mcp` Contract](bt-03-hosted-mcp-and-proactive-ops-integration.md) · `cdb-operations/docs/plans/pi-proactive-runner.md` · `cdb-operations/docs/plans/repo-rework-icm-assessment.md`

## Why this decision matters now

Two repos are evolving side by side:
1. **BuildTrack** (`src/`, `api/`, `desktop/`, `supabase/`): A multi-company, self-hostable contractor job-management web app (Jobs, Contacts, Projects, Tasks, Schedule, Proposals/Change Orders, Invoices, Bills, Bids, Job Costing, PDF Packages, Live Share Links, Hosted `/mcp`, plus the Electron Local Companion for private email triage and local files).
2. **`cdb-operations`**: A private CDB-specific operating system holding CDB estimating rate tables, Bay Area trade rulebooks, company memory, and upcoming proactive automation (`EP-01` Auditable Signal Ledger, `EP-02` Pi Proactive Runner across Gmail, Slack, Quo SMS/voicemails, Calendar, and DB deltas, `EP-03` Dual-Lens Estimating Data Engine, and `EP-05` Obsidian Dev Board).

Right now, **email triage and operations radar overlap across both repos**. Continuing to build parallel automation in both places will create duplicate rules (`mail_rules` vs `tripwires.json`), duplicate triage loops (Local Companion `/triage` vs `pi-proactive-runner`), and unnecessary maintenance burden.

## Three options evaluated

| Option | Summary | Pros | Cons | Verdict |
|---|---|---|---|---|
| **A. Thin BuildTrack + Specialized `cdb-operations`** | BuildTrack is the clean **System of Record + Web UI + Hosted `/mcp` + PDF Engine**. `cdb-operations` owns CDB-specific estimating data, company SOPs, multi-source collectors (Gmail/Slack/Quo/Calendar), and scheduled proactive automation talking to BuildTrack via `/mcp`. | Preserves BuildTrack's clean multi-company / self-host boundary (`AGENTS.md`). Zero private CDB rates or secrets in BuildTrack. One proactive runner (`cdb-operations`) covers all channels, not just email. | Requires one crisp decision on where the human email inbox UI lives (Path 1 vs Path 2 below). | **Recommended** |
| **B. Merge `cdb-operations` into BuildTrack** | Fold CDB estimating rate tables, Slack/Quo collectors, systemd timers, and CDB-only skills into BuildTrack. | Single git repository. | Breaks BuildTrack's core rule ("nothing company-specific in code or migrations"). Mixes a web app (TypeScript/React/Supabase/Vercel) with Linux host daemons (Python/SQLite/systemd/pi). Bloats builds and CI. | **Not recommended** |
| **C. Keep building automation in both repos** | Maintain BuildTrack Local Companion triage + radar skills AND `cdb-operations` Signal Ledger + Pi Runner independently. | No immediate decision needed. | Guaranteed split-brain rules, double maintenance, two places to audit missed emails. | **Reject** |

## The single key decision inside Option A: Email & Local Companion

Under **Option A (Thin BuildTrack)**, everything in BuildTrack's core web app (Jobs, Contacts, Projects, Tasks, Money, Costing, PDFs, Share Links, Hosted `/mcp`) stays cleanly in BuildTrack. The real thinning question is **`desktop/` (Local Companion) and `/email` (`/triage`)**.

### Path 1: Keep Local Companion as a thin human inbox UI (moderate thinning)
- **BuildTrack owns:** The web app, hosted `/mcp`, and the human-facing `/email` view + Local Companion for reading/replying to emails linked to jobs/contacts on desktop.
- **`cdb-operations` owns:** All scheduled/proactive automation (`pi` runner, Signal Ledger, Slack, Quo, Calendar, estimating engine). It reads BuildTrack via `/mcp` (`operations_pulse`, `list_records`) and pushes structured notes/tasks into BuildTrack.
- **What we stop building in BuildTrack:** No cron/scheduled radar runner in BuildTrack, no Slack/Quo connectors in BuildTrack, no estimating rate engine in BuildTrack.
- **What hosted `mail_rule_*` MCP tools mean here:** Only build them if `cdb-operations` needs to read or write your BuildTrack `user_mail_state` mute/auto-link rules directly. Until `cdb-operations` EP-02 actually consumes them, do **not** build them (Ponytail rule: don't build speculative bridge code).

### Path 2: Thin BuildTrack aggressively (retire Local Companion mail sync once `cdb-operations` EP-01/EP-02 is live)
- **BuildTrack owns:** Pure web app + Supabase + Hosted `/mcp` + PDF engine (zero Electron packaging, zero macOS/Linux/Windows installer releases, zero IMAP/Gmail OAuth client maintenance, zero local SQLite mirror).
- **`cdb-operations` owns:** All Gmail, Slack, Quo, and Calendar ingestion via `baseline_ledger.py` + `pi` runner, surfacing actionable summaries into BuildTrack as Notes, Tasks, and Project updates via `/mcp`, while you read/reply to raw email in Gmail/Superhuman/Fastmail directly.
- **What we subtract from BuildTrack (~8,000 to 12,000 lines):** `desktop/`, `src/plugins/tasks/Triage*.tsx`, `src/plugins/tasks/MailDrawer.tsx`, `src/mail-state-cloud.ts`, `src/core/mail-state-sync.ts`, and local-file/skills-sync companion bridges (all safely archivable on a git tag like `archive/dropbox-sync-v1`).
- **What hosted `mail_rule_*` MCP tools mean here:** Completely unnecessary. `tripwires.json` and `baseline_ledger.py` in `cdb-operations` become the single source of truth for mail filtering and coverage proofs.

## Recommended sequence (reversible, zero premature deletion)

1. **Freeze new automation inside BuildTrack immediately.** Do not build hosted `mail_rule_*` MCP tools or a BuildTrack cron runner right now.
2. **Use BuildTrack Local Companion (`v1.5.5`) as-is while building `cdb-operations` EP-01 and EP-02.** Let real daily use tell you whether you still want an in-app `/email` tab once `cdb-operations`'s Signal Ledger + Gmail/Slack/Quo briefs are running.
3. **At the end of `cdb-operations` EP-02 Phase 1, run a 10-minute keep-or-retire gate on `desktop/`.**
   - If you love reading/linking emails inside BuildTrack -> lock **Path 1** and optionally expose read-only `user_mail_state` over `/mcp`.
   - If you prefer Gmail + `cdb-operations` briefs -> lock **Path 2**, tag `archive/local-companion-v1`, and strip `desktop/` cleanly in one PR (just like Dropbox removal in PR #157).

## Spawnable Tasks

- [ ] **BT-01-T1: Decide Path 1 vs Path 2 after `cdb-operations` EP-02 Phase 1**
  - Deliverable: Update this doc's Status to `Accepted (Path 1)` or `Accepted (Path 2)`.
- [ ] **BT-01-T2: Audit BuildTrack `src/skills.ts` vs `cdb-operations/skills/` for overlapping skills**
  - Goal: Ensure generic BuildTrack tool-usage skills stay in BuildTrack (`src/skills.ts`) and CDB-specific SOPs, pricing, and multi-channel triage live exclusively in `cdb-operations`.
- [ ] **BT-01-T3 (Conditional on Path 2): Tag `archive/local-companion-v1` and remove `desktop/` + `/triage` cleanly**
  - Goal: Subtract Electron companion and mail triage UI while keeping core Jobs, Projects, Tasks, Contacts, Notes, Money, PDFs, Share Links, and Hosted `/mcp` intact and passing `npm run check`, `npm run test:agent`, and `npm run test:db`.
