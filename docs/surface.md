# Personal views

**Surface** is the standard company interface. The top-left switcher shows the workspace icon and active view name. A private view such as **Surface 2** appears alongside Surface, Agent and Base. Switch back by selecting **Surface** there. A personal view can combine built-in screens with custom dashboards. Opening **Settings** from your profile keeps the current view and sidebar as you change sections. Use your browser’s Back button to return to the previous page. Opening a job from the view keeps its menu. Opening a plain job link in a fresh tab uses standard navigation. Publishing a personal view to the company is not supported.

## Private preview

Only an account enrolled by the installation operator sees **Settings → Modules & features → Personal sidebars**. It starts on for that account in the selected company. Turning it off hides the switcher entries, redirects sidebar bookmarks home and disables sidebar actions in Agent on this browser. Turn it back on to restore the menu and saved pages. Standard navigation and everyone else's workspace stay unchanged.

To enroll one member, use the Supabase Auth admin interface or server-side admin API to merge `{"surface_company":"<company-uuid>"}` into that verified user's **app_metadata**. Preserve the other fields. Never put this in user-editable metadata. Clear that field to revoke enrollment. Owner and admin roles alone do not grant access. Reload BuildTrack after enrollment changes. Agent also requires normal workspace access and checks enrollment on each opted-in message.

To verify, compare the enrolled account with a second member in a separate browser profile. The second member should see no switch or **New view** command and opening `/surface/new` should return home. If the switch is missing for the enrolled user, verify the active company ID and reload. Existing local definitions remain on the device after access is disabled. The public demo and ordinary unsigned local builds omit the preview.

## Start in chat

With [Agent configured](agents.md), open the pane on any page or use the full Agent workspace. Try “Create a private view named Surface 2. Put a dashboard with an overdue count first, followed by the built-in Jobs and Tasks screens.” With an empty composer, **Switch apps → Create with Agent** opens an editable suggestion. Nothing sends until you submit it.

Review the live preview in chat. Choose **Approve and save**, then open **Switch apps → Surface 2**. Declining leaves your sidebars unchanged. Agent can also reorder pages, add links, duplicate a sidebar under a new name or restore its previous saved version.

While a personal view is active, ask “Move Jobs to the top of this view.” Agent receives the view ID and page slug with the message. This context also follows you into the expanded Agent workspace. Select Surface before starting an unrelated conversation to clear the view selection.

Agent asks before reading your sidebar list or a saved definition. **Share once** sends the displayed metadata or definition, excluding live table rows. Agent may request the list again to verify a save. Each change needs approval even in Automatic mode. Read-only mode prevents changes. If the sidebar changed since Agent read it, decline and ask Agent to refresh. Use the manual editor for definitions too large to fit the chat request or response.

## Start in the editor

Open **Switch apps** at the top of the left sidebar and choose **New view**. The Surface 2 starter includes two dashboards and available menu items from your current Surface navigation. Each page title becomes a sidebar link in the order shown in the definition.

1. Choose **Preview pages** to check the morning dashboard and two-week lookahead. The preview is read-only.
2. Edit the JSON or open the [Agent pane](agents.md) while the editor is open. If Agent is configured, try “Edit the open draft. Rename this sidebar Field Work and add a page called Past due with an overdue count and table.” Messages from this editor include the draft. Keep sensitive notes and credentials out of it.
3. Review the requested controls and proposed field edit. Preview the result, then choose **Save view**. Leaving without saving discards the draft.
4. Select a page on the left. Use **Edit view** to revise the whole definition or **Restore previous** to bring back the immediately preceding saved version. Restoring again reverses that change. Choose **Switch apps → Surface** to return to the standard menu.

Definitions and up to ten versions per sidebar live in browser storage, scoped to the company and member. They do not sync or grant access to anyone else. People with access to the same browser profile can inspect local storage. Clearing site data removes these sidebars. Copy the JSON before changing browsers. If a link says unavailable, check the account, company and browser profile. If saving fails, check browser storage permissions and available space.

## Definition example

For a built-in page, use an empty block list and a destination, such as `{"id":"work","title":"Work","to":"/jobs","blocks":[]}`. Supported destinations are `/`, `/jobs`, `/contacts`, `/tasks`, `/schedule`, `/procurement`, `/crew`, `/files`, `/money`, `/reports` and `/changes`. The menu skips unavailable destinations. Normal permissions apply on each screen.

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

For a local Chromium check, start `node scripts/native-agent.mjs` and run `node scripts/surface-agent-test.mjs` in another terminal. Set `CHROME_PATH` if Chromium is outside `/usr/bin/chromium`. This uses a scripted offline account and simulated approvals. Live model behavior and macOS are unverified.
