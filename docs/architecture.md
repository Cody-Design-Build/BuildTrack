# BuildTrack architecture and long-term direction

See the [authorization decision and inventory](authorization.md) before adding a collection, connector, view or Agent operation.

## Product plan

BuildTrack is the working name for a multiplayer agent harness built on Pi and PiDurable. Like OpenClaw and Hermes Agent, the design starts with an assistant that has a computer on which to run tools and retain state between conversations. The unit of collaboration is a business. A person can ask for help privately, delegate work to the assistant and coordinate projects with coworkers. A shared host never implies a shared identity.

For example, a project manager can ask which bids are overdue, prepare follow-ups privately and assign a teammate to call a supplier. The teammate needs the assignment, due date and relevant project evidence. They do not need the manager’s chat history, credentials or unrelated email. An external send still needs the applicable review.

### Delivery sequence

1. **Protect the foundation today.** Keep the [Pi integration](pi.md) small and upgradeable. Run the Agent on a persistent host with isolated employee workers. A Linux VPS and a business-operated Linux machine are deployment choices. The browser demo can run independently.
2. **Deepen project management.** Make handoffs, ownership, deadlines and follow-through visible in shared project records. Test with two members who have different access. Verify that a reassignment survives a restart and that revoking access prevents further work on the former member’s behalf.
3. **Prove portability.** Validate a second industry and a second host configuration before generalizing the installer. Keep business-specific terminology in modules. A future rename should preserve record IDs, links, conversation storage and grants. No replacement name has been chosen.

### Longer-term direction

Construction is the first application. A business should be able to start with an empty database, connect a PiDurable agent harness, choose the business modules it needs and use Surface to build views of its work. A property manager should be able to use the same foundation without inheriting construction jobs, cost codes or proposals.

Use this direction when designing changes today. The general-purpose kit, module installer and generative interface are future goals. The [plugin guide](../src/plugins/README.md) describes the implementation available today.

## Where responsibilities belong

| Part | Responsibility |
| --- | --- |
| Core | Provide identity, workspace isolation, permissions, record storage, synchronization, history and common mechanisms for discovering capabilities. |
| Business modules | Define domain records, relationships, rules, operations, skills and default views. BuildTrack supplies the construction modules. |
| Pi and PiDurable | Provide model access, durable conversation execution, tool calls, events and recovery. |
| BuildTrack Agent | Register business tools and skills, scope context to the caller, enforce permissions and coordinate review and handoffs. |
| Surface | Let people inspect data, create views and invoke permitted operations through handcrafted or generated interfaces. |

These are responsibilities within the design. They can share a repository, process and database. Keep delivering complete construction workflows. Extract a shared abstraction when a real use case demonstrates what belongs in it.

## Choose the right unit of change

- A **module** is a set of capabilities that can be installed and upgraded together. It may contain several of today's source plugins.
- A **feature** is a workflow within a module. Most features follow the activation state of their module.
- A **view** is one way to present or act on data. Replacing a view should leave the underlying records and rules intact.

BuildTrack ships [Construction ERP](../src/plugins/modules.ts) as a required unit because estimates, contracts, change orders, invoices and costing rely on common financial rules. Records supplies the catalog and reports within that unit. Notes belongs to the shared platform. Keep that shared model within the construction domain even when several plugins use it. Today's [core areas](../src/core/areas.ts) include shared financial code. Its location alone does not make it a requirement for every future business.

For a new request, first ask whether a different view is enough. Introduce an alternative implementation when the workflow differs and both implementations can honor a stable contract. Bundle capabilities that must change together to preserve correctness. Ship maintained modules with the project and keep them straightforward to modify in a fork. No marketplace or runtime code loader is required.

## When to offer a switch

A source plugin is a way to organize code. Give it a workspace switch only when a business can reasonably opt out of the whole workflow and doing so meaningfully simplifies daily work. Prefer one switch for an interdependent group, such as construction financials.

