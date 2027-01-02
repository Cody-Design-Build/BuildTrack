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

### Ask Agent to prepare a change

Try “Create a Job Reader role with jobs read access for the sample member. Keep Agent disabled.” Open **Pending reviews** in Settings → Permissions and choose **Refresh**. Review from the same owner account and company that requested the change. Approve or discard it. An external OAuth client cannot approve a proposal. Approval requires an active first-party owner session. Protect that session as an administrative credential.

Proposals expire after 15 minutes. Changes to roles, membership, the catalog or enforcement can invalidate a proposal. Refresh and prepare a new change against current settings. If approval fails after sign-out, sign in again and check activity before retrying. If the section is missing, verify company ownership and the deployed app version. If an operation is missing, verify migration order. No connector or model is required for manual edits.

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

- A read grant covers a whole collection, including embedded amounts, addresses and free text. Do not grant Jobs to someone who must not see projected costs. Assigned-job scope and field masking are pending. Plugin choices remain readable for navigation. Hidden lists appear empty. Private tasks, preferences, backup checkpoints, informal links and schema metadata stay hidden. Participant links require the logical relationship and both endpoint collection grants.
- Jobs and shared tasks accept create and update grants alongside read. Updates cover the entire record. Deletes and other generic writes are blocked. A draft or payment grant never authorizes a raw financial rewrite. History requires both history/read and the underlying read grant. It can contain free-form change descriptions. Relationship history is withheld. Undo must pass the same write rules.
- A restricted save uses one transaction with at most 500 changes. Some editors can still offer unavailable actions. If a save is refused, reload to discard unsaved edits before continuing. Restricted snapshots skip sample initialization, upgrades and automatic file cleanup.
- Whole-company operations are unavailable, including backup, restore, file storage, share management, full document loading and direct or delegated MCP. Banking uses a separate read-only check. The hosted workspace gate also closes for restricted users, including personal connections, even with an automatic Agent grant. Do not activate where those services are required. Existing public links, separate Crew operations, private gateways and operator-run imports retain their own authority. No provider is installed or enabled by activation.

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

## Adding a capability

Use a forward migration to insert stable resource/action pairs into `permissions.actions`. For example, a new equipment collection needs read and separate actions for editing and retirement. Avoid generic writes that also authorize issuing, sending or paying. Registration creates no grant. The initial catalog covers collection reads and selected business actions. Extend it before adding operations.

Use the decision inside trusted policies or checked operations. Prevent direct table access from bypassing the check. Verify the actual row's company and enforce ownership, field restrictions, module availability and domain invariants. Recheck on execution after review or delegation. A browser lookup is only a display hint. A worker must use a verified member context or its own narrowly provisioned authority. Never accept a caller-supplied actor or Agent mode. Do not grant a human action to an Agent solely because the human is allowed.

Follow the [contribution checklist](../CONTRIBUTING.md#permissions-and-portable-installations). Keep provider access separate from role assignment. Registering a banking resource neither connects Plaid nor exposes its private tables.
