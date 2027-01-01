# Connect Google Workspace to Agent chat

Workspace is an optional personal connection for reading and optionally editing Drive, Docs, Sheets, Slides, Calendar and saved contacts. Each eligible member connects one Google account. Google sign-in and Gmail are separate. Connecting Workspace does not change Gmail grants. Reads work without a review key.

## Register Google access

1. In [Google Cloud](https://console.cloud.google.com/), enable the Drive, Sheets, Calendar and People APIs. Drive exports provide the text for Docs and Slides. Configure Google Auth Platform branding and audience. For an external test app, add the people running the test. Check [Google’s scope requirements](https://developers.google.com/identity/protocols/oauth2/scopes) before wider use.
2. Create a dedicated **Web application** OAuth client. Register exactly `https://app.yourcompany.com/api/connections/workspace/callback`, substituting the public BuildTrack origin. Keep the secret on the connector host.
3. Configure the scopes below. All are required. Drive access covers readable files across the account, so use a test account for initial verification.

```text
openid
https://www.googleapis.com/auth/userinfo.email
https://www.googleapis.com/auth/drive.readonly
https://www.googleapis.com/auth/calendar.readonly
https://www.googleapis.com/auth/contacts.readonly
```

## Install and grant access

Use the existing [personal connector service](gmail.md#install-the-connector-service) and [proxy routes](gmail.md#route-requests). Skip Gmail registration for a Workspace-only installation. On a Linux VPS, deploy the complete connectors directory, including all workspace modules, including workspace_edits.py, workspace_file_edits.py and workspace_people_edits.py and the upstream license notice. Keep the existing private encryption key. The hosted Agent needs Linux isolation. A Linux VM on a Mac mini is untested.

Merge this example into the private settings file, preserving existing roles, providers and member overrides. The example initially allows only owners.

```json
{
  "origin": "https://app.yourcompany.com",
  "company": "BUILDTRACK_COMPANY_UUID",
  "key": "SUPABASE_PUBLISHABLE_KEY",
  "workspace": {
    "client_id": "GOOGLE_WORKSPACE_WEB_CLIENT_ID",
    "client_secret": "GOOGLE_WORKSPACE_WEB_CLIENT_SECRET"
  },
  "roles": {"owner": ["workspace"]},
  "members": {}
}
```

Set `VITE_CONNECTIONS=1` in the web build and `BUILDTRACK_CONNECTIONS=1` in the hosted Agent environment. Rebuild the web client and restart the connector and hosted Agent when idle. Owners and admins can grant access under **Settings → Connections → Team Connector Permissions**. Each user must also authorize Google.

## Enable reviewed edits

Enable the Docs and Slides APIs in addition to the four read APIs. Keep the original read scopes registered. Add the following permissions to the same Workspace OAuth client’s project before enabling reviews.

```text
https://www.googleapis.com/auth/drive
https://www.googleapis.com/auth/calendar.events
https://www.googleapis.com/auth/contacts
```

Editing requests these scopes plus `openid`, `userinfo.email` and `calendar.readonly`. The Drive permission covers existing editable files across the account. The Agent offers only the [listed operations](guide.md#edit-google-workspace), with no delete, sharing or invitation tools.

Configure the [shared supervisor review key](gmail.md#enable-proposal-email) in both services. The existing variable name `BUILDTRACK_GMAIL_REVIEW_KEY` applies to both providers. No Gmail authorization or proposal PDF setup is required for Workspace. Deploy the connector, Agent and web app together. **Connect** requests read and edit access together when the review key is configured, and read access alone otherwise. Existing read-only grants stay unchanged until the member chooses **Manage → Update permissions** and approves Google’s request. If that option is missing, check the key and whether the account is paused or already has editing access.

In **Automatic**, routine [file changes and new guest-free events](guide.md#edit-google-workspace) run without a card. Update the connector before the Agent so the supervisor can recognize private folders. Unknown destinations require review. No additional OAuth scopes are needed for existing editing grants.

The connector rebuilds the preview immediately before writing and checks the account, input and version. Docs, Slides, Calendar and Contacts also check revisions at Google. Drive moves, renames and Sheets writes can race with another editor between the last check and the write. Avoid concurrent changes to the same cells. To disable an individual grant, disconnect Workspace or remove that member’s access.

## Verify and troubleshoot

Follow the [chat instructions](guide.md#use-google-workspace-in-agent-chat) with a sample spreadsheet and calendar entry. Confirm the account shown in Settings, check the returned values and pause Workspace. In a fresh chat, confirm the tools are unavailable. Existing chat excerpts remain visible. Resume to restore access.

If the connection is missing, check role grants, server settings and both flags. For a redirect error, compare the callback path and origin with the OAuth client. If a read fails, check that the API is enabled and the account can open the item in Google. Use **Change account** to sign in again with all permissions. To remove access, disconnect the account, remove grants and revoke Google consent separately.
