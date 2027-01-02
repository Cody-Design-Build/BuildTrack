# Custom collections

Use **Settings → Collections** in a shared company to keep a small list such as equipment, inspections or training records. An owner chooses the fields. Members with access can work with the rows. A connected widget can offer record creation and editing in both Surface pages and Agent tabs. A simple collection page stays read-only.

## Set up a shared installation

Follow [self-hosting](self-hosting.md) and apply all migrations in order, including [custom collections](../supabase/migrations/20270102040000_custom_collections.sql), [company-specific grants](../supabase/migrations/20270102050000_collection_grants.sql), and [typed collections](../supabase/migrations/20270103040000_typed_collections.sql) before deploying the web app. Update the hosted Agent supervisor and workers together if installed. Keep the permissions schema private. No provider, API key, extra worker or model is required. A new installation has no custom collections or grants. Browser-only sample mode does not include the editor.

The migrations work at the database layer for both Linux and macOS hosts. Local tests use disposable PostgreSQL and Chromium on Linux. Verify the target Supabase installation and host separately, including a Mac mini or VPS.

## Design a collection in chat

In a shared company, an owner can choose **Agent → Workflows → Design Data and Relationships**. Use **Ask first** and try this request in full Agent.

> Create an Equipment collection with a text asset tag, current job, assigned employee, next service date, replacement cost and a condition dropdown with Ready and In repair. Let me review it first.

1. Answer any questions about the fields. Select **Review collection** on the latest response. Check the field types and change anything that needs correction. Cancel to leave the database unchanged.
2. Choose **Review changes** and **Save** to create the collection. This is a company change, even when the conversation or view is private. Other members need their own grants.
3. Choose **Open records** in full Agent to open a temporary table. Use **New record**, review the values and save. Ask Agent to add a chart counting equipment by job. Select a bar to inspect the equipment. Use **From** and **To** for service dates.
4. For an existing collection, ask to add a serial number. **Review new fields** shows the complete definition. The original fields stay fixed. New fields start blank on existing rows. If another owner changed the collection first, request a fresh proposal.

Agent discovers field names, types, choices and permitted links through the design catalog. The catalog excludes record values. Avoid confidential names and choices. A read-only session, delegated request or non-owner can discuss a model without applying it. If a button is missing, check the company, owner role, Agent permissions and workflow audience. Ask for a smaller proposal if the design exceeds the catalog or message limits. You can also use Settings without Agent.

## Try an equipment list in Settings

1. As an owner, open **Settings → Collections → New collection**. Enter **Equipment** and add **Tag**, **Description** and **Location**. Choose **Review changes**, verify the spelling and save. Choose **Add fields** to append a Job, Employee, Date or other field later.
2. Open the collection and choose **New row**. Enter sample values such as **EQ-01**, **Ladder** and **Workshop**. Review and save. Edit the location and refresh to verify it persisted.
3. In **Settings → Permissions**, edit a business role and filter actions by the collection name. Grant **read** and optionally **create**, **update** or **delete**. Review the members and approve. Each write requires read and its own action. Use **Combined grants** to check overlapping roles.
4. Test a reader in a separate session. Non-owners need [active record enforcement](business-roles.md#activate-shared-record-enforcement) before grants take effect. Staging leaves new collections owner-only, even for admins. Review company-wide effects before activation.
5. Open the collection and choose **Add to surface**. Enter a non-sensitive page title, choose a personal destination and select **Save page**. Open the page and search. The search stays in that view and is not saved.

## Choose fields and relationships

| Field type | Example or rule |
| --- | --- |
| Text | A tag such as EQ-01 or a serial number with leading zeros |
| Number | Hours used, with a decimal point if needed |
| Currency | 125.50, up to two decimal places. Include the currency in the label. No currency conversion is performed. |
| Date | A calendar date such as 2028-01-02 |
| Selection | Choose one of 2–40 distinct labels defined by the owner |
| Job or Employee | Pick an existing job or team member in this company |
| Collection | Pick a record from another accessible collection, such as a depot |

Links use record IDs. Each field holds one link, and multiple items can reference the same job, employee or depot. Remove links before deleting their target. In the browser, a restricted link hides the target and survives edits to other fields. The delegated catalog exposes only authorized link targets. Delegated Agent tools omit an entire row when the caller lacks access to one of its linked targets.

In **Add connected widget**, select the collection as the data source. Choose **Records**, a count or a job bar chart. Enable **Create record** or **Edit record** as needed. Job filters and charts use the first Job field. The first Date field drives date filtering. New records use the selected job as a starting value. Selecting a chart bar or count shows the records behind it. **Add to surface** in Settings creates a searchable, read-only page.

## Share a page without sharing the data

Follow the [Surface guide](surface.md) for enrollment and publication. In addition to normal publication rules, a non-owner publishing a custom collection view needs read access to the collection and the **surface.views / publish** grant. Publishing a page never grants access to records.

A saved view references the collection UUID and can include display choices, filters and action names. Titles and other text you write into a shared definition are visible to its audience. Keep sensitive data out of names, captions and links. The viewer's current session fetches authorized rows separately. A reader can search and see counts. Someone without access sees an unavailable collection. The view rechecks on focus, refresh and once a minute. Revoking read blocks subsequent requests, including writes. It cannot retract previously seen or copied information.

For a safe check, share a test page with one reader and one member without the grant. Verify that only the reader sees EQ-01. Remove the last read grant, return to the page and refresh. Confirm that the rows and counts disappear. Restore the grant and refresh to recover the view.

## Limits and recovery

- Each collection has 1–12 distinct fields. Names allow 80 characters, field labels 60 and individual values 2,000. The browser loads the entire collection. Prefer small lists. There are no calculated fields, attachments, field removal, type conversion or collection deletion controls. Existing text lists keep their original fields and values.
- Grants cover every field and row in a collection. Job selections and the built-in sensitive field protections do not classify custom text. Use separate collections for different audiences. Never store provider credentials here.
- Concurrent edits and deletes check the row revision. If someone changed a row first, refresh and review their version before editing again. Row deletion is permanent in the app. Custom records are outside general record history, undo and Settings snapshot exports. Include the private database schema in protected backups and test restores before storing important data.
- If the section is missing, verify shared sign-in. If a list is unavailable, check the active company, migrations, enforcement and all role assignments. An owner can correct grants without recreating the collection. Keep clients current. Old clients cannot render typed links correctly. Reverting the web client leaves the data in Postgres.
- Agent can suggest a reference to an existing view using a verified collection UUID. Use [reviewed custom row tools](business-roles.md#financial-operations-and-other-collections) in restricted hosted chat to list, create, replace or permanently delete rows with the corresponding grants. OAuth clients cannot use the custom collection endpoints.

## Verify with sample data

Run `npm run test:db` and `node scripts/collections-browser.mjs` with Chromium installed. For the complete chat flow, start the [offline Agent harness](../CONTRIBUTING.md#local-checks) with `node scripts/native-agent.mjs` and run `node scripts/equipment-test.mjs` in another terminal. The test uses scripted Agent replies and disposable PostgreSQL data. It checks that cancellation saves nothing, a reviewed record appears in the chart, edits refresh the table, and removing access hides records and controls. Stop the harness when done. These checks ran on Linux. Production credentials, live model replies and macOS were not tested.
