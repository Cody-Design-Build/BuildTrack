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

Example settings.json with placeholders

```json
{
  "origin": "https://app.example.org",
  "key": "SUPABASE_PUBLISHABLE_KEY",
  "company": "BUILDTRACK_COMPANY_UUID",
  "companies": {"truss": "TRUSS_COMPANY_UID"},
  "roles": {},
  "members": {"BUILDTRACK_USER_UUID": {"truss": true}}
}
```

The trusted origin serves the app and proxies Supabase Auth and REST. Use a publishable key only. Each request checks the authenticated user, company membership and workspace_access. A role entry such as `"member": ["truss"]` grants every eligible member access. An explicit user boolean overrides the role. Empty maps grant nothing. Grant changes apply on the next request. Disconnect removes local credentials and pending login state. Revoke upstream consent separately if required.

Build the web app with VITE_CONNECTIONS=1 to show Settings → Connections. Connect in the same browser tab. The callback uses single-use state and PKCE. Truss must accept the installation's public client metadata URL and HTTPS callback. The service checks the provider company before storing encrypted credentials and again when using them. Back up the key and encrypted files securely. Losing the key requires reconnecting.

The personal MCP route /api/connections/mcp exposes reviewed Truss tools except wallet creation, subject to the provider's grants. Set BUILDTRACK_CONNECTIONS=1 on the hosted Agent and VITE_CONNECTIONS=1 when building the app. Agent uses /api/connections/reads for approved reads and requires a separate review for each call through /api/connections/mcp. My connections in chat uses the same personal sign-in and disconnect controls as Settings. The supervisor authenticates requests using the worker's current user session. Worker requests cannot set the endpoint or credential. Results can enter private conversation history. Gusto does not participate in personal sign-in.

## Private gateway

Run `python gateway.py` on loopback port 18472 under the owner account. Do not proxy this service publicly. Install the Codex CLI for that account and configure its Truss MCP login separately. Gusto uses the hosted MCP through a temporary CLI configuration. Authorize the same CLI account with `codex mcp login gusto --no-browser -c 'mcp_servers.gusto.url="https://mcp.api.gusto.com"'`. Keep the callback private. Gusto requires a private gusto.json with the expected company and administrator UUIDs in company and owner. An optional name adds a company-name check.

BUILDTRACK_CONNECTOR_CONFIG selects the private configuration directory. BUILDTRACK_CONNECTOR_STATE holds discovery inventories and memo reviews. Run `python client.py desktop truss` to create or rotate a restricted credential. Use `python bridge.py desktop` as the local stdio command. The client registry is clients.json. Only an entry with role owner and a name matching BUILDTRACK_OWNER_CLIENT can use full reviewed operations. This can include direct payroll and payment writes. The gateway does not require a separate confirmation for them. Never share that account or key. Rotation removes the role. Delete both the registry entry and its token file to revoke a client.

The optional /employee/mcp route is separate from personal connections. It defaults off without employees.json. It can project a configured worker's hours balances or assigned schedule using administrator access. Leave it disabled for owner-only Gusto. It requires an HTTPS Supabase url, publishable_key, company, enabled flag, roles and members. Each enabled member needs an employee or project_manager role and an assigned worker or schedule UUID. Only my_pto_balances and my_pay_schedule are supported. Per-member deny lists subtract permissions.

## Review and upgrades

The provider policy files hold hashes of public tool definitions and restricted input fields. New or changed definitions are unavailable until reviewed. The owner registry can still use reviewed tools marked blocked for restricted callers. Remove a policy entry to block it everywhere. The optional memo proposal helper stages a private note for 15 minutes. The owner can inspect and approve it interactively with `python review.py PROPOSAL_ID`. Read back uncertain outcomes before retrying.

For an existing installation, point the three directory settings at existing storage, retain the same origin, key, client name and CLI account, and preserve the previous release for rollback. Never run client provisioning or key generation during an upgrade. Run tests before switching service paths. With both owner providers configured, `python smoke.py --owner` checks live discovery and performs schedule and company reads only. Test a personal sign-in, role revocation and disconnect before retiring the previous service. Roll back by restoring the old executables and environment. No database migration is required.
