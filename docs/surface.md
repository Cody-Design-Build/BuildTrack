# Personal Surface sidebars

## Start in chat

With [Agent configured](agents.md), open the pane on any page or use the full Agent workspace. Try “Create a Field Work sidebar with an overdue count and a second page listing tasks due in the next two weeks.”

Review the live preview in chat. Choose **Approve and save**, then open **Switch apps → My sidebars → Field Work**. Declining leaves your sidebars unchanged. Agent can also reorder pages, add links, duplicate a sidebar under a new name or restore its previous saved version.

Agent asks before reading your sidebar list or a saved definition. **Share once** sends the displayed metadata or definition, excluding live table rows. Agent may request the list again to verify a save. Each change needs approval even in Automatic mode. Read-only mode prevents changes. If the sidebar changed since Agent read it, decline and ask Agent to refresh. Use the manual editor for definitions too large to fit the chat request or response.

## Start in the editor

Open **Switch apps** at the top of the left sidebar and choose **New sidebar**. Every member can try the Project Management starter. No database setup or extra service is required. Each page title becomes a sidebar link in the order shown in the definition.

1. Choose **Preview pages** to check the morning dashboard and two-week lookahead. The preview is read-only.
2. Edit the JSON or open the [Agent pane](agents.md) while the editor is open. If Agent is configured, try “Edit the open draft. Rename this sidebar Field Work and add a page called Past due with an overdue count and table.” Messages from this editor include the draft. Keep sensitive notes and credentials out of it.
3. Review the requested controls and proposed field edit. Preview the result, then choose **Save sidebar**. Leaving without saving discards the draft.
4. Select a page on the left. Use **Edit sidebar** to revise the whole definition or **Restore previous** to bring back the immediately preceding saved version. Restoring again reverses that change. Choose **Switch apps → Surface** to return to the standard menu.

Definitions and up to ten versions per sidebar live in browser storage, scoped to the company and member. They do not sync or grant access to anyone else. People with access to the same browser profile can inspect local storage. Clearing site data removes these sidebars. Copy the JSON before changing browsers. If a link says unavailable, check the account, company and browser profile. If saving fails, check browser storage permissions and available space.

## Definition example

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
