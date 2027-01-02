# Surfaces and view ownership

[Custom collection pages](custom-collections.md#share-a-page-without-sharing-the-data) resolve access for each viewer. Search terms and result rows stay out of the saved definition.

Read [Surface design and ICM](surface-design.md) for the folders-first approach, the two navigation layouts and the boundary between workflow rules, shared data and personal views.

A **surface** decides what goes on the left, in the center and on the right. A **view** displays a specific set of records or dashboard blocks. Select **Switch apps** at the top left to change surfaces. **BuildTrack** is the standard construction workspace, previously called Surface. **Base** is another application-first workspace where enabled. **Agent** is conversation-first.

| Layout | Left | Center | Right |
| --- | --- | --- | --- |
| Application-first | Pages | Built-in screen, dashboard or data view | Agent chat |
| Conversation-first | Pi sessions | Chat | Tabs configured by your surface |

Conversation-first requires the integrated [Agent workspace](agents.md). Switching surfaces keeps the same account, Pi sessions and drafts. Each conversation surface has its own tabs per session. New sessions start with that surface’s pages in order. Use **+ → Reset tabs to surface defaults** to replace customized tabs with the latest page list. Jobs, Tasks, Contacts and Procurement open read-only lists. Other built-in destinations provide links to their full screens. On phones, choose **Hide views** to return to chat.

Application-first surfaces keep their menu when you open a job. A plain job link in a fresh tab uses standard navigation. Existing personal menus open application-first without a migration.

Opening **Settings** from your profile keeps your current surface and sidebar while you change sections. Use Back to return to the previous page.

## Design a view in chat

Start from **Agent → Workflows → Design Surfaces and Views**, a normal conversation or **Switch apps → Create with Agent**. The [company skill](agents.md#design-surfaces-and-views) guides the discussion. For a clear request Agent can draft immediately. For a broad request expect one question at a time. When choices appear, clicking one puts the answer into the composer. Edit it or type your own answer and send when ready.

> Create an Accounting surface with Banking, a blank page called Wizzy Woo and an overview of open work by job.

A workspace owner with Connections enabled can review these three pages, select each preview and request changes before saving. Banking opens the existing protected register. The blank page can stay empty. The overview can group task counts by job. Use [connected views](connected-views.md) for transaction charts when you have register access. A request for profit by job needs additional data support.

**Agent tabs** suit temporary work beside a conversation. **Surface pages** have stable names and positions in a workspace. Both use the same layout definition. Choose **Open** to preview a suggestion in a tab, then **Replace current tab** to apply a revision. **Undo view change** steps back through up to five explicit revisions in that tab. Finish manual edits before replacing a tab. **Add to surface** makes an independent saved copy. To start manually, choose **Blank page** in the surface editor and add text or widgets as needed.

Shared filters apply to data widgets. Bar charts count matching records by status or job. Jobs group by status only. Text is plain, limited to 2,000 characters per block. Blank and text-only layouts need no record queries. When you message Agent with a composed tab open, its layout, text and filters can be shared as context. Oversized definitions are omitted. Avoid including sensitive information.

## Edit a view or manage a surface

For example, **Project Management** in the top-left switcher is the surface. **Morning dashboard** and **Two-week lookahead** in its sidebar are views. To change a count on Morning dashboard, open **View options (•••) → Modify with Agent**. Describe the change, send the draft and review the proposed page before saving. For a direct change on your own page, use **Edit manually** and **Save view**. Check that Two-week lookahead still opens with its original contents. The view keeps its link when renamed.

The editor follows the selected view. Dashboard blocks support counts, tables, text and links. Filtered lists expose their search, status and grouping, with assignment and date controls for tasks. Composed views use the row and widget editor. Built-in screens keep their regular controls. Editing a view does not modify the records it displays.

To change the workspace, open **Switch apps** and select **•••** beside a personal surface. You can manage a surface without first switching to it.

- **Edit surface** changes the layout and the set of pages. **Edit with Agent** prepares an unsent request for that surface. Finish the request in chat. If the command is disabled, check Agent access and finish or clear any pending message.
- **Rename** keeps the surface ID. **Duplicate** copies the current layout and views under a new name with independent history. **Restore previous** restores the preceding version of the entire surface, including its views.
- **Move up** and **Move down** reorder personal surfaces. Built-in entries stay in place.
- **Set as default** marks one personal surface with a star and opens it when you visit the bare app home address. Direct links and selecting BuildTrack still work. Choose **Clear default** to return to the usual start page.
- **Delete** asks for confirmation and removes that surface and its saved versions from this browser. It leaves shared records and conversations intact. Deleting the default clears the preference.

These choices are local to this member, company and browser. No additional setup is required beyond the private preview below.

## Who can change a view?

| Location | Who controls the original? | How to customize |
| --- | --- | --- |
| Built-in BuildTrack screen | Maintainers through a code release | Ask Agent for a personal version or duplicate to your surface |
| Official company publication | Company owners and admins | Work on a private copy or request a change |
| Team publication | Creator, owners and admins can manage it. Designated editors can replace it and resolve requests. | Work on a private copy or request a change |
| Personal surface | You, in this browser profile | Modify with Agent, edit manually or reset an individual view |

On supported top-level BuildTrack screens, **Modify with Agent** prepares a request for a new personal view. **Duplicate to my surface** makes a filterable list for Jobs, Tasks, Contacts and Procurement, or a shortcut for other screens. On a published page, make a private copy before continuing with Agent. Agent needs an available workspace and an empty message. Nothing is sent until you send the draft. **Reset view** restores the original personal page, captured before the first tracked edit for older surfaces. It leaves sibling pages alone.

## Publish and review changes

Apply the normal Supabase migrations through `20270101193000_surface_library.sql` before deploying the web client. Use the enrollment steps below. No extra credentials are needed. If publications are unavailable, check migration status, sign in again to refresh enrollment and reload. Local personal surfaces can still be used without the publication service.

1. In **Switch apps**, open **•••** beside a personal surface and choose **Publish surface…**. Use a one-page surface to share a single view. Review every page, including text, search terms, links and filters. Both team and official publications are visible to **all enrolled company members**. Team designates who can edit, not a smaller audience.
2. Confirm publication. This shares a snapshot of the layout. Each viewer reads live records with their own permissions. Personal changes never sync back automatically.
3. Open **•••** beside the publication. Choose **Make a personal copy** to revise it. An authorized editor can then choose **Update from personal surface** and confirm replacement of the entire publication. If another editor changed it, reload and review again. Managers can **Unpublish** without deleting independent copies or records. Team managers can **Manage editors**.
4. Viewers can **Request a change**. One pending message per viewer replaces their previous request. Editors see the count in the switcher and can mark requests resolved. Requests stay in BuildTrack. Leave private details out.

Verify with a sample surface and two enrolled accounts. Check that a member can copy an official publication but cannot replace it. Grant that member access to edit a team publication, reload, verify replacement is offered, then revoke access and reload. Unpublish the sample when finished. The browser workflow is the same on Linux and macOS. Local verification used Linux Chromium with a test database.

## Private preview

Only an account enrolled by the installation operator sees **Settings → Modules & features → Personal sidebars**. It starts on for that account in the selected company. Turning it off hides the switcher entries, redirects sidebar bookmarks home and disables sidebar actions in Agent on this browser. Turn it back on to restore the menu and saved pages. Standard navigation and everyone else's workspace stay unchanged.

To enroll one member, use the Supabase Auth admin interface or server-side admin API to merge `{"surface_company":"<company-uuid>"}` into that verified user's **app_metadata**. Preserve the other fields. Never put this in user-editable metadata. Clear that field to revoke enrollment. Owner and admin roles alone do not grant access. Reload BuildTrack after enrollment changes. Agent also requires normal workspace access and checks enrollment on each opted-in message.

To verify, compare the enrolled account with a second member in a separate browser profile. The second member should see no switch or **New surface** command and opening `/surface/new` should return home. If the switch is missing for the enrolled user, verify the active company ID and reload. Existing local definitions remain on the device after access is disabled. The public demo and ordinary unsigned local builds omit the preview.

## Start in chat

With [Agent configured](agents.md), use full Agent or the chat pane. With an empty composer, choose **Switch apps → Create with Agent**. Complete the starter or write your own request. Nothing sends until you submit it.

> Create and open a private application-first surface called Project Manager. Start with Morning Briefing showing an overdue count and my open tasks grouped by job. Add Jobs as a table, Outstanding Tasks grouped by job and Contacts sorted by name.

For the standard Project Manager request, Agent can send a preset name and title. The browser expands them into the four pages and shows the full proposal. Morning Briefing counts your overdue tasks and lists your open tasks. Outstanding Tasks includes all open tasks you can see. Custom requests use a complete definition.

Agent can propose the entire menu and its pages in one review. Select page names to preview each view. The order determines the sidebar and the first available page opens first, regardless of which page you previewed. Built-in screens appear as links.

- **Approve and open** saves the private surface in this browser and takes you there. Check the name in the top-left switcher and click through the sidebar.
- **Save only** keeps you in chat. Use this if you have unsaved work. Open the result later from **Switch apps**.
- **Request changes** lets you describe a revision before saving. Choose **Send changes** to return feedback to Agent. Review the next proposal separately.
- **Decline** leaves your sidebars unchanged.

To revise a saved surface, ask Agent to reorder pages, change widgets or add links. Review and choose **Approve and save**. Agent can also duplicate a sidebar under a new name or restore its previous saved version.

For a conversation-first example, ask “Create a conversation-first surface called Planning. Put overdue tasks grouped by job in the first tab and a two-week dashboard in the second.” Choose **Approve and open** to enter Agent with those tabs. Ask “Move the dashboard to the first tab of this surface” to change the defaults. Agent receives the active surface ID and, when applicable, the page slug. Select **BuildTrack** to clear the selection.

Agent asks before reading your sidebar list or a saved definition. **Share once** sends the displayed metadata or definition, excluding live table rows. Creating a new surface needs no sidebar list. After approval the browser checks storage and reports the saved ID, revision and whether the surface opened. The receipt contains no rows or other surface names. If confirmation fails, check **Switch apps** before retrying to avoid duplicates. Edits to existing surfaces may still require sharing the list for verification. Each change needs approval even in Automatic mode. Read-only mode prevents changes. If the sidebar changed since Agent read it, decline and ask Agent to refresh. Use the manual editor for definitions too large to fit the chat request or response.

## Start in the editor

1. Select **Switch apps → New surface**, give it a name and pick a layout.
2. Use the arrows to reorder pages and × to remove unwanted ones. Use **Add page** to add a built-in screen or a dashboard table. For several blocks on one page, use **Advanced definition** or ask Agent to edit the draft. Messages from the editor include the draft. Keep sensitive notes and credentials out of it.
3. Choose **Preview pages** to check the results. Choose **Save surface** to open it. Leaving without saving discards the draft.
4. To change layouts or pages, choose **Switch apps → ••• → Edit surface**. **Restore previous** is in the same menu. You can also ask Agent to undo a surface change.

## Reuse a data view

In Agent, open **Tasks**, select **Overdue** and choose **Add to surface** next to the result count. Give the page a name, choose an existing surface or a new application surface, then select **Save page**. The new surface takes the page name. Open it from **Switch apps**. Confirm the overdue filter is still present. You can search the saved page without changing its definition.

The page stores a copy of the filters, never result rows. It reads current data with the viewer’s permissions. Later changes to a temporary tab stay in that tab. Use the **+** menu in Agent to reopen a saved surface page. If a customized conversation is missing a newly added page, open it from **+** or reset its tabs.

Personal definitions and up to ten versions per sidebar live in browser storage, scoped to the company and member. They do not sync or grant access to anyone else. People with access to the same browser profile can inspect local storage. Clearing site data removes these sidebars. Copy the JSON before changing browsers. If a link says unavailable, check the account, company and browser profile. If saving fails, check browser storage permissions and available space.

## Compose a view

In Agent, open **Views** and choose **Compose view** from the **+** menu. To keep the filters from a Jobs, Tasks or Contacts list, choose **Compose from current list**. This opens a separate tab. You can also ask Agent to “Create a view with a count of my overdue tasks, a list of those tasks grouped by job and a contacts table.” Review the suggestion and choose **Open**.

Choose **Edit view** to change the starter layout. Use **Add row**, **Add column** and the arrows to arrange up to eight rows with three widgets each. Choose a count, list, table or bar chart. Use **Add text** for plain text. Remove all rows for a blank page. Set **Shared filters** and choose **Apply view**. Agent keeps the definition in this browser for the session. The widgets read current records and cannot edit them.

- Choose a job to see that job, its tasks and directly linked contacts. A contact with several roles counts once. Without a job filter, grouping contacts by job shows their combined job names.
- **My tasks** and due dates affect only task widgets. Date windows include unfinished tasks. The 14-day window starts today.
- Shared search and widget search both apply. Lists and tables can sort and group independently. **Reset** restores saved defaults. To keep temporary changes, apply them in the editor or copy the current view with **Add to surface**.

Members in the private preview can also choose **New surface** or **••• → Edit surface** in the app switcher. Select **Composed view**, enter a name and choose **Add page**. Use **Configure** to revisit the layout, then **Preview pages** and **Save surface**. A saved page is independent of the original tab. No extra service or credentials are required.

A page can carry this definition inside a surface.

```json
{
  "id": "morning",
  "title": "Morning",
  "blocks": [],
  "composition": {
    "rows": [
      [
        {"kind": "metric", "title": "Open", "source": "tasks", "status": "Open"},
        {"kind": "metric", "title": "Contacts", "source": "contacts"}
      ],
      [
        {"kind": "table", "title": "Jobs", "source": "jobs", "groupBy": "status"},
        {"kind": "list", "title": "Late", "source": "tasks", "due": "overdue"}
      ]
    ]
  }
}
```

To check the setup, select a job with known tasks and contacts, save the view as a page and reload. Check that the job selection returns. If a widget is unavailable, check access to its source. For missing contacts, check the direct job links. The offline browser check ran on Linux. Live model suggestions and Mac mini hosting remain unverified.

## Definition example

At the top level use `"layout": "application"` (default) or `"layout": "conversation"`. A filtered data page uses an empty block list and a view, for example `{"id":"late","title":"Late","view":{"source":"tasks","title":"Late","due":"overdue","groupBy":"job"},"blocks":[]}`. Use one source per page.

For a built-in page, use an empty block list and a destination, such as `{"id":"work","title":"Work","to":"/jobs","blocks":[]}`. Supported destinations are `/`, `/jobs`, `/contacts`, `/tasks`, `/schedule`, `/procurement`, `/crew`, `/files`, `/money`, `/banking`, `/reports` and `/changes`. The menu skips unavailable destinations. Normal permissions apply on each screen.

For a custom page, omit `to` and supply blocks as shown below.

```json
{
  "name": "Field Work",
  "pages": [{
    "id": "past-due",
    "title": "Past due",
    "blocks": [
      { "kind": "text", "text": "Review these with the crew." },
      { "kind": "card", "title": "Late tasks", "source": "overdue" },
      { "kind": "table", "title": "Follow up", "source": "overdue" },
      { "kind": "link", "title": "All tasks", "to": "/tasks" }
    ]
  }]
}
```

Use a unique page ID of up to 60 lowercase letters, digits or hyphens. Keep IDs stable for bookmarks. Use 1–20 pages, up to 20 blocks per page, 80 characters per name or title, 2,000 per text block and 50,000 overall.

Cards count records and tables list them. Sources are active jobs (`jobs`), unfinished tasks (`tasks`), unfinished tasks due before today (`overdue`) and unfinished tasks due today through the next 13 days (`lookahead`). Links support `/jobs`, `/tasks` and `/schedule`. Pages read current records with the viewer's access. Disabled modules show as unavailable and their blocks stay in the definition.

For a local Chromium check, start `node scripts/native-agent.mjs` and run `node scripts/surface-switcher-test.mjs`, `node scripts/surface-agent-test.mjs` and `node scripts/surface-layouts-test.mjs` in another terminal. Set `CHROME_PATH` if Chromium is outside `/usr/bin/chromium`. This uses a scripted offline account and simulated approvals. Live model behavior and macOS are unverified.

### Pin Banking to Accounting

With Connections enabled, a workspace owner can ask Agent “Create a private Accounting surface with just the Banking page.” Check that the preview shows **Built-in page · Banking (/banking)** and choose **Approve and open**. The page opens the existing register at `/banking`. Check that Accounting remains selected in the switcher. Sharing this shortcut does not grant banking access. If Banking is unavailable, check ownership and the Connections build setting.
