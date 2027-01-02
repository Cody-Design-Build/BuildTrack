# Optional connectors

This directory contains two independent Python services. The web build and Agent do not install Python or start either service. Use Python 3.12 or newer. From this directory run

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python -m unittest
```

Use separate unprivileged operating system accounts. Keep state outside the checkout with directories set to 0700 and files to 0600. Disable request body and callback URL logging. Never log authorization headers, provider responses or payroll data. A provider grant is not authorization to send money or submit payroll.

## Personal accounts in Settings

Run one instance of `uvicorn personal:app --host 127.0.0.1 --port 18473 --no-access-log --lifespan off`. Route only the exact /api/connections path and its subpaths from the BuildTrack HTTPS origin. The process uses in-memory per-user locks. Do not run multiple replicas against the same files.

Set BUILDTRACK_CONNECTIONS_DIR to a private absolute directory. It contains settings.json and a Fernet key named key. On first install only, create the directory, then generate the key without printing or overwriting it.

```sh
umask 077
python -c 'from paths import PERSONAL_DIR; from cryptography.fernet import Fernet; (PERSONAL_DIR / "key").open("xb").write(Fernet.generate_key())'
```

Start with this settings.json after replacing the installation placeholders. It configures no provider and grants nobody access.

```json
{
  "origin": "https://app.example.org",
  "key": "SUPABASE_PUBLISHABLE_KEY",
  "company": "BUILDTRACK_COMPANY_UUID",
  "companies": {},
  "roles": {},
  "members": {}
}
```

The trusted origin serves the app and proxies Supabase Auth and REST. Use a publishable key only. Each request checks the authenticated user, company membership and workspace_access or the [restricted personal connection grant](../docs/business-roles.md#hosted-chat-and-personal-connections). A role entry such as `"member": ["truss"]` grants every eligible member access. An explicit user boolean overrides the role. Empty maps grant nothing. Grant changes apply on the next request. Disconnect removes local credentials and pending login state. Revoke upstream consent separately if required.

Build the web app with VITE_CONNECTIONS=1 to show Settings → Connections.

**Optional Truss setup.** Set `companies.truss` to your Truss company UID and `members.BUILDTRACK_USER_UUID.truss` to `true`, replacing the user placeholder with the intended member UUID. Connect in the same browser tab. The callback uses single-use state and PKCE. Truss must accept the installation's public client metadata URL and HTTPS callback. The service checks the provider company before storing encrypted credentials and again when using them. Back up the key and encrypted files securely. Losing the key requires reconnecting.

The personal MCP route /api/connections/mcp exposes reviewed Truss tools except wallet creation, subject to the provider's grants. Set BUILDTRACK_CONNECTIONS=1 on the hosted Agent and VITE_CONNECTIONS=1 when building the app. Agent uses /api/connections/reads for approved reads and requires a separate review for each call through /api/connections/mcp. My connections in chat uses the same personal sign-in and disconnect controls as Settings. The supervisor authenticates requests using the worker's current user session. Worker requests cannot set the endpoint or credential. Results can enter private conversation history. The public BuildTrack /mcp endpoint does not inherit these connections.

For a complete Gmail example including the proxy and service configuration, follow [Connect Gmail on a self-hosted installation](../docs/gmail.md).

### Provider setup

Owners and admins with workspace access manage role defaults and member overrides in Settings → Connections. Changes atomically replace the private settings.json file. Keep this file writable only by the service user. Configure the providers before granting access. Each member can connect one account per provider. Pause blocks tool use without deleting credentials. Removing an admin grant blocks access but preserves the connection so its owner can still disconnect.

Provider examples for settings.json. Merge only the entries for the providers you choose. Preserve existing grants. The Gusto example grants the mapped owner access.

```json
{
  "companies": {"truss": "TRUSS_COMPANY_UID", "gusto": "GUSTO_COMPANY_UUID"},
  "members": {"BUILDTRACK_OWNER_UUID": {"gusto": true}},
  "dropbox": {"client_id": "DROPBOX_APP_KEY", "client_secret": "DROPBOX_APP_SECRET"},
  "gmail": {"client_id": "GOOGLE_WEB_CLIENT_ID", "client_secret": "GOOGLE_WEB_CLIENT_SECRET"},
  "gusto": {
    "client_id": "GUSTO_CLIENT_ID", "client_secret": "GUSTO_CLIENT_SECRET",
    "admins": {"BUILDTRACK_OWNER_UUID": "GUSTO_ADMIN_UUID"}
  }
}
```

- [Google Workspace](../docs/google-workspace.md) uses its own OAuth client with default read access and optional edits governed by the Agent permission mode. Deploy all workspace_*.py modules with personal.py even if the provider is disabled.
- [Personal Dropbox](../docs/files.md#optional-dropbox-setup) supports folder listings and file metadata only.
- Gmail uses a Google web OAuth client and the Gmail API. Enable the API, configure the consent audience, and register the exact HTTPS origin plus /api/connections/gmail/callback. The connector requests `gmail.readonly` by default or `gmail.modify` when the [review key](../docs/gmail.md#enable-proposal-email) is configured. Reconnect to expand an existing grant. Only the hosted supervisor can invoke changes. Automatic can save drafts directly. Delivery still requires a decision. Search, message, thread, draft and label reads remain available separately.

Drive query quoting, spreadsheet column conversion, Gmail body extraction and reply handling adapt [Google Workspace MCP at aa6c74e](https://github.com/taylorwilsdon/google_workspace_mcp/tree/aa6c74e62c352e1cddb4f3d1c11a09a22f3900ad). Retain the [MIT notice](LICENSE.google-workspace-mcp) when distributing these files. BuildTrack supplies authorization, connection isolation, approvals and direct Gmail API calls. No additional server or upstream account is required.

### Gusto for one workspace owner

1. Register a confidential Gusto MCP client with `client_secret_post`, PKCE and the exact redirect URI `https://app.example.org/api/connections/gusto/callback` on your HTTPS origin. Keep the client secret on the connector server. Merge the example entries above into the private settings file, preserving other member grants.
2. Map exactly one BuildTrack owner UUID to that person's Gusto company administrator UUID in `gusto.admins`. Set `companies.gusto` to the matching company UUID. Enable access with the explicit member grant shown above or have the mapped owner choose **Allow** under **Team Connector Permissions → Gusto**. Role defaults never grant Gusto access. Remove any obsolete mappings before upgrading.
3. For Agent access, configure the same private [supervisor review key](../docs/gmail.md#enable-proposal-email) in both services. Keep it out of browser builds. Deploy the connector, hosted Agent and web app together. On Linux restart the affected services using your service manager. On a Mac mini restart the corresponding launch agents. The Mac mini path is untested.
4. Follow [Connect Gusto](../docs/guide.md#connect-gusto) in the owner's account. Gusto must grant `companies:read` and `pay_schedules:read`. The service accepts additional permissions for the verified owner, including write access. Check the consent screen carefully. Settings manages the connection. The hosted supervisor uses the isolated `gusto` source and `/api/connections/gusto` route for reviewed tools. Each invocation needs a new approval. Keep Gusto out of the general reads and provider catalogs. The private gateway below uses separate credentials.

Verify with a schedule read in Agent chat. The personal connector strips only Gusto’s display annotation `loadingMessage` before comparing tool metadata with the reviewed fingerprints. Other changes still block the affected tool. Decline an Agent request and confirm it stops. Check that another workspace user, including an admin, cannot connect, discover or invoke Gusto tools. Verify that pausing or denying the owner's connection blocks further calls. Never submit payroll as a test.

If connection fails, reload to check the saved status. Search the personal connector service logs for `gusto_connect`. Check client registration for exchange errors, the required reads for missing permissions, and the configured identifiers for admin or company errors. A dash means no direct HTTP status was available. For missing Agent tools, check the supervisor key and reviewed schema fingerprints. Keep access logging disabled and never share callback URLs.

## Private gateway

Run `python gateway.py` on loopback port 18472 under the owner account. Do not proxy this service publicly. Install the Codex CLI for that account and configure its Truss MCP login separately. Gusto uses the hosted MCP through a temporary CLI configuration. Authorize the same CLI account with `codex mcp login gusto --no-browser -c 'mcp_servers.gusto.url="https://mcp.api.gusto.com"'`. Keep the callback private. Gusto requires a private gusto.json with the expected company and administrator UUIDs in company and owner. An optional name adds a company-name check.

BUILDTRACK_CONNECTOR_CONFIG selects the private configuration directory. BUILDTRACK_CONNECTOR_STATE holds discovery inventories and memo reviews. Run `python client.py desktop truss` to create or rotate a restricted credential. Use `python bridge.py desktop` as the local stdio command. The client registry is clients.json. Only an entry with role owner and a name matching BUILDTRACK_OWNER_CLIENT can use full reviewed operations. This can include direct payroll and payment writes. The gateway does not require a separate confirmation for them. Never share that account or key. Rotation removes the role. Delete both the registry entry and its token file to revoke a client.

The optional /employee/mcp route is separate from personal connections. It defaults off without employees.json. It can project a configured worker's hours balances or assigned schedule using administrator access. Leave it disabled for owner-only Gusto. It requires an HTTPS Supabase url, publishable_key, company, enabled flag, roles and members. Each enabled member needs an employee or project_manager role and an assigned worker or schedule UUID. Only my_pto_balances and my_pay_schedule are supported. Per-member deny lists subtract permissions.

## Review and upgrades

The provider policy files hold hashes of public tool definitions and restricted input fields. New or changed definitions are unavailable until reviewed. The owner registry can still use reviewed tools marked blocked for restricted callers. Remove a policy entry to block it everywhere. The optional memo proposal helper stages a private note for 15 minutes. The owner can inspect and approve it interactively with `python review.py PROPOSAL_ID`. Read back uncertain outcomes before retrying.

For an existing installation, point the three directory settings at existing storage, retain the same origin, key, client name and CLI account, and preserve the previous release for rollback. Never run client provisioning or key generation during an upgrade. Run tests before switching service paths. With both owner providers configured, `python smoke.py --owner` checks live discovery and performs schedule and company reads only. Test a personal sign-in, role revocation and disconnect before retiring the previous service. Roll back by restoring the old executables and environment. No database migration is required.

## Company bank feeds

See [Plaid bank feeds](../docs/plaid.md) for the optional Supabase transaction importer, owner-only status card and Banking register. Deploy the updated Connections service alongside the web app. Apply the Plaid and [banking access migrations](../docs/plaid.md#grant-register-access) and update the scheduled importer before refreshing account names.

The register sends the signed-in member’s bearer token to `POST /api/connections` with `{"action":"banking","company":"BUILDTRACK_COMPANY_UUID"}`. Every page checks the caller through `public.banking_access` with the caller's bearer token and the publishable key. Owners and authorized readers get `access` of `owner` or `reader`. Use action `banking_access` to check eligibility without fetching transactions. Never accept a role supplied by the browser. This endpoint is independent of personal connector grants. Pass the returned `next` string as `cursor` until it is null. Each page contains up to 250 current transactions from configured feeds, newest first. Positive amounts follow Plaid's money-out convention. Account labels include the bank-supplied name and four-digit mask when available. Keep response bodies out of logs and caches. A 403 indicates access was denied. For a 503, check the Plaid environment, feed configuration and database connection.
