# Authorization inventory and design

The tables below describe the baseline at [PR #90](https://github.com/Cody-Design-Build/BuildTrack/pull/90). For current behavior, see [business roles and activation checks](business-roles.md#review-before-activation), [banking](plaid.md) and [custom collections](custom-collections.md). Enforcement is opt-in. Staged roles leave broad shared record access in place. Individual exceptions remain deferred.

## Start with no connections

For a browser demo, follow the [README](../README.md) with no environment settings. The demo uses local samples. For shared work, follow [self-hosting](self-hosting.md) with your own Supabase project and invitations. Keep provider credentials, company mappings, grants, worker schedules and real data outside the checkout. Browser `VITE_*` values are public. Use [the environment example](../.env.example) only for the settings you need.

A checkout includes integration code. Applying migrations creates storage, including private Plaid tables. Neither step connects a bank, starts a connector or authorizes an employee. Built-in business modules can be active without any provider. Use these independent setup paths.

| Optional capability | What the operator must supply | What access it enables |
|---|---|---|
| [Google sign-in](self-hosting.md) and [custom email delivery](accounts-and-email.md) | Configure the identity provider and redirects or your own SMTP sender. Custom SMTP is disabled in the example Supabase config. | Authentication and sign-in mail only. Google sign-in grants no mailbox or Drive access. |
| [Hosted Agent](../agent/README.md) and [external clients](agents.md) | Install the host and configure model access, worker isolation and workspace enrollment as applicable. Authorize external clients separately. | A hosted session or delegated work. Public MCP clients do not inherit personal connections. |
| [Personal connections](../connectors/README.md) | Install the separate service, private directory, encryption key and proxy. Start with empty role and member maps. Build with `VITE_CONNECTIONS=1` for the UI and set `BUILDTRACK_CONNECTIONS=1` on the hosted Agent for its connection tools. | Configure each provider, grant eligible members access and have them connect their own accounts. A UI flag cannot authorize a request. |
| [Gmail](gmail.md) and [Google Workspace](google-workspace.md) | Separate OAuth clients, APIs, callbacks, consent and member grants. Configure reviewed edits separately. | Gmail reads and optional drafts/delivery are separate from Workspace files, calendar and contacts. Read access alone cannot authorize edits. |
| [Gusto and Truss](../connectors/README.md#provider-setup) | Gusto requires client credentials, company mapping, one mapped owner and explicit personal grant. Truss requires its own company UID, client registration flow and grant. | Personal tools follow each provider's policy. Check the separate private gateway below before enabling financial operations. |
| [Plaid bank feeds](plaid.md) | Provision a restricted database login, private feed configuration and authorized Items. Run imports explicitly. Configure `plaid_environment` in the personal service for owner status. | Company imports and owner health summaries only. No raw transaction tool, personal grant or accounting posting. |
| [Files](files.md) and [company sync](company-files.md) | Choose native storage, personal Dropbox OAuth or a separately configured company folder/API and worker. Configure rollout and indexing independently. | Personal metadata, company search and company publishing have different identities. A member's Dropbox grant does not configure the company worker. |
| [SignuDoc](guide.md#review-links-and-signudoc-signatures) | Configure the server origin, company and envelope key, then verify signature import. | Optional signature handling. Check existing share links separately when changing providers. |

**Safe check.** In a fresh test checkout with no inherited environment or local config, run `npm ci` and `npm run dev`. Confirm sample jobs open and Settings has no Connections section. For a disposable shared workspace, leave optional services stopped and check that invited users can sign in with the chosen base method. If Connections appears, inspect the build environment and rebuild. If it is empty after intentional setup, check the proxy, company, workspace eligibility, provider configuration and grants before reconnecting. Never use live payroll or payment actions as a smoke test.

**Turning a provider off.** Stop its workers and timers, remove grants, disconnect accounts and revoke upstream consent as appropriate. Removing a browser flag only hides controls. Plaid has no workspace toggle today. Stop manual imports and any Linux systemd timer or macOS launchd job, then remove the status setting. Neither action erases history. Follow the provider guide for recovery and verify host-specific scheduling locally.

## Current data and actions

[Core lists](../src/data.ts) and [plugin declarations](../src/plugins/bases.ts) form [ALL_LISTS](../src/seed.ts). Each logical list uses rows in `public.records`. The table below groups them by workflow. Actions identify checks to separate when implementing grants. Tool names are examples from [plugin tools](../src/plugins), not a claim that each action has a dedicated policy today.

| Collections | Sensitive content and decisions | Example Agent entry point |
|---|---|---|
| `jobs`, `jobLinks` | Addresses, owners, `total`, `projectedCost`. Separate editing, assignment and financial visibility. | `update_job`, `link_to_job` |
| `accounts`, `people`, `memberships`, `team` | Contact details and employee links. Contact accounts are distinct from bank accounts. Keep employee designation separate from login authority. | `set_person_employee` |
| `budgets`, `budgetLines`, `costCodes` | Cost, markup, price and payment schedules. Separate draft edits, approval and deletion. | `approve_budget`, `delete_draft_budget`, `sync_cost_codes` |
| `bids`, `bidPackages`, `selections`, `orders` | Vendor pricing and commitments. Check invitations, awards, linking and deletion individually. | `award_bid`, `delete_order` |
| `expenses`, `bills`, `invoices`, `payments` | Amounts, parties and payment status. Distinguish import, issue, send, record payment and move money. | `import_expenses`, `set_invoice_status`, `record_bill_payment` |
| `projects`, `projectLinks`, `tasks`, `scheduleEntries` | Private tasks, assignees and schedules. Check visibility, reassignment and completion. | `update_task`, `save_schedule_entry` |
| `notes`, `abouts`, `activity`, `links` | Free text and references can disclose other records. Check both endpoints and derived summaries. | `brief`, `related_records` |
| `packages`, `packageParts`, `libraryFiles`, `documentBundles`, `bundleFiles` | File contents, merge data and templates. Separate composition, activation, PDF generation and sharing. | `compose`, `download_pdf` |
| `preferences`, `backupCheckpoints` | Personal settings and references to snapshots. Check ownership, download and restore separately. | `update_my_preferences`, `list_backup_checkpoints` |

[Record storage](../src/records.ts) also uses `$meta` for company name, license, branding, theme, numbering, plugin choices and active document bundle, and `$schema` for list names. Protect these keys separately. Preserve unfamiliar and retired data during upgrades.

## Current enforcement boundaries

[Restricted hosted Agent tools](business-roles.md#let-agent-work-with-selected-jobs-and-tasks) use the signed-in member’s current grants. See [financial and collection tools](business-roles.md#financial-operations-and-other-collections) for document, payment, banking and custom row reviews. The hosted supervisor handles review cards. External clients cannot use this path.

[Restricted hosted chat and personal connections](business-roles.md#hosted-chat-and-personal-connections) use separate company grants. Neither opens full workspace access, company files or delegated record tools.

Read the [migrations](../supabase/migrations) in order, including later replacements, grants and restrictive policies. A private schema limits direct access. Review every function that runs with its owner's privileges (`security definer`) and every worker that can reach it.

| Path | Current control | Check before expanding access |
|---|---|---|
| Identity | `allowed_domains`, `allowed_emails`, `companies`, `invites` and `company_members` govern admission and company membership. Workspace enrollment and [OAuth delegation](../supabase/migrations/20261229235000_agent_delegation.sql) have separate checks. | Include invitations, role changes, removal and pending work. Protect the last owner. |
| [Shared rows](../supabase/migrations/20261127200000_companies.sql) | Company membership permits general reads, inserts, updates and deletes. Additional policies restrict plugin settings, document activation, branding and informal links. Browser and Agent both use record loading and batched saves. | Check direct table access, old and new rows, each batch, link side effects and metadata. Never interpret hidden rows as deletions or seed an inaccessible collection. |
| [History](../supabase/migrations/20261128223744_record_history.sql) | Company-readable `record_history` includes before/after values and context. | Filter history, descriptions and search. Reauthorize each change in `undo_change` and `undo_run`, including restored records. |
| [Agent](../src/agent/tools.ts) and [Settings](../src/agent/settings.ts) | Active plugins shape readable collections. Some readers check private visibility. Settings tools call membership operations. [Direct MCP confirmation](../src/agent/server.ts) can accept an agent assertion. | Cover `list_records`, `get_record`, `search_records`, summaries, document merges, CLI, delegated sessions, resumed workflows and page context. Recheck before execution. |
| [Surface](surface.md) | `surface_private` stores publications, editors and requests. Shared definitions can reach enrolled members. [Dashboard rows](../src/plugins/surface/data.ts) use supplied data. | Filter before delivery, including joins, totals and links. Review embedded text and filter literals when publishing. |
| [Files](files.md), [sharing](../src/share/http.ts) and mail | Company-readable `file_connections`, private file spaces, nodes, sources, items, rollout, edits and renames, company-managed `share_links` with public token operations, and user-specific `user_mail_state`. | Check underlying bytes, public previews, signing callbacks, indexing, exports, backup restore and cached copies independently. |
| [Crew](crew.md) | `crew_private` stores access, mappings, links, requests, entries, rates, batches and payments. Dedicated operations mediate access. | Separate reporting hours from changing rates, reviewing batches and recording payments. |
| [Bank imports](../supabase/migrations/20270101210000_plaid.sql) | `plaid_private` feeds, accounts and transactions use a dedicated company/environment login and row policies. The importer updates checkpoints. [Personal service](../connectors/personal.py) checks owner status for health. | Keep credentials and cursors private. Offer no ordinary delete action for imported rows. Keep matching, reconciliation and corrections separate from ingestion. |
| [Private gateway](../connectors/README.md#private-gateway) | Separate client registry, owner-client identity, reviewed tool policies and optional employee mapping. Owner operations can include direct payment and payroll writes without an extra gateway confirmation. | Inventory clients separately. Changing BuildTrack membership alone cannot be assumed to revoke these credentials. Keep disabled unless explicitly provisioned. |

## Decision for implementation

Use one company-scoped authorization model in core. A page-by-page role check would duplicate policy across generated views, native screens and Agent tools. A table-only model cannot distinguish issuing an invoice from editing its draft. Instead, modules declare stable logical resource IDs, actions, supported scopes and sensitive field groups. Core resolves access for the authenticated actor, company, resource, action, record and execution channel. Keep the definitions discoverable by both Settings and Agent. Store shared grants in Postgres and provider secrets on the operator's host.

1. Retain Owner, Admin and Member for company governance. Allow multiple company-defined business roles. Combine their grants and individual additions, then subtract explicit restrictions. Unknown resources and new sensitive actions start denied. Keep company isolation, owner recovery and connector restrictions mandatory.
2. Enforce access at the data boundary through row policies and checked operations. Return only authorized fields. Validate changed fields and trusted assignment relationships on writes. Apply the viewer's current access to every view. Module activation, navigation and publication confer no grants.
3. Limit agents to the intersection of member authority, Agent rules, session restrictions and provider grants. Review can narrow execution further. Require verified human approval for permission changes through Settings or Agent, bound to actor, company, exact diff, policy revision and expiry. Reject self-escalation, stale proposals and changes beyond delegation limits. Audit the outcome without secrets.
4. Keep provider setup optional. A switch is useful only if it stops the workflow across routes, tools and background jobs. Until then document installation and shutdown separately. Preserve records and configuration through disablement and upgrades. Never distribute operator grants, live connections or company-specific role templates as defaults.

## Handoff and verification

Run `npm run test:db` for a disposable migration replay, private table privilege checks and a [multi-role rollout rehearsal](../supabase/tests/permission-rollout.test.mjs). The [connector tests](../connectors/test_personal.py) read the published starter configuration and check configuration, explicit grants and revocation. Use a disposable PostgreSQL server for the Plaid tests. None of these checks confirms a production deployment or live provider authorization.

For each added resource, update this inventory and its setup guide. Test with two companies, an owner and a restricted member. Exercise the same action through direct database access, UI, Agent and background work. Verify that sharing a view, restoring history or resuming after revocation cannot expand access. Confirm that a restricted job edit preserves hidden costs. For integrations, test absent configuration, configured but ungranted, granted, revoked and stopped states with synthetic data. Keep live provider and host checks separate from local results.
