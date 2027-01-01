# Run BuildTrack for your team


Run `npm run dev` to try BuildTrack with sample data in one browser. For a shared installation, use your own Supabase project and choose either a [Linux VPS](vps.md) or [Vercel](https://vercel.com). Follow the same database and invitation steps for either host. You'll need GitHub access, Node.js 26.14 or newer, npm and access to your domain's DNS. Google Workspace admin access is only needed for Google sign-in.

[Start with no connections](authorization.md#start-with-no-connections). Choose each integration separately after verifying the base installation.

## 1. Fork the repo

Fork [Cody-Design-Build/BuildTrack](https://github.com/Cody-Design-Build/BuildTrack) to your own GitHub account or organisation, and clone it.

```
git clone https://github.com/<you>/BuildTrack && cd BuildTrack
npm install
```

## 2. Create the database

1. Create a Supabase project (any region near you) and note its **project ref** (the random ID in its address) and database password.
2. Install the [Supabase CLI](https://supabase.com/docs/guides/cli), then:
   ```
   supabase login
   supabase link --project-ref <your-project-ref>
   supabase db push
   ```
   This installs the database schema, membership rules, history and storage policies.

## 3. Make it invite-only, and invite your first owner

BuildTrack is invite-only: nobody can create an account without an invite for their email address. An invite works once and expires after 7 days.

1. In Supabase, **Authentication → Hooks**, add two hooks, each as a *Postgres function* in the `public` schema:
   - **Before User Created** → `hook_before_user_created` (refuses accounts without a valid invite)
   - **Customize Access Token** → `hook_custom_access_token` (limits password sign-in to confirmed members and valid invitees)
2. Invite yourself as the first owner:
   ```
   npm run invite:owner -- you@yourcompany.com "Your Company Name"
   ```
   This runs against the project you linked in step 2; the Supabase CLI asks you to confirm.

Once you've signed in (step 6), invite the rest of your team from **Settings → Members**: owners and admins add an email address and a role, and BuildTrack writes the invite for you to send. `npm run company:list` shows your company, its owners and any open invites.

## 4. Turn on Google sign-in for your staff (optional)

Everyone can sign in with a 6-digit code emailed to them, so you can skip this. If your company uses Google Workspace, it lets your staff sign in with their company Google account instead.

1. In [Google Cloud Console](https://console.cloud.google.com), create a project for BuildTrack under your organisation.
2. **Google Auth Platform → Get started**: app name BuildTrack, audience **Internal** (only your company's Google accounts; everyone else uses an emailed code).
3. **Clients → Create client → Web application.** Authorised redirect URI:
   `https://<your-project-ref>.supabase.co/auth/v1/callback`
4. In Supabase, **Authentication → Sign In / Providers → Google**: enable it and paste the client ID and secret.

## 5. Choose a host

**Linux VPS.** Follow the [VPS deployment guide](vps.md) to build the app, run the API and configure HTTPS. Then continue with step 6.

**Vercel.** Follow these steps for managed hosting.

1. In Vercel, **Add New → Project**, import your fork. The settings are picked up from `vercel.json`.
2. Under **Settings → Environment Variables**, add these for **Production** only (previews then run on sample data and never touch your live data):

   | Name | Value |
   |---|---|
   | `VITE_SUPABASE_URL` | `https://<your-project-ref>.supabase.co` |
   | `VITE_SUPABASE_PUBLISHABLE_KEY` | Supabase → Project Settings → API Keys → publishable key |
   | `VITE_TEAM_DOMAIN` | `yourcompany.com`. Optional: shows a “Continue with Google (@yourcompany.com)” button for your staff (step 4). Without it, everyone signs in with an emailed code. Who actually gets in is decided by invites (step 3). |

3. Deploy, and add your own domain if you like (e.g. `app.yourcompany.com`).
4. In Supabase, **Authentication → URL Configuration**: set the Site URL to your app's address and add it to the redirect URLs as `https://app.yourcompany.com/**`.

See [custom collection setup and recovery](custom-collections.md#set-up-a-shared-installation) before storing custom records.

## 6. First sign-in

Before adding people who need limited access, follow [business role setup](business-roles.md). Record enforcement requires a separate company activation after migration and client upgrades.

Open your app and sign in with the address you invited in step 3, by Google or with a 6-digit code emailed to you. You're the owner, and you stay signed in on that device. Your company starts on the sample data, so you can find your way around; replace it with your own jobs, people and cost codes as you go. Every change saves automatically and shows up on teammates' screens live.

### Email for sign-in codes

Supabase's built-in email only reaches people on your Supabase team, a few emails an hour. That's enough for you to sign in once, but not for inviting anyone else. Set up your own sender before inviting your team. [Resend](https://resend.com)'s free plan (100 emails a day) is plenty:

1. In Resend, **Domains → Add domain**, for example `yourcompany.com`, and add the DNS records it lists where your domain's DNS is managed. If your registrar won't keep the `send` MX record, switch its mail settings to custom MX first, but check that turns off nothing you use. Wait until Resend shows **Verified**.
2. In Resend, **API Keys → Create**, with **Sending access** for that domain only.
3. In Supabase, **Authentication → Emails → SMTP Settings**: host `smtp.resend.com`, port `465`, username `resend`, password the key, sender `no-reply@yourcompany.com`, name `BuildTrack`.
4. In **Authentication → Rate Limits**, raise *emails per hour* from 2 to about 30.
5. In **Authentication → Sign In / Providers → Email**, set the code length to **6**. In **Authentication → Emails → Templates**, paste `supabase/templates/magic_link.html` into *Magic link* and `supabase/templates/confirmation.html` into *Confirm signup*, so people get a code to type rather than a link (subject: "Your BuildTrack sign-in code").

### AI agents (optional)

To let your team connect Claude and other AI agents (see [AI agents and skills](agents.md)), turn on Supabase's OAuth server: **Authentication → OAuth Server**, enable it, allow dynamic client registration, and set the authorization path to `/oauth/consent`. Or, with the Supabase CLI, set `auth.oauth_server` in `supabase/config.jsonc` as ours is and run `supabase config push`. The agent address is your app's address plus `/mcp`.

### Personal accounts (optional)

For [native server storage](files.md#native-server-storage), apply the storage migration, verify the private bucket and provision a pilot or team space. Include file contents and metadata in recovery tests.

For [company Dropbox synchronization](company-files.md), install the index migration and configure its worker before enabling the search tab. See [Files and Dropbox](files.md) for storage, personal OAuth and backup requirements. The optional [company publisher](files.md#automatic-company-publishing) needs a separate Dropbox grant and a scheduled worker.

Google sign-in in step 4 authenticates staff to BuildTrack. Reading, sending and organizing email require a separate [Gmail connection](gmail.md) for each user. The [connector service](../connectors/README.md) also supports [Google Workspace](google-workspace.md), Truss and restricted Gusto access. Install it on the trusted app origin before enabling Connections in the web build.

### PDFs

The function at `/api/pdf` ([PDFs](agents.md#pdfs)) makes a PDF of any document, with headless Chromium (`@sparticuz/chromium`) on Vercel. **Download PDF** on a document's page and an agent's `download_pdf` both get their file from it. On Vercel it needs no settings beyond the two Supabase ones above: `vercel.json` gives it up to 60 seconds, and Vercel's default memory (2 GB) is far above the 440 MB it was measured to use. It stores each PDF in your `files` bucket under the company's folder, which the migrations already allow. On other hosts, run it on Linux x64 or set `CHROME_PATH` to a Chrome or Chromium on the machine.

The agent server asks this function for PDFs with the person's sign-in, so it sends it only to its own address, never to one taken from the request. On Vercel's production that's your project's production domain, which Vercel provides. Anywhere else (another host, or behind your own proxy), set `APP_URL` to your app's address, e.g. `https://app.yourcompany.com`; without it, `download_pdf` refuses rather than guess.

After deploying, `curl https://<a preview deployment>/api/pdf?probe=1` should answer with a Chromium version. The probe starts a browser for anyone who asks, so it answers only on a Vercel preview deployment (`VERCEL_ENV=preview`) and refuses everywhere else, production and other hosts included.

How sign-in, invites and email fit together, and what to check when a code doesn't arrive, is in [Accounts, sign-in and email](accounts-and-email.md).


For optional employee workspaces, see the [Agent service](../agent/README.md). For isolated script execution, follow the [employee terminal setup](../agent/README.md#employee-terminal).

See [review links and optional SignuDoc setup](guide.md#review-links-and-signudoc-signatures) for packet sharing, server configuration and testing.

## Automatic signature import

After configuring [SignuDoc](guide.md#review-links-and-signudoc-signatures), you can run a separate server task to refresh pending requests even when nobody has BuildTrack open. It checks sent proposals and change orders with linked draft or sent envelopes. It verifies the envelope against the company, document and sent timestamp, then attaches the signed PDF and certificate together. The status stays **Sent** until a team member reviews and approves it. Copies made directly in SignuDoc have no new BuildTrack link.

From a clean checkout with Node 22 and `npm ci`, run `node scripts/build-signature-sync.mjs`. Keep the generated module with its installed dependencies. Rebuild it after upgrades. Give only the worker the following environment in a private, server-side secret store.

```dotenv
SIGN_COMPANY_ID=<company-id>
SIGN_ORIGIN=https://sign.example.org
SIGN_API_KEY=<SignuDoc-key-with-document-download-access>
SIGN_SYNC_URL=https://supabase.example.org
SIGN_SYNC_SERVICE_KEY=<Supabase-service-role-key>
```

The Supabase service role bypasses row security. Keep this key out of the web app, client builds, command lines and logs. Use a trusted Supabase endpoint and restrict worker access to administrators. No schema change or webhook is required.

On Linux, run `node node_modules/.cache/buildtrack/sync-signatures.mjs` from the checkout with a systemd oneshot service and a timer using `OnBootSec=1min` and `OnUnitInactiveSec=1min`. On macOS a launchd job with StartInterval 60 is an untested alternative. Run one instance per company. Stop the timer to disable automation. Manual refresh still works.

First run `node scripts/agent-test.mjs scripts/signature-sync.test.ts` with simulated responses. Then send yourself a nonbinding sample through BuildTrack, close the app, sign it and check the worker log for an import before opening the proposal. Verify both files under **Signed — awaiting review**. Zero checked means no eligible records were found. For failures check the company ID, signing key, storage permissions and network access. Incomplete downloads and concurrent changes are retried if still eligible on the next pass.

Company bank feeds store records in the same Supabase project through a [Plaid importer](plaid.md). Workspace owners can check feed health in Connections.