- **Keep shared capabilities available.** Documents stays required because financial pages use its preview, PDF and sharing controls. Maintaining a second version of those controls just to allow disabling Documents adds complexity to every financial workflow.
- **Use navigation or views for visibility.** If someone wants a shorter sidebar, use personal navigation preferences. Hiding a view leaves the capability available to other people and agents.
- **Check the cost of the off state.** A good candidate can disappear through the existing registry. If disabling it requires duplicate screens, scattered conditionals or many combinations of fallback behavior, keep it available or bundle it with the workflows that depend on it.

## Protect the data across changes

1. Give each collection one owner. Document stable IDs, field meanings, relationships and permitted operations where both the application and agents can discover them. Prefer deriving descriptions from the definitions that validate the data.
2. Make dependencies explicit. Consumers should use the owner's published records or operations. For example, another estimator can publish a compatible budget while keeping its worksheets private. Opening those worksheets elsewhere may require conversion.
3. Separate installation, workspace activation, personal navigation and authorization. Show administrators which dependent features would stop working. Enforce activation on direct routes, agent tools and background work as well as menus. Check permissions independently on every operation.
4. Preserve disabled and unfamiliar records through load, save, backup and restore. Keep existing workspace choices across upgrades. Plan versioned migrations and recovery for incompatible changes. Deletion requires a separate, explicit operation.
5. Keep a clean installation free of customer records and company-specific assumptions. Offer samples and starter configuration separately. Keep reusable procedures and templates in portable files and shared operational state in the database.

## Let Surface evolve

Read [Surface design and ICM](surface-design.md) for the folders-first approach, the two navigation layouts and the boundary between workflow rules, shared data and personal views.

A surface owns navigation and layout. A view describes what to display. BuildTrack and Base use application-first navigation. Agent uses a conversation-first session rail. Personal surfaces select either arrangement with the same ordered page definitions. Built-in routes keep their native editors. Filtered pages use the same data view schema, reader and visibility rules as Agent tabs. Dashboards reuse the same block renderer in both locations. Keep personal layout and tab choices separate from business records, session identity and authorization.

Start with purpose-built screens. As common patterns emerge, expose reusable tables, forms, filters and actions. Eventually a person could ask Surface for “unpaid invoices grouped by project manager,” refine the result conversationally, then save it privately or share the view with their team.

Prefer a readable view definition that references registered data sources, fields and actions. Resolve access for each viewer when the view runs. Sharing a view must never grant the author's access. If a required module is disabled, explain what is unavailable and preserve the definition.

A generated button, a handcrafted screen and a PiDurable workflow should invoke the same business operation. For example, issuing an invoice must apply the same validation, authorization, confirmation requirements and history recording through every entry point. Keep those decisions outside the rendering layer.

## Review changes against the direction

For changes that cross boundaries, answer the relevant questions in the change description and cover the affected behavior with tests.

- Which module owns the data and rules? Would a business outside construction need this in core?
- What must ship together? For each proposed switch, who benefits from turning it off, why is hiding the view insufficient, and what extra behavior must we maintain?
- Can a person and an agent perform the same operation under the same rules?
- What happens to existing records, links, saved views and dependent workflows after disabling, upgrading and re-enabling?
- Can a clean workspace start without sample data or installation-specific files?

Apply these checks incrementally. Prove the foundation with a real second business domain before committing to a standalone platform or a universal schema.

## Settings and Agent

Register every Settings section with a stable ID and label. The shared Settings route supplies that resolved section to Agent, including plugin pages. For a nested editor, call `useSettingsDetail` with its label, stable target ID, source version and unsaved state. Supply text only for content intended to accompany the member’s message. Exclude credentials, raw URLs, tokens and unrelated records. Clear the target on close and test navigation to another section.

Give editable controls accessible names and keep writes behind the same role checks, validation and confirmations as manual edits. Use authorized workspace tools for persistent changes and reviewed page controls for browser state. Support both the pane and expanded workspace. Verify an approved change, a stale target, read-only access and a section switch. Run `node scripts/native-agent.mjs` and then `node scripts/settings-agent-test.mjs` in another terminal with Chromium installed. The local harness uses a scripted account and a simulated review transport.
