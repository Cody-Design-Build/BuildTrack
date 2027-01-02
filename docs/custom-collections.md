# Custom collections

Use **Settings → Collections** in a shared company to keep a small list such as equipment, inspections or training records. An owner chooses the fields. Members with access can work with the rows. A Surface displays a read-only view of the same data.

## Set up a shared installation

Follow [self-hosting](self-hosting.md) and apply all migrations in order, including [custom collections](../supabase/migrations/20270102040000_custom_collections.sql) and [company-specific grants](../supabase/migrations/20270102050000_collection_grants.sql), before deploying the web app. Update the hosted Agent if installed. Keep the permissions schema private. No provider, API key, extra worker or model is required. A new installation has no custom collections or grants. Browser-only sample mode does not include the editor.

The migrations work at the database layer for both Linux and macOS hosts. Local tests use disposable PostgreSQL and Chromium on Linux. Verify the target Supabase installation and host separately, including a Mac mini or VPS.

## Try an equipment list

1. As an owner, open **Settings → Collections → New collection**. Enter **Equipment** and add **Tag**, **Description** and **Location**. Choose **Review changes**, verify the spelling and save. The name and field list are fixed after creation.
2. Open the collection and choose **New row**. Enter sample values such as **EQ-01**, **Ladder** and **Workshop**. Review and save. Edit the location and refresh to verify it persisted.
3. In **Settings → Permissions**, edit a business role and filter actions by the collection name. Grant **read** and optionally **create**, **update** or **delete**. Review the members and approve. Each write requires read and its own action. Use **Combined grants** to check overlapping roles.
4. Test a reader in a separate session. Non-owners need [active record enforcement](business-roles.md#activate-shared-record-enforcement) before grants take effect. Staging leaves new collections owner-only, even for admins. Review company-wide effects before activation.
5. Open the collection and choose **Add to surface**. Enter a non-sensitive page title, choose a personal destination and select **Save page**. Open the page and search. The search stays in that view and is not saved.

## Share a page without sharing the data

Follow the [Surface guide](surface.md) for enrollment and publication. In addition to normal publication rules, a non-owner publishing a custom collection view needs read access to the collection and the **surface.views / publish** grant. Publishing a page never grants access to records.

A saved view contains the source, collection UUID and title. Titles and other text you write into a shared definition are visible to its audience. Keep sensitive data out of names, captions and links. The viewer's current session fetches authorized rows separately. A reader can search and see counts. Someone without access sees an unavailable collection. The view rechecks on focus, refresh and once a minute. Revoking read blocks subsequent requests, including writes. It cannot retract previously seen or copied information.

For a safe check, share a test page with one reader and one member without the grant. Verify that only the reader sees EQ-01. Remove the last read grant, return to the page and refresh. Confirm that the rows and counts disappear. Restore the grant and refresh to recover the view.

## Limits and recovery

- Each collection has 1–12 distinct text fields. Names allow 80 characters, field labels 60 and individual values 2,000. The browser loads the entire collection. Prefer small lists. There are no calculated fields, attachments, schema edits or collection deletion controls.
- Grants cover every field and row in a collection. Job selections and the built-in sensitive field protections do not classify custom text. Use separate collections for different audiences. Never store provider credentials here.
- Concurrent edits and deletes check the row revision. If someone changed a row first, refresh and review their version before editing again. Row deletion is permanent in the app. Custom records are outside general record history, undo and Settings snapshot exports. Include the private database schema in protected backups and test restores before storing important data.
- If the section is missing, verify shared sign-in. If a list is unavailable, check the active company, migrations, enforcement and all role assignments. An owner can correct grants without recreating the collection. Reverting the web client leaves the data in Postgres.
- Agent can suggest a reference to an existing view using a verified collection UUID. Use [reviewed custom row tools](business-roles.md#financial-operations-and-other-collections) in restricted hosted chat to list, create, replace or permanently delete rows with the corresponding grants. OAuth clients cannot use the custom collection endpoints.
