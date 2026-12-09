# BuildTrack — Master Epic Plan Index

This directory holds active **Epic Plans** for BuildTrack's product architecture, UI system, and integration boundaries with external automation stacks (such as `cdb-operations`).

Each Epic Plan states its current status, concrete options and tradeoffs, explicit decision gates, and a **Spawnable Tasks** section formatted so any coding agent (`pi`, Hermes, Codex, Claude Code, Antigravity) can claim, execute, verify, and ship work in isolated Git worktrees (compatible with the Kanban dev board pattern in `cdb-operations`).

## Active Epics

| Epic | Plan | Scope | Depends On | Status |
|---|---|---|---|---|
| **BT-01** | [BuildTrack Commercial Ledger Core vs `cdb-operations` & `ProjectTrack`](bt-01-buildtrack-vs-cdb-operations-boundary.md) | Decided 3-layer boundary executed in PRs #177–#179 (~47.6k LOC stripped; pre-strip snapshot at `archive/pre-strip-v1.5.5` and `Cody-Design-Build/ProjectTrack`) | — | Accepted & Executed |
| **BT-02** | [Unified Overlay System (Slide-Over Sheets vs Centered Modals)](bt-02-overlay-system-sheet-vs-modal.md) | One coherent overlay system across the entire app: clear rules for right-hand slide-over sheets vs centered modals, full inventory of existing dialogs, and phased rollout | — | Proposed |
| **BT-03** | [Hosted `/mcp` Contract for Proactive Ops & `ConstructionDataStore`](bt-03-hosted-mcp-and-proactive-ops-integration.md) | What hosted `/mcp`, `operations_pulse`, delta queries, headless auth, and mail rules mean for unattended runners (`pi` / `cdb-operations`) and JobTread-to-BuildTrack backend parity | BT-01 | Proposed |
| **BT-04** | [Documents, Packets & Live Share Links Follow-Ups](bt-04-documents-packets-and-live-share-links.md) | Live `/share/:token` smoke test, frozen signed PDF generation on in-browser sign, optional Resend OTP gate, and one-link Job Summary Portal (`BT-04-T2` completed in PR #178) | — | Active (v1 shipped) |

## Recommended Decision & Execution Order

```text
  BT-01 (Accepted & Executed in PRs #177–#179) ──► BT-03 (Hosted /mcp Contract & Delta Queries)
                                                             │
  BT-02 (Unified Overlay System: Sheet vs Modal) ────────────┴──► Incremental UI cleanup PRs
  BT-04 (Documents, Packets & Share Links Follow-Ups) ──────────► Independent incremental PRs
```

1. **BT-01 is complete.** BuildTrack is now the Commercial Ledger + Portal core; `archive/pre-strip-v1.5.5` and `Cody-Design-Build/ProjectTrack` preserve the pre-strip snapshot.
2. **Execute BT-02 independently.** Standardize BuildTrack's single overlay system (`presentation: 'sheet' | 'modal'` on `Modal` in `src/components/Page.tsx`) so work-in-context forms slide in from the right and interrupts/confirmations stay centered.
3. **Execute BT-03 next.** Add the small hosted `/mcp` primitives (`updated_since` delta queries and unattended service-token/OAuth support) that let `cdb-operations` swap its `ConstructionDataStore` adapter cleanly onto BuildTrack.
4. **Execute BT-04 + Job Costing independently.** Run the live `/share/:token` smoke test (`BT-04-T1`), tighten document delivery (`BT-04-T3..T5`), and expand `src/plugins/costing/` to complete JobTread replacement parity.
