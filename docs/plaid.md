# Plaid bank feeds

**Settings → Connections → Plaid bank feeds** shows company feed health to workspace owners. The card appears only on installations configured below. It shows the environment, bank labels, account and transaction counts, last successful import and latest posting date. Reload Settings to see the most recent run.

A bank connection belongs to the company. Its credentials stay out of My Connections, team grants and Agent chat. No one can authorize a bank, inspect individual transactions or move money from this card. The importer keeps bank records separate from bills, payments, job costs and the general ledger. No accounting entries are created.

## Code a posted transaction

Apply the [bank coding migration](../supabase/migrations/20270102060000_bank_coding.sql) after the other workspace migrations. No new credentials are needed. If coding fails to load, verify the migration and refresh Banking.

As a workspace owner, open **Banking → Needs coding**. Select a posted transaction description and choose or type an accounting category. Job and cost code are optional and independent. For example, use **Materials** with a job and the framing code, or **Office supplies** without a job. Select **Save coding**. Refresh and search for the category, job or code to verify the saved draft. Check that job costs are unchanged.

The filter includes posted transactions without a category. Clear the filter to edit a categorized item. Blank the category and save to return it to the queue. Pending transactions and bank readers have no editor. Only owners can see drafts. If another owner saves first, refresh and review the newer draft before retrying.

BuildTrack keeps the revision history in Supabase separately from Plaid. Drafts follow the original transaction identifier through sync. Removed entries disappear from the register and replacements with new identifiers require fresh coding. Each draft supports one job and one cost code. Saving never posts expenses or ledger entries.

## Grant register access

Imported bank data is read-only. Owners can save separate coding drafts. Without Plaid configuration no register data is available. Before upgrading, review any previously staged banking grants. **Both grants together expose all configured company feeds**, including merchant descriptions, amounts, bank names, account labels and masked endings. There is no per-account or per-job filtering of access.

