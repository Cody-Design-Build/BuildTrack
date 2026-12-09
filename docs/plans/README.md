# BuildTrack — Master Epic Plan Index

This directory holds active **Epic Plans** for BuildTrack's product architecture, UI system, and integration boundaries with external automation stacks (such as `cdb-operations`).

Each Epic Plan states its current status, concrete options and tradeoffs, explicit decision gates, and a **Spawnable Tasks** section formatted so any coding agent (`pi`, Hermes, Codex, Claude Code, Antigravity) can claim, execute, verify, and ship work in isolated Git worktrees (compatible with the Kanban dev board pattern in `cdb-operations`).

## Active Epics

| Epic | Plan | Scope | Depends On | Status |
|---|---|---|---|---|
| **BT-01** | [Thinning BuildTrack vs Merging with `cdb-operations`](bt-01-buildtrack-vs-cdb-operations-boundary.md) | Architectural boundary between BuildTrack (system of record, web UI, hosted `/mcp`) and `cdb-operations` (proactive runner, multi-source collectors, estimating engine), including Local Companion and mail rules | — | Proposed |
| **BT-02** | [Unified Overlay System (Slide-Over Sheets vs Centered Modals)](bt-02-overlay-system-sheet-vs-modal.md) | One coherent overlay system across the entire app: clear rules for right-hand slide-over sheets vs centered modals, full inventory of existing dialogs, and phased rollout | — | Proposed |
| **BT-03** | [Hosted `/mcp` Contract for Proactive Ops & `ConstructionDataStore`](bt-03-hosted-mcp-and-proactive-ops-integration.md) | What hosted `/mcp`, `operations_pulse`, delta queries, headless auth, and mail rules mean for unattended runners (`pi` / `cdb-operations`) and JobTread-to-BuildTrack backend parity | BT-01 | Proposed |
| **BT-04** | [Documents, Packets & Live Share Links Follow-Ups](bt-04-documents-packets-and-live-share-links.md) | Live `/share/:token` smoke test, deleting retired `src/plugins/files/` UI dead code, frozen signed PDF generation on in-browser sign, optional Resend OTP gate, and one-link Job Summary Portal | — | Active (v1 shipped) |

## Historical Plans

| Plan | Scope | Status |
|---|---|---|
| [Managed Files & Dropbox Review](files-managed.md) | Earlier Dropbox Cloud API managed-files design (archived at tag `archive/dropbox-sync-v1`; Dropbox Cloud API sync was removed in PR #157) | Superseded |

## Recommended Decision & Execution Order

```text
  BT-01 (Repo & Mail Boundary Decision) ──► BT-03 (Hosted /mcp Contract & Delta Queries)
                                                     │
  BT-02 (Unified Overlay System: Sheet vs Modal) ────┴──► Incremental UI cleanup PRs
  BT-04 (Documents, Packets & Share Links Follow-Ups) ──► Independent incremental PRs
```

1. **Decide BT-01 first (zero code required).** Pick whether Gmail triage and Local Companion stay inside BuildTrack (Path 1) or move to `cdb-operations`'s `pi` Proactive Runner over time (Path 2). That single decision determines whether hosted `mail_rule_*` MCP tools should be built or skipped.
2. **Execute BT-02 independently.** Standardize BuildTrack's single overlay system (`presentation: 'sheet' | 'modal'` on `Modal` in `src/components/Page.tsx`) so work-in-context forms slide in from the right and interrupts/confirmations stay centered.
3. **Execute BT-03 after BT-01.** Add the small hosted `/mcp` primitives (`updated_since` delta queries and unattended service-token/OAuth support) that let `cdb-operations` swap its `ConstructionDataStore` adapter cleanly onto BuildTrack.
4. **Execute BT-04 independently.** Run the live `/share/:token` smoke test (`BT-04-T1`), remove unreferenced legacy `Files` UI files (`BT-04-T2`), and tackle frozen signed PDFs, optional OTP, and one-link Job Portal (`BT-04-T3..T5`) when ready.
