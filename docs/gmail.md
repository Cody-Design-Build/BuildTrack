# Connect Gmail on a self-hosted installation

Each eligible user can connect one mailbox to the hosted Agent. The Agent can [read threads, draft and reply, organize messages](guide.md#use-gmail-in-agent-chat) and [email a proposal PDF](guide.md#email-a-proposal-with-gmail). Automatic saves requested drafts directly. Ask first reviews draft creation. Both modes require approval to send. The Agent cannot download attachments from incoming messages. Mail excerpts can remain in private conversation history.

Start with a working [shared installation](self-hosting.md), a confirmed company owner with workspace access and the [hosted Linux Agent](../agent/README.md). The browser demo alone cannot connect mailboxes. Google sign-in for BuildTrack and Gmail authorization are separate.

**Hosts.** The example uses the [Linux VPS layout](vps.md), Python 3.12 or newer with venv support, systemd, Caddy and nano. The hosted Agent uses Linux isolation tools. For a Mac mini, a Linux VM with a reachable HTTPS origin is a possible starting point. Run the Linux services inside the VM and check CPU architecture and sandbox support first. The Mac mini path is untested. These systemd commands do not run directly on macOS.

## Register the installation once

1. In your own [Google Cloud project](https://console.cloud.google.com/), enable the Gmail API. Configure Google Auth Platform branding, audience and data access. Use an internal audience only if everyone belongs to the same eligible Workspace organization. For external testing, add the intended test accounts. Review Google's [restricted scope requirements](https://developers.google.com/workspace/gmail/api/auth/scopes) before wider rollout.
2. For read-only installations add `https://www.googleapis.com/auth/gmail.readonly`. For reviewed writes add `https://www.googleapis.com/auth/gmail.modify`, which covers reads, drafts, sending and message changes. Keep existing scopes registered during migration. Under **Clients → Create client**, select **Web application**. A desktop client with a localhost callback won't work here.
3. Register exactly `https://app.yourcompany.com/api/connections/gmail/callback`, replacing the hostname with your public app hostname. Keep the path and omit a trailing slash. Use the app origin even when the Agent runs on another domain.
4. Save the client ID and secret in the private service settings below. Never put them in the repository, chat, browser build or a shared folder. Protect any downloaded JSON as a secret.

## Install the connector service

Run once on the Linux host. Keep the service account separate from the API account. The checkout must be readable by the service user.

```sh
cd /srv/buildtrack/connectors
sudo useradd --system --user-group --create-home --shell /usr/sbin/nologin bt-connect
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m unittest
sudo install -d -m 700 -o bt-connect -g bt-connect /var/lib/bt-connections
sudo -u bt-connect .venv/bin/python -c 'from cryptography.fernet import Fernet; import os; os.umask(0o077); open("/var/lib/bt-connections/key","xb").write(Fernet.generate_key())'
sudo -u bt-connect sh -c 'umask 077; touch /var/lib/bt-connections/settings.json'
sudo -u bt-connect nano /var/lib/bt-connections/settings.json
```

Use your preferred editor if nano is unavailable. For an existing installation, keep the encryption key and merge the Gmail entry into the current settings. Preserve other providers and access rules. Back up the private directory securely before changes.

```json
{
  "origin": "https://app.yourcompany.com",
  "company": "BUILDTRACK_COMPANY_UUID",
  "key": "SUPABASE_PUBLISHABLE_KEY",
  "gmail": {
    "client_id": "GOOGLE_WEB_CLIENT_ID",
    "client_secret": "GOOGLE_WEB_CLIENT_SECRET"
  },
  "roles": {"owner": ["gmail"]},
  "members": {}
}
```

The company UUID is the company membership's `company_id`. The JSON field `key` is the Supabase publishable key. The **file** named `key` encrypts personal credentials. Keep files at mode 0600. This example initially allows owners only. The service needs write access to the directory to save tokens and admin changes.

Save the following as `/etc/systemd/system/bt-connections.service`. Run one instance per installation.

```ini
[Unit]
Description=BuildTrack personal connections
After=network.target

[Service]
User=bt-connect
WorkingDirectory=/srv/buildtrack/connectors
Environment=BUILDTRACK_CONNECTIONS_DIR=/var/lib/bt-connections
ExecStart=/srv/buildtrack/connectors/.venv/bin/python -m uvicorn personal:app --host 127.0.0.1 --port 18473 --no-access-log --lifespan off
UMask=0077
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now bt-connections
```

## Route requests

In the VPS guide's Caddy site block, insert these handlers **before** the existing `@api` matcher. Exclude the connector paths from the general API handler by replacing its `@api path ...` line with the matcher block below. Keep the existing `handle @api` and static fallback. If your app origin already serves Supabase Auth and REST, omit the Supabase handler. Otherwise substitute your actual Supabase hostname in both places. Preserve the request paths and authorization headers. Disable callback query, request body and sensitive header logging (including `X-BuildTrack-Gmail-Review`) throughout the proxy chain.

```caddyfile
@connections path /api/connections /api/connections/*
handle @connections {
    reverse_proxy 127.0.0.1:18473
}
@membership path /auth/v1/user /rest/v1/company_members /rest/v1/rpc/workspace_access /rest/v1/rpc/restricted_workspace_access
handle @membership {
    reverse_proxy https://YOUR_PROJECT_REF.supabase.co {
        header_up Host YOUR_PROJECT_REF.supabase.co
    }
}
@api {
    path /api/* /mcp /.well-known/oauth-protected-resource /.well-known/oauth-protected-resource/*
    not path /api/connections /api/connections/*
}
```

Validate and reload Caddy as shown in the [VPS guide](vps.md#serve-the-app-over-https). Add `VITE_CONNECTIONS=1` to the **web build** environment, retain `VITE_WORKSPACE_URL` and rebuild the app. Set `BUILDTRACK_CONNECTIONS=1` in the **hosted Agent** service environment and restart that service when idle. Neither flag contains a secret.

## Enable proposal email

The same review key enables general Gmail drafts, replies and message changes. PDF generation is only required for proposals.

Verify [server PDF generation](self-hosting.md#pdfs) with **Download PDF** on a sample proposal. Configure the same private `BUILDTRACK_GMAIL_REVIEW_KEY` in the hosted Agent and personal connector services. This identifies requests from the trusted supervisor. The supervisor checks the member’s approval. Keep this secret separate from the credential encryption key. Never include it in browser variables, chat or Git.

On Linux, create a root-only environment file once on the service host. If the services run on different hosts, securely provision the same value on both.

```sh
sudo sh -ec 'umask 077; set -C; key=$(openssl rand -hex 32); printf "BUILDTRACK_GMAIL_REVIEW_KEY=%s\n" "$key" > /etc/buildtrack-gmail.env'
```

Use `sudo systemctl edit bt-connections` and repeat for the hosted Agent unit. Add this to each override.

```ini
[Service]
EnvironmentFile=/etc/buildtrack-gmail.env
```

Reload systemd and restart both services when idle. Without the key, the connector requests read-only Gmail access and the Agent cannot email proposals. Check that the hosted Agent’s `BUILDTRACK_SUPABASE_URL` matches the origin of signed storage links for the proposal PDF. If approvals fail, check that the two services load the same key. If a proxy rejects a draft with HTTP 413, check its body limit on the connector route. An 8 MiB PDF takes about 11 MiB after base64 encoding. Allow 12 MiB for the encoded file and message.

## Upgrade an existing connection

Add the modify scope to the Google project and update the connector, hosted Agent and web build together. Include `gmail_reads.py`, `gmail_modify.py` and `LICENSE.google-workspace-mcp` with the other connector files. Existing read and compose grants continue to work for their original permissions. [Configure the review key](#enable-proposal-email). Existing read-only grants do not acquire send permission automatically. Each member should choose **Settings → Connections → My Connections → Update permissions** beside Gmail, select the same mailbox and grant the requested mailbox access. If search works but drafting fails, check the Google consent screen and sign in again. Keep the existing encryption key.

## Verify and troubleshoot

1. Run `curl -sS -D - -o /dev/null 'https://app.yourcompany.com/api/connections/gmail/callback?state=probe'`. Expect HTTP 303 to your app's Settings page. This checks routing only. HTML with status 200 usually means the browser fallback caught the request.
2. Sign in as an eligible owner. Open **Settings → Connections → My Connections → Connect** beside Gmail. Choose a test mailbox and return in the same tab. Verify the displayed address. For a redirect mismatch, compare the exact scheme, hostname, path and trailing slash with the Google client.
3. Ask the Agent to find a known sample message by subject and read it. If the page is missing, check the web build flag. If listing connections fails, check the Supabase routes, company UUID and workspace access. If chat lacks the tools, check the Agent flag and restart.
4. Ask the Agent to archive the sample message. Check its sender, subject and action, then decline and verify it remains in the inbox. If the tool is missing, check the review key and choose **Update permissions** if offered.
5. Select **Ask first**. Use a sample job with a test mailbox as the only customer contact. Follow the [proposal email steps](guide.md#email-a-proposal-with-gmail) and approve draft creation. Verify the recipient, text and PDF in Gmail Drafts. **Decline** the separate send request and check that the message remains in Drafts and is absent from Sent.
6. In **Team Connector Permissions**, expand Gmail and enable another role or member. After they connect, reload and verify their status changes to **Connected**. Each person must authorize their own mailbox. Verify a second user cannot find the first user's private sample. An individual denial overrides a role grant. Test pause and disconnect.

To disable access, remove the grants and check individual overrides. Disconnect removes local credentials. Revoke Google consent separately if required. To roll back the service, restore the previous build and matching configuration, retaining the original encryption key. See the [connector reference](../connectors/README.md) for other providers.

## Job correspondence in hosted Agent

Deploy the current connector and hosted Agent together. Existing Gmail read permissions support lookup. The existing reviewed send setup is required to associate new proposals automatically. No new OAuth scopes, webhook, scheduled task or shared database migration is needed. Standalone, delegated and offline sessions lack the job lookup tool.

The supervisor creates `$BUILDTRACK_TEAM/job-mail.sqlite`. Protect it and its sidecars like the other team databases and back it up with the service stopped. Each link holds the company, member, connection, job, proposal and Gmail thread IDs. This index contains no message text. Disconnecting or switching mailboxes makes old links inaccessible through the tool. Old rows stay on disk. Permissions and record visibility are checked on lookup.

For a read-only check, choose a sample job with existing mail, then ask “What did the customer request for this job? Cite the subject and date.” Verify the result against Gmail. To check persistence, use a proposal already delivered through the updated integration and repeat the lookup in a fresh conversation. A draft alone should never create a link. If send succeeds but indexing fails, search Sent manually and do not resend. If lookup is missing, check the member's Gmail connection, connector version and Agent settings. Reconnect legacy accounts that lack a connection identifier.

The hosted Linux service is the target. Tests simulate Gmail and the signed-in member. Live Google delivery and Mac mini hosting have not been tested for this feature.