1. Apply the permissions migrations through [banking access](../supabase/migrations/20270102010000_banking_access.sql) before deploying the updated Connections service and web build. Set up the provider separately as described below. No new provider credentials are needed for an existing feed.
2. Owners retain access with workspace enrollment and a confirmed account. For anyone else, first review the company-wide impact of [activating record enforcement](business-roles.md#activate-shared-record-enforcement). Staging alone never opens Banking. Admin status alone grants no access.
3. Under **Settings → Team & Members**, verify workspace enrollment. In **Settings → Permissions**, create or edit a business role such as Bank Reader. Select members, grant **banking.accounts / read** and **banking.transactions / read**, then review and approve. The grants can come from different roles. Check **Combined grants** before approving changes. Keep Agent disabled on either grant to prevent chat access. [Restricted hosted chat](business-roles.md#financial-operations-and-other-collections) can read one reviewed page at a time when both grants allow Agent use and the hosted Connections feature is enabled. Transaction details may remain in the conversation.
4. With synthetic sandbox data, verify a reader can search transactions but cannot see feed health. Check a second member without both grants cannot open the direct route. Remove one grant from every contributing role and refresh. The next request must deny access. The open page checks again on focus and every minute. Previously seen or copied information cannot be recalled.

A missing link can indicate disabled Connections, missing Plaid configuration, a stale sign-in or insufficient access. Check the company, migration version, workspace enrollment, enforcement and both grants. The register requires a current first-party session. It does not grant general workspace, Agent, file or personal connector access. Revoking a role does not stop the importer. To disable the register for everyone remove `plaid_environment` from the service settings. Follow Operations below to stop imports separately.

## Browse transactions

Authorized readers and owners can visit `/banking`. Owners can also choose **View transactions** on the Plaid card. Deploy the updated Connections service and the web app together. Existing installations should apply the [account label migration](../supabase/migrations/20270101213000_plaid_labels.sql) and update both the scheduled importer and Connections service. The next successful import fills in the labels for existing transactions without a new bank authorization.

The register loads the current history for configured feeds, newest first. Posted and pending items appear together. A plus sign means money in and a minus sign means money out. Transfers, refunds and card payments are included. A pending date can change when the transaction posts. Removed entries are excluded.

The register adjusts to the space available beside the Agent panel. At narrower widths the date moves above the description and the status moves below the amount. On small screens the account appears below the description.

Search across all pages by description, merchant or amount. Narrow by bank, account, posted or pending status, direction and inclusive dates. The page shows 50 matches at a time. **Clear filters** returns to all activity. **Refresh** rereads the last import from Supabase and resets the filters. Owners can check when the importer ran under **Bank feed status**.

The register and account filter use the official name from Plaid, falling back to the display name. Search by name or the last four digits. When the bank supplies no four-digit mask, only the name appears. Duplicate or unnamed accounts use a numbered label. Only accounts with imported activity appear in the filters. If an account looks empty, check its feed status and compare with the bank statement.

## Prepare Supabase

Follow the [database setup](self-hosting.md#2-create-the-database) to apply the [Plaid migration](../supabase/migrations/20270101210000_plaid.sql) and the [account label migration](../supabase/migrations/20270101213000_plaid_labels.sql) before enabling the connector. It creates three tables in the private `plaid_private` schema. Keep this schema out of the Data API. Transaction amounts use Plaid's sign convention. Pending rows use the provider's provisional date until replaced. Removed rows and inactive account IDs remain available for reconciliation. The company foreign key prevents accidental deletion of a workspace with bank history.

For each company and environment, provision a dedicated PostgreSQL login using an administrative connection. Replace the example UUID everywhere with the company's canonical lowercase UUID. Use `plaid_production_` instead of `plaid_sandbox_` for production. Row-level security checks this exact role name on reads and writes.

```sql
create role "plaid_sandbox_00000000-0000-0000-0000-000000000001" login noinherit nobypassrls;
grant usage on schema plaid_private to "plaid_sandbox_00000000-0000-0000-0000-000000000001";
grant select, insert, update on plaid_private.feeds, plaid_private.accounts, plaid_private.transactions
  to "plaid_sandbox_00000000-0000-0000-0000-000000000001";
```

Set a random password through the interactive psql `\password` prompt for that role. Save the dedicated [Supabase Postgres connection string](https://supabase.com/docs/guides/database/connecting-to-postgres) in a private file on the connector host. Use a direct connection or session pooler and verify TLS with the project's CA certificate. Example direct connection file using libpq syntax:

```text
host=db.PROJECT_REF.supabase.co port=5432 dbname=postgres user=plaid_sandbox_00000000-0000-0000-0000-000000000001 password=PLACEHOLDER sslmode=verify-full sslrootcert=/private/example/project-ca.crt
```

Never use a database administrator, browser key or service-role key for this connection. The importer checks the current database role before calling Plaid. The Settings card uses the connector's existing owner authorization and returns only the aggregate summary.

## Install and test

1. Install the [Connections service](../connectors/README.md#personal-accounts-in-settings) and build the web app with `VITE_CONNECTIONS=1`. Run the importer as that service's OS user with Python 3.12 or newer. Use a dedicated private directory for each workspace. Keep credentials and the database outside all checkouts and public file roots.
2. Register in the [Plaid Dashboard](https://dashboard.plaid.com/). Start in Sandbox. Enable Transactions and use [Plaid Link](https://plaid.com/docs/link/hosted-link/) with the Transactions product and the account holder's consent. For a test connection use [Sandbox test users](https://plaid.com/docs/sandbox/test-credentials/). Exchange the public token server-side via [item/public_token/exchange](https://plaid.com/docs/api/items/#itempublic_tokenexchange). This release expects existing access tokens. It does not host the authorization flow. An existing Item from the same client and environment can be reused.
3. Create `$BUILDTRACK_CONNECTIONS_DIR/plaid` with mode 0700. Use an absolute path. Store the client ID, matching environment secret and each Item access token in separate owner-only files (0600). Use secret storage on encrypted disks. Protect the database connection file the same way. Reinstall connector requirements to include Psycopg.
4. Write `feed.json` in that directory with mode 0600. Use the same company UUID as the service. Each label identifies one stable Plaid Item, which can include several accounts. Use generic labels without account numbers.

```json
{
  "company": "BUILDTRACK_COMPANY_UUID",
  "environment": "sandbox",
  "database_url_file": "/private/example/database",
  "client_id_file": "/private/example/client-id",
  "secret_file": "/private/example/sandbox-secret",
  "items": {"Example Bank": "/private/example/example-bank-token"}
}
```

5. Add `"plaid_environment": "sandbox"` at the top level of the service's existing settings.json. Keep all other settings intact. From the checkout root, run the following checks. The status command reads Supabase without calling Plaid. The second command imports data from Plaid. Repeat it to check that unchanged transactions are counted once.

```sh
umask 077
config="$BUILDTRACK_CONNECTIONS_DIR/plaid/feed.json"
python3 connectors/plaid_feed.py --config "$config" --status
python3 connectors/plaid_feed.py --config "$config"
```

6. Check the card as an owner and confirm it is absent as a member or admin. For synthetic integration tests, set `PLAID_TEST_DSN` to a disposable PostgreSQL server with database and role creation privileges and run `cd connectors && python3 -m unittest test_plaid_feed` from the root. Never use a shared or live server. These tests skip when the variable is absent.

## Operations

Production requires Plaid access, production credentials and Items, both configuration values set to `production`, and `--production` on both commands. The importer stores data and checkpoints in Supabase. A revision check discards a stale batch if a newer import has already committed. Run manually or schedule the same command periodically with a Linux systemd timer or macOS launchd. No schedule or webhook is installed. Synthetic tests run against local PostgreSQL on Linux. Live bank authorization, VPS scheduling and Mac mini operation require installation testing.

Each import reads accounts and [transaction changes](https://plaid.com/docs/api/products/transactions/#transactionssync). Changes and the resume cursor commit together per bank. Repeated IDs update the stored record. Removed transactions remain flagged in storage and disappear from active counts. On failure, check credentials, file permissions, environment, workspace and provider status. Retry from the last committed cursor. The command exits nonzero on import errors. If a bank needs reauthorization, use Plaid update mode for the same Item. A different Item cannot replace one under an existing label.

**Check activity** appears for incomplete history, no postings, an import older than 24 hours or an account without a posting since the UTC date seven days ago. A quiet account can be legitimate. Latest posting is the newest across that bank, and import time reflects the local run. Neither proves the bank supplied every transaction. Verify against statements before using figures for reconciliation.

To stop importing, stop the schedule. Removing the environment setting hides the card. Neither step deletes history or revokes consent. Handle provider revocation, retention and secure disposal separately. Include the private schema and role grants in database recovery tests. Restore with matching workspace, labels and environment. No local database files are imported. A new feed starts from the history available to the authorized Item.

[Connected views](connected-views.md) can summarize posted net outflow. Only owners with job access can use provisional job coding in those charts.
