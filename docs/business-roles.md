# Business roles

**Record enforcement is opt-in per company.** Without activation, company members retain existing broad record access. A business grant lookup alone cannot prove enforcement. Company owners can manage roles in **Settings → Permissions** or ask Agent to prepare a change.

Apply [the migration](../supabase/migrations/20270101220000_business_roles.sql) through the normal [self-hosting process](self-hosting.md). It installs a private catalog, roles, assignments, grants and audit log. It creates no business roles, assigns nobody and starts no services. There is no provider setup required. Leave the permissions schema outside the exposed API schemas. Apply the [editor migration](../supabase/migrations/20270102000000_permissions_editor.sql) after the enforcement migration and before deploying the updated app and Agent. It adds private proposal storage and authenticated review operations. No new environment variables or external accounts are required.

## Manage business roles

Sign in as a company owner and open **Settings → Permissions**. This section is unavailable in the browser-only demo and to company admins and members. Company membership and owner status remain under **Team & Members**.

1. Check the banner. **Staging only** means the company still uses its existing broad record access. The editor never activates enforcement. If enforcement is on, approved changes take effect on subsequent database requests.
2. Choose **New role**, enter a name such as Project Manager and select existing members. Filter actions by resource, for example jobs. Grant read before adding create or update. Choose **Allow · Agent disabled** to grant a person an action without delegating it. **No grant** removes that role's contribution.
3. Select **Review changes**. Verify the role name, assignments and actions, then **Approve change**. A proposal alone changes no permissions. To remove a role, choose **Edit → Review deletion** and check all affected members first.
4. Create a second role such as Financial Editor and assign the same member. In **Combined grants**, choose the member and inspect which roles supply each action. This preview shows business grants only. A registered action may still be staged. In particular, invoice draft grants do not enable general invoice writes, and [Banking](plaid.md#grant-register-access) requires both banking read grants, workspace enrollment and active enforcement for non-owners. No role provisions a provider or grants access to a private gateway.
5. Check **Recent activity** for the latest 50 individual audit entries. Expand a change to see old and new values. A single approval can produce several entries. To reverse a change, review and approve a correcting edit. Reload affected sessions.

### Limit a role to selected jobs

Apply the [role selection](../supabase/migrations/20270102020000_role_jobs.sql) and [record scope](../supabase/migrations/20270102030000_scoped_records.sql) migrations in order before upgrading the app and Agent. No connector configuration is required. Existing company-wide read and update grants keep their reach. For companies with enforcement on, job financials and vendor tax and banking fields become hidden for non-owners until explicitly granted. Review those needs during the upgrade. Owners keep full access.

For a site supervisor covering two jobs, open **Settings → Permissions**, edit the role and select both jobs under **Assigned jobs**. Grant `jobs / read_assigned` and `tasks / read_assigned`. Add `tasks / update_assigned` if supervisors should edit shared tasks. Review the selected IDs, members and actions before approving.

- Everyone on that role shares its selection. For different job lists use separate roles. Job contacts, task assignees and job titles cannot change these selections. Deleting a job removes its assignments.
- Only an assigned action and job selection **on the same role** grant access. An empty selection grants nothing through assigned actions. Check **Combined grants** for ordinary `read` or `update` from any other role. These apply company-wide for that action. Updates also require read access. To narrow a broad role, remove the broad action as well as adding the assigned one.
- Assigned reads cover jobs, shared tasks, schedules, budgets, budget lines, bills, invoices, expenses, payments and notes attached solely to one job. Budget lines follow their parent budget and require budget read access. Multi-target notes stay hidden under assigned-only access. Grant each collection separately. Unrelated collections, bank feeds and free text are not automatically scoped by selecting jobs.
- Assigned updates cover jobs and shared tasks. Moving a task requires access on both sides. Creating a new job requires company-wide job read and create. Existing roles never acquire the new job automatically through assigned actions.

### Protect sensitive fields

| Grant | What it adds for a restricted member |
|---|---|
| `jobs.financials / read` | Shows total and projected cost on jobs the person can already read. |
| `jobs.financials / update` | Allows changes to those amounts with financial read and permission to update that job. |
| `accounts.sensitive / read` | Reveals tax ID and type, bank routing number and account number on readable contact accounts. This is independent of Plaid. |

Field grants apply across every readable record of that type, including jobs available through other roles. Ordinary edits preserve omitted amounts. New jobs without financial access start with zero amounts. Budgets, invoices, activity, notes and other separately granted data can contain the same information. Review those grants too.

**Verify with samples.** In a disposable enforced company, create two jobs with different amounts and grant one selected job to a test member. Sign in separately. Verify the other job and restricted amounts are absent. Rename the visible job with assigned update, then confirm as owner that its amounts did not change. Remove the job from the role and reload the member session. Restricted sessions refresh on focus when there are no pending edits. Resolve unsaved changes and reload after revocation. A missing migration can prevent loading a restricted snapshot. Check migration order before changing permissions. To correct scope, review and approve a new selection. Turning off enforcement restores broad access.

### Ask Agent to prepare a change

Try “Create a Job Reader role with jobs read access for the sample member. Keep Agent disabled.” Open **Pending reviews** in Settings → Permissions and choose **Refresh**. Review from the same owner account and company that requested the change. Approve or discard it. An external OAuth client cannot approve a proposal. Approval requires an active first-party owner session. Protect that session as an administrative credential.

Proposals expire after 15 minutes. Changes to roles, membership, the catalog or enforcement can invalidate a proposal. Refresh and prepare a new change against current settings. If approval fails after sign-out, sign in again and check activity before retrying. If the section is missing, verify company ownership and the deployed app version. If an operation is missing, verify migration order. No connector or model is required for manual edits.

## Review before activation

Apply all migrations through the [collection grants migration](../supabase/migrations/20270102050000_collection_grants.sql) and any later migrations in order. Use a disposable installation first. From the repository root, a database operator with a trusted psql connection to the intended installation can run this read-only report on Linux or macOS. Replace the sample UUID. Keep the results private.

```sh
psql -X -v ON_ERROR_STOP=1 -v company=00000000-0000-0000-0000-000000000000 \
  -f supabase/operations/permission-review.sql
```

- Stop if the report is empty, the company or membership list is unexpected, or no confirmed owner appears. Verify a working owner sign-in separately. Check the current enforcement state before making changes.
- Review non-owners with zero grants and roles with empty job selections. Compare unscoped read grants with the intended job assignments. A second role can widen access. The count includes duplicate grants across roles. Owners retain independent recovery access.
- Paired bank grants flag both read actions across all assigned roles. They do not prove session eligibility, workspace access or a configured feed. This report cannot verify provider consent, Agent restrictions or the visibility of a specific row.
- Rehearse with sample accounts. Give a project manager one assigned job, then add a second role with job financial read and both banking reads. With enforcement active and workspace access enabled, verify the cost and test register as that user. Remove the second role and refresh. The assigned job should remain, with costs hidden and banking denied. Confirm an unassigned admin cannot read the job.
- Verify restricted accounts cannot use whole-company backup, restore or delegated Agent access. Check history and exports for the intended audience. Previously downloaded data, public links, independently configured private gateways and scheduled importers require separate review. Stop workers and revoke upstream credentials separately when retiring an integration.
- Rehearse recovery on the disposable installation. Removing enforcement reopens broad record access while preserving staged assignments. Correct individual grants first whenever possible. Repeat the report and sign-in checks after changes.

## Activate shared record enforcement

Apply the [enforcement migration](../supabase/migrations/20270101230000_record_enforcement.sql) **before** updating the web app, MCP and document servers. They require the new access lookup and stop loading if it is unavailable. Deploy all clients before activation. Test on a disposable company with an owner and two sample members first. Keep a verified owner session available for recovery.

1. Review company membership and existing owner accounts. Owners keep their existing full workspace access, including recovery, independently of business grants. Admins and members are restricted equally for shared records. Administrative membership powers remain separate.
2. Stage roles, assignments and grants in Settings. If you already did so, run only the enforcement insert below with the correct company ID. Alternatively, stage the sample role with trusted operator SQL. The example below uses psql variables. Replace both placeholders with existing UUIDs for the same test company. Run once. Add another role by repeating the role and assignment steps with a different name.
3. Before committing the activation, stop background work, close old clients and check for other non-owners. Everyone without a grant loses general record access. This example intentionally leaves the second member unassigned.

```sql
\set company 'COMPANY_UUID'
\set member 'MEMBER_UUID'
begin;
insert into permissions.roles(company_id,name)
values (:'company','Job reader') returning id as role_id \gset
insert into permissions.grants(company_id,role_id,resource,action)
values (:'company',:'role_id','jobs','read');
insert into permissions.assignments(company_id,role_id,user_id)
values (:'company',:'role_id',:'member');
insert into permissions.enforcement(company_id) values (:'company');
commit;
```

4. Sign in again in separate browser profiles. Check a sample job appears for the reader, a bill does not, and neither appears for the unassigned member. Verify Settings → Data blocks backups. Confirm the owner still sees both records. Revoke the reader assignment and repeat. The database rechecks every request. Already loaded tabs, offline copies and previously issued links require separate handling. Reload after any access change, clear shared-device caches and review public links.
5. To fix a missing grant, correct the role or assignment and reload. To restore the previous **broad company access**, a trusted operator can delete only that company's row from `permissions.enforcement`. Do this only after removing members who must stay restricted. Keep the migration and audit log. Removing assignments alone leaves enforcement on.

## What restricted members can do

- A regular read grant covers a whole collection subject to the sensitive field restrictions above. Plugin choices remain readable for navigation. Hidden lists appear empty. Private tasks, preferences, backup checkpoints, informal links and schema metadata stay hidden. Participant links require the logical relationship and both endpoint collection grants.
- Jobs and shared tasks accept create and update grants alongside read. Job financial changes require the additional grants above. Deletes and other generic writes are blocked. A draft or payment grant never authorizes a raw financial rewrite. History requires history/read and broad collection read. Assigned-only history is withheld. Job and account history also requires the relevant sensitive read grant. It can contain free-form change descriptions. Relationship history is withheld. Undo must pass the same write rules.
- A restricted save uses one transaction with at most 500 changes. Some editors can still offer unavailable actions. If a save is refused, reload to discard unsaved edits before continuing. Restricted snapshots skip sample initialization, upgrades and automatic file cleanup.
- Whole-company operations are unavailable, including backup, restore, file storage, share management, full document loading and direct or delegated MCP. Banking uses a separate read-only check. Hosted chat and personal connections have separate grants described below. Existing public links, separate Crew operations, private gateways and operator-run imports retain their own authority. No provider is installed or enabled by activation.

## Hosted chat and personal connections

Apply the [workspace migration](../supabase/migrations/20270103000000_restricted_workspace.sql) before deploying the updated web app, hosted Agent and personal Connections service. Any proxy with a REST allowlist must forward `/rest/v1/rpc/restricted_workspace_access`. No provider is configured by this migration. Owners and companies still staging permissions retain their existing workspace rules.

For an enforced company, enable workspace enrollment in **Team & Members**. In **Settings → Permissions**, grant the following actions independently. A confirmed first-party account and a current session are required.

- **workspace.chat / use** lets the person open hosted Agent chat. Choose **Allow · Agent disabled** for chat alone. This is a person's sign-in permission. It gives no authority to delegate company work. Restricted chat cannot use the full record directory, direct or delegated BuildTrack MCP, page controls, terminal or catalog administration. It can work with information the user supplies. Existing conversations can contain previously shared information. Review them before changing someone's responsibilities.
- **workspace.connections / use** lets the member manage their own authorized accounts in **Settings → Connections**. Disabled or Review Agent mode keeps provider tools closed. Choose **Automatic** on this grant to allow provider tool requests. To use them in hosted chat, grant chat too. Existing provider review requirements still apply. A more restrictive overlapping grant wins. This grant never gives access to another person's sign-in or to provider administration.
- Configure only the [providers you need](../connectors/README.md) and grant each provider separately. Leave them unconfigured for a clean installation. Banking has independent requirements. Company files and employee services still require their own access.

Verify with an enrolled test member and a sandbox provider. Check chat alone, then add connections and verify only explicitly granted providers appear. Confirm tools are blocked until Automatic is granted. Remove that grant and retry a tool request. Remove chat and try a new turn and a fresh sign-in. If denied unexpectedly, verify migration and proxy routing, workspace enrollment, grants and provider configuration. Sign in again after changing enforcement. Removing a role does not revoke upstream OAuth consent or erase chat history. Revoke consent separately when needed.

### Let Agent work with selected jobs and tasks

Apply the [Agent record migration](../supabase/migrations/20270103010000_agent_records.sql) after the workspace migration, then update the hosted Agent and web app together. Forward `/rest/v1/rpc/agent_records` if the Agent's Supabase proxy uses an allowlist. No new provider, secret or permission assignment is installed. Review existing Agent modes before upgrading an enforced company. Previously staged grants can become usable when this version is installed.

1. Give a test member workspace enrollment and **workspace.chat / use**. On a Project Manager role, select a sample job and grant **jobs / read_assigned** and **tasks / read_assigned** with Agent set to **Review**. Add **tasks / update_assigned** with Review to let them complete or reopen tasks. Add **jobs / update_assigned** only if they should rename jobs.
2. In the member's hosted chat, ask “List my jobs and find the Measure task.” A reviewed read asks before sending results to the model. Decline and check that the response contains no results. Try again and approve. A job outside the selection and private tasks should remain absent.
3. Ask “Mark Measure complete.” Check the name, ID, job and proposed state before approving. Refresh Tasks to verify. Remove the job from the role while a second review is open and confirm approval cannot save a change. Review history as an owner if the result is unclear.

Agent disabled keeps that action unavailable to Agent even when the member can perform it manually. Automatic permits reads without a card. A Review read grant can prompt for the entire query, even when only some rows require review. Every edit requires an enabled read and update grant, a writable chat and a fresh approval, including in Automatic mode. The most restrictive applicable Agent mode wins on overlapping grants. Assigned actions apply only to jobs selected on that same role. A changed name, task state or parent job can invalidate the request. Refresh and review again.

The restricted catalog lists job IDs and names and shared task IDs, names, job IDs, due dates and completion status. Searches match names and return up to 50 rows per page. Names may contain sensitive text. Results can remain in chat history. Agent can rename jobs and complete or reopen shared tasks. These job and task tools cannot create or delete records or open the full company directory. Separate financial and custom tools are described below. Personal integrations and their approval rules remain separate.

The hosted supervisor issues the review card and supplies the review flag. The database rechecks current session and role access on dispatch. The flag does not prove human consent to a direct API client. The RPC can be called directly by a member with the required grants and session. Treat each Agent-enabled financial grant as authority for that member to perform the operation. Keep that token out of worker and model inputs.

### Financial operations and other collections

Apply the [operations migration](../supabase/migrations/20270103020000_agent_operations.sql) after the Agent record migration. Forward `/rest/v1/rpc/agent_operations` on allowlisted Supabase proxies. Deploy the hosted Agent and web app together. There are no default assignments or provider connections. Before upgrading, check **Settings → Permissions → Combined grants** for every enrolled member. Existing financial grants with Agent enabled can now change live records. Keep Agent disabled on actions you do not intend to delegate.

These tools require an enforced company, an enrolled first-party member and **workspace.chat / use**. Enable the relevant read and action grants in **Settings → Permissions**. Use Review for the examples below. Each new read page and each write gets its own review card, even in Automatic mode. A read-only chat cannot change records. The supervisor retrieves current target labels for the member before asking for approval. The model receives no result from a declined request.

| Request in hosted chat | Required Agent-enabled actions and limits |
|---|---|
| “Show the bills on the sample job.” | Collection read or applicable assigned read. Search returns up to 25 selected records at once. Budget lines also require parent budget access. Relationship lists require access to the relationship and both endpoints. |
| “Show projected cost and change it to 1250.” | Job read and update within scope and both jobs.financials read and update. The derived contract total cannot be replaced this way. |
| “Change the title on draft invoice 12-1.” | Read and edit_draft on invoices, bills or budgets. Only title and notes change. Budget contract review resets. Sent documents remain locked. |
| “Record that the customer signed this sent proposal.” | Budgets approve, budget and line reads, job read and update, and financial field read and update. Check signer, date, price and new contract total. An outstanding electronic signature request must be completed with a signed copy. This records an existing signature. |
| “Issue the reviewed draft invoice.” | Invoices read and issue plus job, budget and line reads. Check the amount. Issuance freezes progress billing and marks the invoice Sent without emailing it. |
| “Record the check already received on invoice 12-1.” | Invoice or bill read plus payments read and record. Check balance, amount, date, method and unique reference. The document must be Sent for an invoice or Open for a bill. Full settlement marks it Paid. This never transfers funds. |
| “Show the next page of bank transactions.” | Both [banking reads](plaid.md#grant-register-access) with Agent enabled, a configured register and hosted Connections enabled. Each page requires approval. No feed setup, bank coding, transfers or deletion. |
| “Add a row to Equipment.” | Custom collection read plus create. Editing and permanent deletion each need their own grant and current row revision. Rows are whole ordered text arrays. Verify the displayed field order before approval. |

Use `preview_financial` for current issue amounts, contract totals and open balances. Calculations that depend on proposal pricing require exact-cent budgets. Legacy or mixed pricing and incomplete billing history can block the action. Use the existing full-workspace financial workflow for those cases. Re-read after changes or a stale review. Never retry an uncertain payment without checking the ledger first.

Search also covers contact and team summaries, cost codes, expenses, procurement, projects, schedules, notes, activity, file and document metadata. Search matches only projected fields. Results omit account tax and bank numbers, attachment contents and private rows. Free text may still contain sensitive information. Crew and payroll operations, snapshots, history, external delivery, provider administration and document contents stay outside this catalog. Collection grants do not enable arbitrary writes.

To verify, use a disposable company with two jobs, one assigned role and sample documents. Confirm the other job stays hidden, decline a draft edit, then approve it and confirm only the selected field changed. Remove an assignment while a review is open and check that saving fails. Confirm an unconfigured installation cannot return bank rows. Linux checks use disposable PostgreSQL and Chromium. Verify proxy routing and service versions separately on a VPS or Mac mini.

### Creating and editing built-in records

Apply the [details migration](../supabase/migrations/20270103030000_agent_details.sql) after the operations migration and update the hosted Agent. The same endpoint and enrollment rules apply. No provider setup is required. Review existing Agent-enabled **jobs/create** and **tasks/create** grants before upgrading. They now allow reviewed creation in chat. New actions start unassigned.

In **Settings → Permissions**, grant read and the action below with Agent access enabled. For example, give a scheduler **scheduleEntries/read_assigned**, **scheduleEntries/edit_details_assigned** and **jobs/read_assigned** for a sample job. Ask the Agent to rename a scheduled entry. Check the old name, decline once, then approve a fresh request and verify the result. Remove the job assignment to revoke that scope. Check combined grants in case another role grants broader access.

- **create_record** uses **create** for a Lead job or a shared, unassigned task. **add_record** creates a person, an Other account, a cost code with a number, a Planned project, a dated schedule entry or a job note. Tasks, projects, entries and notes require a readable job. Creating a new job requires company-wide job read. New jobs do not automatically join anyone's selected jobs. Check for an existing record before retrying an interrupted creation.
- **edit_record** requires **edit_details** and the current revision from **list_records**. It changes one text field per review. The assigned variant is available for schedule entries, expenses, single-job notes and budget lines. A budget line name also needs **budgets/edit_draft** and a draft parent. It resets contract review.
- Editable fields include account names, trade and phone, person names and phone, team and membership titles, participant roles, project and schedule names, cost code names, expense descriptions, job note and About text, selection and order titles and notes, invited or received bid notes, draft bid package titles, draft package names and library file aliases. Relationship edits require both endpoints and cannot change them.
- The Agent cannot delete built-in records, rewrite activity, alter document bundles or package parts, or use these grants to change identities, financial amounts, file contents or provider settings. Keep using dedicated actions for jobs, tasks and financial transitions. The hosted supervisor enforces review. An authenticated direct RPC caller can supply the review flag but is still subject to database permissions and field checks.

New records use the current collection grants and job scope on each request. New custom collections have independent permissions. A new built-in collection starts without an Agent write path. Contributors must classify it and implement and test any intended actions before granting them.

## How a decision works

Owner, Admin and Member continue to govern company membership. Even owners start without business grants. Each company defines its own roles. An employee can hold both Project Manager and Financial Editor. One might grant jobs/read and the other invoices/edit_draft. The employee gets both. Individual exceptions are deferred.

Call `public.business_access(company, resource, action)` as the signed-in member. The user comes from the authenticated session. The result contains `allowed` and `agent`. Unknown actions, missing grants and other companies return `{"allowed":false,"agent":"disabled"}`. When grants overlap, disabled wins over review, which wins over automatic. A missing grant contributes nothing. A grant without an Agent mode defaults to disabled. Automatic never waives a separate approval, provider grant or session restriction.

Removing a membership deletes its assignments. Rejoining starts empty. Removing a role deletes its grants and assignments. Removing a restrictive role can loosen the Agent mode on an overlapping grant. Review effective access before changing assignments. The private audit records inserts, updates and deletes with old and new values, database login and authenticated user when available. Include this schema in backups and restrict access to audit history.

## Verify with synthetic data

Run `npm ci` and `npm run test:db` from the repository root. The [role test](../supabase/tests/business-roles.test.mjs) applies migrations to disposable Postgres in WebAssembly, stages two roles and checks decisions, isolation, audit and rejoining. It also compares the catalog with the application's actual collection list. No hosted credentials are needed. Run the [connector tests](../connectors/README.md) separately. Linux VPS and Mac mini deployment checks require your own test installation.

To inspect a decision in a test installation, use an authenticated Supabase client with a sample company UUID.

```js
const { data, error } = await client.rpc('business_access', {
  company: sampleCompanyId, resource: 'jobs', action: 'read'
})
if (error) throw error
console.log(data)
```

Expect denial on a fresh installation. If the function is missing, check migration order. If denied unexpectedly, verify the session, membership, exact action and role assignments. Keep denial on errors. To reverse a staged rollout, remove the new assignments in the affected company and verify decisions again. Preserve the audit and existing company policies.

[Custom collections](custom-collections.md) register their own company-specific actions automatically. Read is required for every write. Sharing a view does not grant read access.

## Adding a capability

Use a forward migration to insert stable resource/action pairs into `permissions.actions`. For example, a new equipment collection needs read and separate actions for editing and retirement. Avoid generic writes that also authorize issuing, sending or paying. Registration creates no grant. The initial catalog covers collection reads and selected business actions. Extend it before adding operations.

Use the decision inside trusted policies or checked operations. Prevent direct table access from bypassing the check. Verify the actual row's company and enforce ownership, field restrictions, module availability and domain invariants. Recheck on execution after review or delegation. A browser lookup is only a display hint. A worker must use a verified member context or its own narrowly provisioned authority. Never accept a caller-supplied actor or Agent mode. Do not grant a human action to an Agent solely because the human is allowed.

Follow the [contribution checklist](../CONTRIBUTING.md#permissions-and-portable-installations). Keep provider access separate from role assignment. Registering a banking resource neither connects Plaid nor exposes its private tables.
