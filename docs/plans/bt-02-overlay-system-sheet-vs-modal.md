# BT-02: Unified Overlay System (Right-Hand Slide-Over Sheets vs Centered Modals)

**Status:** Proposed UX standard and migration plan  
**Related:** [Master Epic Index](README.md) · `src/components/Page.tsx` · `src/components/ContactSheet.tsx`

## The problem

BuildTrack currently mixes right-hand `<Sheet>` panels and centered `<Modal>` dialogs ad hoc. Creating a Contact or editing Email Rules slides in from the right, creating a Job/Project/Task slides in from the right when opened from Email (`presentation="sheet"`), and opens as a centered dialog when opened from `/jobs`, `/projects`, or `/tasks`.

Users should experience **one predictable system** where the container shape tells you immediately what kind of interaction you are in.

## The single rule: One system, two roles

BuildTrack already has one shared wrapper (`Modal` in `src/components/Page.tsx` with `presentation: 'modal' | 'sheet'`). Standardize the whole app on one rule:

| Container | Role | When to use | Why |
|---|---|---|---|
| **Right-hand slide-over (`sheet`)** | **Work-in-Context Forms & Inspectors** | Creating, editing, or inspecting domain records while looking at a list, table, job, or email. | Keeps the source context (email signature, job header, budget table) visible on the left; handles taller forms smoothly without cramped scrolling; consistent across desktop and mobile. |
| **Centered dialog (`modal`)** | **Interrupts, Launchers & Confirmations** | Short, self-contained decisions that intentionally pause the page: destructive confirmations, approvals/signing, `+ New` QuickAdd launcher, Undo, Share link copy, short 1-field prompts, and file/error pickers. | Centers attention cleanly when there is no background reference material to read while typing and the action takes 2 to 5 seconds. |

## Complete audit of current overlays in `src/`

### Already using Right-Hand Slide-Over (`Sheet`) — Keep as `sheet`
- `src/components/ContactSheet.tsx` — Add / match Contact (`Person` | `Company`)
- `src/pages/TeamMemberSheet.tsx` — Add / edit Team member
- `src/components/HistoryPanel.tsx` — Record History inspector
- `src/pages/AgentSettings.tsx` — Skill viewer / editor panel
- `src/plugins/tasks/MailDrawer.tsx` — Record Mail drawer
- `src/plugins/tasks/TriagePage.tsx` — Email Rules panel
- `src/plugins/tasks/ThreadQuickConnectBar.tsx` — Job, Project, Task creation (`presentation="sheet"`)

### Currently Centered (`Modal`) that SHOULD move to Right-Hand Slide-Over (`sheet`)
These are multi-field create/edit record forms where users frequently reference the page behind them:
- `src/components/Forms.tsx`:
  - `JobForm` (make `presentation = 'sheet'` the default everywhere)
  - `PersonForm` (editing an existing Person)
  - `AccountForm` (editing an existing Company, including compliance/payout fields)
  - `MembershipForm` / `JobLinkForm` (editing company membership or job role links)
- `src/plugins/tasks/ProjectForm.tsx` (make `presentation = 'sheet'` the default everywhere)
- `src/plugins/tasks/TaskFormCore.tsx` (make `presentation = 'sheet'` the default everywhere)
- `src/plugins/budgets/Budgets.tsx` (`New proposal` / `New change order`)
- `src/plugins/invoices/Invoices.tsx` (`New invoice`)
- `src/plugins/bills/Bills.tsx` (`New bill`)
- `src/plugins/bids/Bids.tsx` (`New bid package`) and `BidDialogs.tsx` (`Enter / Edit bid`, `Email sub`)
- `src/plugins/schedule/Schedule.tsx` (`New / Edit Schedule Entry`)
- `src/plugins/documents/PackageList.tsx` (`New packet`) and `PackagePage.tsx` (`Add / Edit written page`)
- `src/plugins/procurement/ProcurementModals.tsx` (`Selection Details`, `Order Details`)

### Currently Centered (`Modal`) that SHOULD STAY Centered (`modal`)
These are genuine interrupts, pickers, launchers, or short confirmations:
- `src/components/QuickAdd.tsx` (`Add new` launcher grid)
- `src/components/UndoDialog.tsx` (Undo confirmation)
- `src/components/ShareLinkDialog.tsx` (Create/copy/revoke live share link)
- `src/components/Payments.tsx` (Record payment / Pay bill confirmation)
- `src/plugins/budgets/BudgetSigning.tsx` (`Approve Proposal / Change Order`)
- `src/plugins/budgets/BudgetDetail.tsx` (`New Group` — 1-field prompt)
- `src/plugins/bids/BidDialogs.tsx` (`Award to sub` confirmation, `Add subcontractors` picker) and `ImportDialog.tsx` (Import lines picker)
- `src/components/LocalFilePickerModal.tsx` / `src/pages/local-files/UploadLocalFileDialog.tsx` / `src/plugins/tasks/AttachMailFileDialog.tsx` (File pickers; retired `src/plugins/files/FilePanel.tsx`, `RecordFiles.tsx`, and `Tagging.tsx` are unreferenced dead code tracked for deletion in `BT-04-T2`)
- `src/pages/PluginSettings.tsx` (`Install / Update / Remove plugin` security confirmation)
- `src/plugins/documents/DownloadPdf.tsx` / `PackagePage.tsx` (PDF error/notes alerts)
- `src/plugins/procurement/PrintSheetDialog.tsx` (Print dialog)
- `src/plugins/tasks/Tasks.tsx` (`Task Types` quick list)

## Implementation polish needed for one cohesive system

1. **Consistent sticky footer for `sheet` mode in `Modal` (`src/components/Page.tsx`).** Ensure long slide-over forms keep their header pinned at the top, scroll smoothly in the middle, and show Cancel/Save cleanly without jumping.
2. **Lighter backdrop scrim option for work-in-context sheets.** When creating a record from Email or a Job table, a subtle scrim (`bg-black/20` instead of heavy `bg-black/50`) lets you actually read text on the left side of the screen!
3. **Explicit prop discipline.** Rename or document `presentation: 'sheet' | 'modal'` on `Modal` in `src/components/Page.tsx` (and optionally export thin aliases `FormSheet` and `ConfirmDialog`) so future contributors never have to guess which one to pick.

## Spawnable Tasks

- [ ] **BT-02-T1: Standardize `Modal` `sheet` chrome & subtle scrim in `src/components/Page.tsx`**
  - Verify with `bt.mjs` on `/contacts`, `/jobs`, and `/projects` in both light and dark themes.
- [ ] **BT-02-T2: Switch core record forms (`JobForm`, `PersonForm`, `AccountForm`, `ProjectForm`, `TaskFormCore`, `Schedule`) to `sheet` by default**
  - Verify all create/edit flows and persistence in headless Chromium (`bt.mjs`).
- [ ] **BT-02-T3: Switch money & document record forms (`Budgets`, `Invoices`, `Bills`, `Bids`, `Packages`, `Procurement`) to `sheet` while keeping confirmations/pickers centered**
  - Verify with `npm run check`, `npm run test:agent`, and `bt.mjs`.
