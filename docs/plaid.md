# Plaid bank feeds

**Settings → Connections → Plaid bank feeds** shows company feed health to workspace owners. The card appears only on installations configured below. It shows the environment, bank labels, account and transaction counts, last successful import and latest posting date. Reload Settings to see the most recent run.

A bank connection belongs to the company. It stays out of My Connections, team grants and Agent chat. No one can authorize a bank, inspect individual transactions or move money from this card. The importer keeps bank records separate from bills, payments, job costs and the general ledger. No accounting entries are created.

## Install and test

1. Install the [Connections service](../connectors/README.md#personal-accounts-in-settings) and build the web app with `VITE_CONNECTIONS=1`. Run the importer as that service's OS user with Python 3.12 or newer. Use a dedicated private directory for each workspace. Keep credentials and the database outside all checkouts and public file roots.
2. Register in the [Plaid Dashboard](https://dashboard.plaid.com/). Start in Sandbox. Enable Transactions and use [Plaid Link](https://plaid.com/docs/link/hosted-link/) with the Transactions product and the account holder's consent. For a test connection use [Sandbox test users](https://plaid.com/docs/sandbox/test-credentials/). Exchange the public token server-side via [item/public_token/exchange](https://plaid.com/docs/api/items/#itempublic_tokenexchange). This release expects existing access tokens. It does not host the authorization flow. An existing Item from the same client and environment can be reused.
3. Create `$BUILDTRACK_CONNECTIONS_DIR/plaid` with mode 0700. Use an absolute path. Store the client ID, matching environment secret and each Item access token in separate owner-only files (0600). Use secret storage on encrypted disks. The SQLite database contains sensitive transaction details in plaintext. Restrict and encrypt backups too.
4. Write `feed.json` in that directory with mode 0600. Use the same company UUID as the service. Each label identifies one stable Plaid Item, which can include several accounts. Use generic labels without account numbers.

```json
{
  "company": "BUILDTRACK_COMPANY_UUID",
  "environment": "sandbox",
  "client_id_file": "/private/example/client-id",
  "secret_file": "/private/example/sandbox-secret",
  "items": {"Example Bank": "/private/example/example-bank-token"}
}
```

5. Add `"plaid_environment": "sandbox"` at the top level of the service's existing settings.json. Keep all other settings intact. From the checkout root, run the following checks. The status command makes no network requests. The second command imports data from Plaid. Repeat it to check that unchanged transactions are counted once.

```sh
umask 077
config="$BUILDTRACK_CONNECTIONS_DIR/plaid/feed.json"
python3 connectors/plaid_feed.py --config "$config" --status
python3 connectors/plaid_feed.py --config "$config"
```

6. Check the card as an owner and confirm it is absent as a member or admin. For an offline test with entirely synthetic data, run `cd connectors && python3 -m unittest test_plaid_feed` from the root.

## Operations

Production requires Plaid access, production credentials and Items, both configuration values set to `production`, and `--production` on both commands. The importer writes `plaid-production.sqlite3` or `plaid-sandbox.sqlite3` beside feed.json. Keep one writer per workspace. Run manually or schedule the same command periodically with a Linux systemd timer or macOS launchd. No schedule or webhook is installed. The offline tests run on Linux. Live bank authorization, VPS scheduling and Mac mini operation require installation testing.

Each import reads accounts and [transaction changes](https://plaid.com/docs/api/products/transactions/#transactionssync). Changes and the resume cursor commit together per bank. Repeated IDs update the stored record. Removed transactions remain flagged in storage and disappear from active counts. On failure, check credentials, file permissions, environment, workspace and provider status. Retry from the last committed cursor. The command exits nonzero on import errors. If a bank needs reauthorization, use Plaid update mode for the same Item. A different Item cannot replace one under an existing label.

**Check activity** appears for incomplete history, no postings, an import older than 24 hours or an account without a posting since the UTC date seven days ago. A quiet account can be legitimate. Latest posting is the newest across that bank, and import time reflects the local run. Neither proves the bank supplied every transaction. Verify against statements before using figures for reconciliation.

To stop importing, stop the schedule. Removing the environment setting hides the card. Neither step deletes history or revokes consent. Handle provider revocation, retention and secure disposal separately. Back up the database with SQLite's backup API or with the writer stopped, and restore it with the matching workspace, labels and environment.
