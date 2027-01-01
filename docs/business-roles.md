# Business roles

**Phase 2 is a database foundation.** The new lookup reports staged grants. Existing record policies still allow broad access within a company. Do not onboard a restricted employee on the strength of a lookup result. Settings editing, Agent administration and migration of existing readers and writers are pending.

Apply [the migration](../supabase/migrations/20270101220000_business_roles.sql) through the normal [self-hosting process](self-hosting.md). It installs a private catalog, roles, assignments, grants and audit log. It creates no business roles, assigns nobody and starts no services. There is no provider setup required. Leave the permissions schema outside the exposed API schemas. Only trusted database operators should stage changes until reviewed administration is available.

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
