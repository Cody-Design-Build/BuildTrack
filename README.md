# BuildTrack

BuildTrack is a multiplayer business assistant and project manager built on Pi and PiDurable. The Agent runs on a computer the business controls, in the cloud or on its own hardware. Each person works privately with the assistant while the team shares project records and assignments.

Construction is the first application. BuildTrack helps contractors manage jobs, contacts, schedules, estimates, change orders, invoices and bills. Start with sample jobs in your browser. A shared installation uses your own Supabase project. The optional Agent service runs separately.

![Sample job dashboard](docs/screenshots/home.webp)

## Try it locally

Use Node.js 26.14 or newer and npm. From a clean checkout with no environment settings, run

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. Sample records stay in this browser. Use a separate browser profile when testing imports. Do not enter business data into a public demo.

## Run your own installation

- [User guide](docs/guide.md) covers everyday work.
- [Self-hosting](docs/self-hosting.md) covers Supabase, invitations, authentication and deployment.
- [Custom collections](docs/custom-collections.md) covers designing typed records in chat, linking them to jobs and employees, and editing them in connected views.
- [Business roles](docs/business-roles.md) covers staged database permissions and contributor checks.
- [Agent setup](agent/README.md) covers the optional Linux runtime and its private storage.
- [Personal workspace](docs/guide.md#personal-workspace) covers private files, Bash, Python and Node in the hosted Agent.
- [Shared context and personal memory](docs/context.md) explains how to capture a revision and set private preferences.
- [Connectors](connectors/README.md) covers optional personal accounts, provider permissions and the private MCP gateway.
- [Plaid bank feeds](docs/plaid.md) covers importing company transactions into Supabase, browsing the Banking register and checking feed health in Settings.
- [Company file sync](docs/company-files.md) covers Dropbox search, automatic job tags and approved renames.
- [Files and Dropbox](docs/files.md) covers [native server storage](docs/files.md#native-server-storage), [pilot access](docs/files.md#enable-files), workspace uploads, automatic company publishing and personal connections.
- [Google Workspace setup](docs/google-workspace.md) enables personal Drive, Docs, Sheets, Slides, Calendar and Contacts reads and reviewed edits.
- [Gmail setup](docs/gmail.md) walks through Google registration, [Gmail in chat](docs/guide.md#use-gmail-in-agent-chat), [finding job correspondence](docs/guide.md#find-job-correspondence), the connector service and a proposal email test that stops before sending.
- [Hosted Agent skills](docs/agents.md#skills) covers personal instructions, company approvals and staged rollout.
- [MCP and CLI](docs/agents.md) explains how tools act on a signed-in user's behalf.
- [Surface design and ICM](docs/surface-design.md) explains where workflows, live records and layout definitions belong.
- [Connected views](docs/connected-views.md) covers calculations, task actions and the three design workflows.
- [Surfaces and view ownership (preview)](docs/surface.md) covers both layouts, [designing views in chat](docs/surface.md#design-a-view-in-chat) and saving Agent tabs as pages. [Compose a view](docs/surface.md#compose-a-view) with Jobs, Tasks and Contacts.
- [Pi foundation and upgrade procedure](docs/pi.md) covers upstream releases, compatibility checks and recovery.
- [Authorization inventory and design](docs/authorization.md) documents the original access paths and links to current controls and lists [optional integration setup](docs/authorization.md#start-with-no-connections).
- [Architecture and long-term direction](docs/architecture.md) explains how BuildTrack, PiDurable and Surface fit together.
- [Development](docs/development.md) covers the code, tests and [design guide](docs/design-guide.md).

Keep private data, secrets, uploaded files, pricing tables, company procedures and deployment configuration outside the source tree. Start with [.env.example](.env.example). Anything prefixed with VITE_ is visible to the browser. The repository contains no hosted account, production database, signing service or private procedure library.

## Verify changes

Run `npm run check`, `npm run test:db`, `npm run test:agent` and `npm run test:documents` from the root. Browser and PDF tests need Chromium and Poppler. The Agent service has its own install and test commands. Use synthetic records and check [the contribution guide](CONTRIBUTING.md) before sharing changes.

## License

Copyright © 2026 Cody Design Build Inc. Distributed under [AGPL-3.0-only](LICENSE). Bundled third-party assets retain their respective notices, including [Inter](agent/web/Inter-LICENSE.txt).

See [review links and optional SignuDoc setup](docs/guide.md#review-links-and-signudoc-signatures) for packet sharing, server configuration and testing.
For unattended imports, see [automatic signature import](docs/self-hosting.md#automatic-signature-import).
