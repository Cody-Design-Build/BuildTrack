# How surfaces, views and ICM fit together

Start with the work people share. Two people can look at the same task through different menus. A superintendent might start from a job and a project manager might start from a conversation. Both need the same assignment, deadline and completion status. Neither should have to reorganize the other person's workspace.

Use the [personal surfaces guide](surface.md) for enrollment, setup, examples and troubleshooting. This document explains the design decisions behind those controls and how to extend them.

## Folders first

BuildTrack follows Interpretable Context Methodology (ICM). Give each folder one responsibility. Keep instructions readable, scope the context to the current step, and use a small deterministic script for repeatable mechanics. Reach for shared application state when people need to coordinate on the same live facts.

| Question | Authoritative home | Example |
| --- | --- | --- |
| What procedure should Agent follow? | Versioned operations folder, separate from the app | Approved skill, template or review rule |
| How do I personally prioritize the work? | Private, portable workspace | Personal triage rules, working notes and drafts |
| What did this run produce? | Private run folder or approved document storage | Dated briefing, source evidence or draft packet |
| What does everyone need to act on together? | Authorized BuildTrack business module | Task assignment, job link or completion |
| How do I want to look at it here? | Browser-local surface or tab definition | Menu order, columns and saved filters |

Keep stable rules (Layer 3) in Markdown and configuration files such as `AGENTS.md`, `CONTEXT.md`, `_shared/`, `_config/` and `references/`. Keep per-run inputs and outputs (Layer 4) separate. Use inspectable Markdown, JSON or JSONL where practical. Never commit customer records, credentials or production output to a reusable procedure repository. These are workspace conventions. The hosted Agent loads only the operator-approved sources described in [Agent skills](agents.md#skills). A folder on a laptop is not automatically available to the host.

For example, a morning routine might use this arrangement across two separate roots.

```text
operations/
  skills/morning-review/SKILL.md
  references/priority-rules.md
private-workspace/
  morning-review/CONTEXT.md
  morning-review/output/YYYY-MM-DD/briefing.md
```

The skill describes how to prioritize. The run reads only the authorized inputs it needs. The briefing records that day's reasoning. A shared follow-up becomes a task through the normal authorized operation. A Morning Briefing view can show those tasks as they change. Opening the view never runs the procedure, creates assignments or sends the briefing.

**Fix mistakes at their source.** If every briefing ranks work incorrectly, correct the procedure or its tests. If the due date is wrong, correct the task. If the right tasks appear in an inconvenient order, change the view. If a hidden task leaks into counts, fix the reader and add a visibility regression test. A filter is never an access control.

## The left rail sets the working mode

The top-left switcher selects a surface. Its layout determines the meaning of the left rail and which activity occupies the center. Keep two layouts until a real workflow needs a different interaction model.

| Layout | Left rail | Main work | Right side |
| --- | --- | --- | --- |
| Application-first | Ordered destinations | Selected page or native screen | Agent working alongside the page |
| Conversation-first | Shared set of the member's sessions | Selected conversation | Tabs initialized from the surface's pages |

BuildTrack and Base use application-first navigation where available. Agent uses conversation-first navigation. Personal surfaces reuse either layout. A new surface changes navigation and presentation. It keeps the member, company, module access and Pi sessions intact. Two conversation surfaces can show different tabs for the same conversation. Resetting tabs to defaults reapplies the saved page order. Switching layouts does not create a new agent identity.

Keep commands next to the object they affect. A view header edits just that view while preserving its page ID and sibling pages. The switcher manages the whole surface, including its layout, version history, startup preference and position among personal surfaces. Duplicating a surface starts a new history. The default and ordering belong to the local library, outside the copied definition. See [editing and management](surface.md#edit-a-view-or-manage-a-surface).

## Compose from small parts

- A **surface** has a name, a layout and an ordered sequence of pages. The switcher entry identifies the saved surface. Old definitions without a layout use application-first navigation.
- A **page** has a stable ID and a title. Keep its ID when renaming or reordering so links survive. A page selects one presentation — a built-in destination, a filtered list, a composition or dashboard blocks.
- A **view** describes what to show. A temporary Agent tab and a saved page can use the same definition and renderer. Adding a tab to a surface copies its definition. Later edits are independent.
- A **composition** starts blank or lays out up to eight rows with one to three widgets per row. Mix plain text with counts, lists, tables or grouped bars over Jobs, Tasks or Contacts. Simple list views also support Procurement. Built-in screens retain their own editors.
- A **record** belongs to its module. A view stores instructions for reading records and resolves the results for the current viewer. It does not own a second copy of the data.

A job selection narrows all widgets through job IDs and direct contact links. A contact linked in several roles counts once. Due windows and “My tasks” apply to tasks. Shared and widget searches both have to match. Sort and group choices belong to individual lists and tables. Relative dates and the current member are resolved when reading the view. See the [working definition and filter rules](surface.md#compose-a-view).

## One definition, two places to work

A temporary tab belongs to a session. A saved page belongs to a surface. Placement determines navigation, how revisions are kept and where the chat appears. A shared renderer interprets the same composition in either place. Promoting a tab copies its current definition. Replacing a tab never edits a published surface.

The [company skill](agents.md#design-surfaces-and-views) owns the interview and revision process. The browser owns validation, previews and approval. [View capabilities](../src/viewCatalog.ts) describe eligible screens and projected data fields, direct relationships, filters and supported operations. Agent can request this metadata with `read_current_page` and `{"design":true}` without fetching page rows. A registered screen can be a destination without becoming a record source. Capabilities are hints for the current turn. Module checks, company permissions and the destination itself still enforce access.

Keep reusable design guidance in the reviewed skill. Save personal drafts and undo history in browser storage. Change code when a new renderer, reader or permission boundary is needed. No arbitrary SQL, JavaScript or generated application code runs from a definition.

## From a conversation to a workspace

1. Describe the goal. Give any names, layout and page order you already know. For a temporary result, request a tab instead. The switcher's **Create with Agent** action prepares an editable message.
2. Agent calls `sidebar_create` directly without reading the library. It supplies a complete definition or a [Project Manager preset](../src/projectManagerSurface.ts) and name. The browser expands the preset locally. Both paths produce the same kind of review. The browser validates the structure and renders a review. Definitions are data. They cannot install scripts, invent SQL, register new tools or expand permissions.
3. Inspect the page names and preview each page. **Request changes** returns feedback without writing. **Decline** discards the proposal. **Save only** keeps the current screen. **Approve and open** saves and navigates to the first available destination. The preview selection does not reorder the menu. Finish unsaved work before navigating.
4. For creation, the browser claims the pending review for the signed-in member before writing. A second browser cannot claim the same action. The browser reads back the saved definition, waits for the active layout when opening, and returns the ID, revision and separate save and navigation results through the original action. If the receipt is lost the result is uncertain. Check the switcher before trying again. No model round trip is needed to verify the save.
5. For revisions, Agent requests the current definition and revision with one-time review. Preserve unrelated pages. Stale proposals must be refreshed. The browser keeps up to ten versions per surface. Approval alone does not establish that storage succeeded. Verify the resulting ID and revision before reporting a save.
6. Read-only mode prevents writes. Automatic mode still requires review for sidebar actions. A layout approval never authorizes a business operation. Use the same module permissions, validation, confirmation and history paths for changes from a native editor or Agent.

## Publication authority

A shared surface is a reviewed snapshot. The switcher combines private and published definitions for navigation only. Agent proposals address private IDs and revisions. A page-specific proposal must preserve the target ID and cannot replace siblings. A person explicitly publishes or replaces a whole surface through the management dialog. Built-in routes remain maintained in source.

Only the shared definition, revision, editor grants and pending requests need multiplayer coordination. The database checks membership, enrollment, role and revision on writes. Official publications require owner or admin authority. Team creators can delegate editing while retaining control of access. Publishing never delegates record permissions. See [view ownership](surface.md#who-can-change-a-view) for the workflow.

## Persistence and limits

Personal surfaces are a private preview. The browser scopes the library by company and member. Tab customization is local to the workspace and session. Turning off personal sidebars hides saved definitions and blocks their routes. Clearing site data can erase them. They do not automatically follow you to another device or publish to teammates. For a reusable design, keep a sanitized copy of the JSON from **Advanced definition** in a private folder and review any account-specific IDs before reuse. Treat titles, search terms and free text as potentially sensitive.

Browser storage is a convenience for the interface. Keep durable personal procedures and working files in the portable workspace. Do not embed private triage notes or customer evidence in a layout. Sharing a definition with Agent may reveal its text and filters. The sidebar review excludes live result rows. Other authorized page tools have their own context and review rules.

## Extending the design

Start with a native screen for a specialized workflow. Promote a repeated display pattern into a widget only when it has a clear data owner, viewer-aware reader and bounded definition. Prefer a new composition over a new module for a different arrangement of existing records. Preserve older definitions and explain unavailable modules. Do not silently substitute a broader query.

| Concern | Implementation |
| --- | --- |
| Page contracts, version history and browser scope | [Surface schema](../src/surface.ts), [storage](../src/useSurfaces.ts) |
| Allowed widgets and record selection | [Composition schema](../src/composition.ts), [data reader](../src/composition-data.ts) |
| Shared rendering and editing | [View](../src/components/CompositionView.tsx), [editor](../src/components/CompositionEditor.tsx) |
| Agent proposals and approvals | [Proposal validation](../src/sidebarProposal.ts), [review](../src/components/SidebarReview.tsx) |
| Hosted procedure discovery | [Catalog](../agent/catalog.ts), [catalog tests](../agent/catalog.test.ts) |

Test the same definition in both layouts, with a restricted viewer and with a missing module. Check that decline, stale revisions and read-only access leave the library unchanged. Verify save, reload, tab isolation and the phone layout using sample data. Follow the [architecture review](architecture.md#review-changes-against-the-direction) before adding actions or shared publication. Composed widgets are currently read-only. Arbitrary generated application code is outside this design.

[Connected views](connected-views.md) use the same composition in both layouts. The data design workflow can propose missing relationships in Markdown for separate review.
