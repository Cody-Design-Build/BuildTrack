# BuildTrack architecture and long-term direction

BuildTrack is a construction application and our first test of a broader idea. A business should be able to start with an empty database, connect a PiDurable agent harness, choose the business modules it needs and use Surface to build views of its work. A property manager should be able to use the same foundation without inheriting construction jobs, cost codes or proposals.

Use this direction when designing changes today. The general-purpose kit, module installer and generative interface are future goals. The [plugin guide](../src/plugins/README.md) describes the implementation available today.

## Where responsibilities belong

| Part | Responsibility |
| --- | --- |
| Core | Provide identity, workspace isolation, permissions, record storage, synchronization, history and common mechanisms for discovering capabilities. |
| Business modules | Define domain records, relationships, rules, operations, skills and default views. BuildTrack supplies the construction modules. |
| PiDurable | Discover available capabilities and use them to carry out work within the caller's authority. |
| Surface | Let people inspect data, create views and invoke permitted operations through handcrafted or generated interfaces. |

These are responsibilities within the design. They can share a repository, process and database. Keep delivering complete construction workflows. Extract a shared abstraction when a real use case demonstrates what belongs in it.

## Choose the right unit of change

- A **module** is a set of capabilities that can be installed and upgraded together. It may contain several of today's source plugins.
- A **feature** is a workflow a workspace can turn on or off when dependencies allow. A required dependency may make a feature inseparable from its module.
- A **view** is one way to present or act on data. Replacing a view should leave the underlying records and rules intact.

Construction financials might ship as a unit because estimates, contracts, change orders, invoices and costing rely on common financial rules. Keep that shared model within the construction domain even when several plugins use it. Today's [core areas](../src/core/areas.ts) include shared financial code. Its location alone does not make it a requirement for every future business.

For a new request, first ask whether a different view is enough. Introduce an alternative implementation when the workflow differs and both implementations can honor a stable contract. Bundle capabilities that must change together to preserve correctness. Ship maintained modules with the project and keep them straightforward to modify in a fork. No marketplace or runtime code loader is required.

## Protect the data across changes

1. Give each collection one owner. Document stable IDs, field meanings, relationships and permitted operations where both the application and agents can discover them. Prefer deriving descriptions from the definitions that validate the data.
2. Make dependencies explicit. Consumers should use the owner's published records or operations. For example, another estimator can publish a compatible budget while keeping its worksheets private. Opening those worksheets elsewhere may require conversion.
3. Separate installation, workspace activation, personal navigation and authorization. Show administrators which dependent features would stop working. Enforce activation on direct routes, agent tools and background work as well as menus. Check permissions independently on every operation.
4. Preserve disabled and unfamiliar records through load, save, backup and restore. Keep existing workspace choices across upgrades. Plan versioned migrations and recovery for incompatible changes. Deletion requires a separate, explicit operation.
5. Keep a clean installation free of customer records and company-specific assumptions. Offer samples and starter configuration separately. Keep reusable procedures and templates in portable files and shared operational state in the database.

## Let Surface evolve

Start with purpose-built screens. As common patterns emerge, expose reusable tables, forms, filters and actions. Eventually a person could ask Surface for “unpaid invoices grouped by project manager,” refine the result conversationally, then save it privately or share the view with their team.

Prefer a readable view definition that references registered data sources, fields and actions. Resolve access for each viewer when the view runs. Sharing a view must never grant the author's access. If a required module is disabled, explain what is unavailable and preserve the definition.

A generated button, a handcrafted screen and a PiDurable workflow should invoke the same business operation. For example, issuing an invoice must apply the same validation, authorization, confirmation requirements and history recording through every entry point. Keep those decisions outside the rendering layer.

## Review changes against the direction

For changes that cross boundaries, answer the relevant questions in the change description and cover the affected behavior with tests.

- Which module owns the data and rules? Would a business outside construction need this in core?
- What must ship together? What can be disabled, replaced or presented differently?
- Can a person and an agent perform the same operation under the same rules?
- What happens to existing records, links, saved views and dependent workflows after disabling, upgrading and re-enabling?
- Can a clean workspace start without sample data or installation-specific files?

Apply these checks incrementally. Prove the foundation with a real second business domain before committing to a standalone platform or a universal schema.
