# Connected views

Ask Agent “Show open tasks by job, overdue tasks and weekly workload. Let me see the tasks behind each number.” Use an Agent tab for a quick check or save the same composition as a page on a [personal surface](surface.md#private-preview). Saving a page gives nobody additional access. Publishing a company surface still requires publication rights.

## Design in conversation

Under **Settings → Skills → Company skills**, admins can adjust the audience of three hosted workflows and revise them through [company skill releases](agents.md). All three start available to everyone. Choose one in **Agent → Workflows**, or ask in chat.

- **Design Surfaces and Views** handles placement, layout, preview and revisions.
- **Design Data and Relationships** checks which records can be connected, how to calculate a number and what needs clarification. Try “Show spending by job. Which transactions can you match?” If the answer depends on split allocations, ask for a Markdown proposal covering fields, validation, permissions and migration. Review it separately. Designing a view makes no schema or record changes.
- **Design Actions and Workflows** helps decide which controls each task widget needs and what happens after someone uses one. Ask “Give me an open task list with Complete and Assign, and a count that updates when I finish a task.”

The catalog describes available sources, fields, relationships and calculations. It carries no result rows. Keep reusable instructions in the company skill and use fictional examples. Keep live records in their source systems and individual proposals outside the skill. A view saves a limited definition, including titles and any saved filters. Avoid sensitive titles.

## Work from a task widget

In an Agent tab or Surface composition editor, choose **Add connected widget → Tasks**. Under **Task actions**, select the controls you want and apply the view. Existing widgets and new widgets with no selections stay read-only. A saved definition can include a list of action names. It cannot embed a script, a message to send or a task to change.

| Control | What happens |
| --- | --- |
| Complete or reopen | One click changes status immediately. A completed task leaves an Open list. Use a list that includes done tasks to reopen it. |
| Reassign | Choose team members and select **Save**. Private tasks keep their owner. |
| Edit task | Change title or due date inline, then **Save** or **Cancel**. If a teammate changed the task, cancel and reopen the editor. |
| Create task | **New task** opens the regular task form with the selected job prefilled. Check the job and due date before saving. Filters can hide a new task. |
| Ask Agent | The picker starts with the current workflow. Keep it, switch workflows or choose **Ask without a workflow**. Closing the picker leaves the session unchanged. **Prepare message** puts a task link in chat. Review the draft and select **Send** yourself. Finish existing drafts first. |

Tables show controls alongside each record. On metrics and charts, open the details to work on individual tasks. A change updates other widgets reading that task, including completion rates and counts. An interactive temporary tab can change real tasks even if you never save the layout. Only use sample records for testing.

The Tasks module owns the form, validation and updates. Each viewer needs access to the record and the underlying operation. A view owner cannot grant that access. Agent controls need the in-app Agent. If unavailable, check sign-in, the Tasks module, job permissions and workflow audience. Custom collections also support reviewed record changes. Other sources remain read-only. The action designer can propose additional operations for review.

## Check a dashboard

In the composition editor choose **Add connected widget**. Pick a source and choose a metric, bar chart or records. Add up to twelve connected widgets. Select a metric or bar to inspect its contributing records. Selecting a job bar also narrows related widgets. **Reset** clears the connected filters. The job and inclusive date range apply to the connected section only. A range excludes undated rows.

- Tasks use due dates and Monday-start weeks. Overdue counts open tasks due before today. Completion divides done tasks by all visible tasks after filters. Unassigned tasks have no assignees. A task with two assignees counts under both, so column totals can exceed the task count.
- Jobs use end dates. Duration averages elapsed days for valid start and end dates. Compare budget and actual with two widgets. Remaining subtracts recorded actual cost from budget. Filtering by job end date does not restrict the underlying cost entries by posting date.
- Expenses, outstanding open bills and sent unpaid invoices are separate sources. Avoid adding them together. Incomplete access to dependencies can hide a calculation. Contacts can link to multiple jobs. Procurement shows selections. [Custom collections](custom-collections.md) support editable records, counts and grouping by linked job. Their first Date field supplies the range filter.
- [Banking](plaid.md) totals and averages use posted net outflow. Credits reduce spending. Counts can include pending items. Only owners with job access can group by draft job coding or count uncoded posted transactions. Draft links may change and do not allocate split transactions or post costs. A missing or mixed currency prevents a monetary total. Cash movement alone cannot establish profit.

## Installation and verification

Apply the Supabase migrations through `20270103040000_typed_collections.sql` before updating the web app and hosted Agent supervisor and workers. Use the usual [Agent setup](agents.md). Existing company skill revisions carry forward when their original catalog matches. Task actions and the third skill require no additional migration, API key or workspace switch. Banking and collections still need their respective setup and grants.

With the [offline sample harness](../CONTRIBUTING.md), run `node scripts/view-actions-test.mjs` to exercise task changes, read-only widgets and unsent drafts. With sample data, compare a weekly task bar with the due dates in its details, filter by job, then reset. If a source is missing, check the enabled module, account, permissions and migration status. Refresh after permissions change. If a relationship is missing, ask for a proposal instead of matching records by name. The browser and database checks ran on Linux with sample data. Live bank connections and Mac mini operation were not tested.
