# How BuildTrack works

Owners can [manage business roles](business-roles.md#manage-business-roles) in Settings → Permissions. With record enforcement, [selected jobs and sensitive fields](business-roles.md#limit-a-role-to-selected-jobs) may be hidden. Missing financial values do not mean zero. Reload after a permission change. Backups, Agent and full-workspace operations require full access.

The rules behind each part of the app, in more detail than the [README](../README.md).

## Custom collections

Open [Settings → Collections](custom-collections.md) to manage shared lists or add them to a Surface.

## Desktop navigation

Use the buttons at the outer edges of the top bar to toggle navigation on the left and Agent on the right. Open panels use your theme’s accent color. When Agent is available, the session picker stays just below the top bar. To search jobs, open **Jobs** and use its search field. Other views, including Schedule, keep their own search controls.

Select your initials at the bottom of the sidebar to open the account menu. Choose **Settings → Profile** to see your name and company. On phones, start from **More → Settings**. In a shared workspace, Profile also shows your sign-in email, connection status and **Sign out**. Select the **X** above the upper-right corner of the Settings panel to return to the previous page. If you opened Settings from a direct link, the X takes you home.

In **Settings → Appearance → Corners**, choose **Square** for sharp button corners or move the slider to soften them. Icon buttons keep equal width and height. Colour swatches and avatars can stay round.

Select the build indicator beside your initials for version and connection details. BuildTrack checks for updates every minute and when you return to the tab. When a release is available, select **Update** to reload. Look beside your initials, in the top bar if the sidebar is hidden, or in the bottom bar on phones.

## Company Financials

Open **Financials** for **Overview** and **Transactions**. Choose **Money in** for invoices and payments or **Money out** for bills and expenses. The selected page takes the place of its menu label. Select it again to switch pages in that group. Available pages depend on enabled plugins.

## Banking

On installations with Plaid, owners and [authorized bank readers](plaid.md#grant-register-access) can open `/banking` to browse imported transactions. Search by merchant or amount, filter by bank, account, date, status or direction. Owners can use **Bank feed status** to check the latest import. Owners can [code posted transactions](plaid.md#code-a-posted-transaction) with an accounting category, job and cost code. Saving a draft leaves expenses, invoices and job costs unchanged.

### Create a private Accounting surface

If you have access to the [Surface editor](surface.md#start-in-the-editor) and Banking appears in **Add page**, choose **Switch apps → New surface**. Name it **Accounting**, add **Banking**, **Financials** and **Reports** in that order, and remove unwanted pages. Preview the pages and save the surface.

With Agent enabled, you can also ask “Create a private Accounting surface with Banking first, then Financials and Reports. Use the existing pages.” Review the draft before approving it. If Banking is unavailable, use the Plaid card in Settings. A surface only changes navigation. It grants no additional access and creates no ledger entries.

## Personal workspace

On hosts with automatic storage provisioning, first sign-in starts setup. If you see “Private storage is not ready,” close and reopen the workspace after a few seconds. Contact the operator if the message persists.

If your operator has [enabled the employee terminal](../agent/README.md#employee-terminal), open **Terminal and private files** beside the Agent composer in the right pane or full workspace. Choose **Upload** to copy files from your device, or create a folder or text file. Each transfer supports up to 12 MiB. Your original local files stay on your device. Other members cannot browse your workspace. The server operator controls the storage and backups.

Choose **Start terminal** and try these commands with sample data.

```bash
printf 'quantity\n2\n3\n' > sample.csv
python3 -c 'print(sum(map(int, open("sample.csv").readlines()[1:])))' > total.txt
node -p 'require("fs").readFileSync("total.txt", "utf8")'
```

Expect 5. Refresh the file list and download total.txt. **Stop terminal** or close the window to end Bash. Files under /work persist across sessions and chats. Use the shell to rename or remove files. Refresh after making changes. Avoid editing the same file from two places. The browser lists up to 2,000 entries per directory and skips symbolic links.

To work through chat, ask “Read sample.csv in my private workspace and write the sum to result.txt.” Review each command before approving it, even in Automatic mode. Agent starts a fresh shell for each command. It can read, modify or delete any workspace file, and its output goes to the model and may be stored in chat. Keep credentials out of this folder. Decline commands you don't understand. Read only mode and external delegation block Agent commands. You can still type commands yourself. Stopping a command does not undo completed writes.

There is no internet access, desktop folder sync or automatic access to team files. Upload any needed copies first.

## Working in Agent chat

See [shared context and personal memory](context.md) for revision reasons, linked records and employee preferences.

Open Agent on the right or choose **Open full workspace** in session settings. Both views use the same conversation. **Sending…** appears while BuildTrack submits your message, including any attachments. Underlined record links in replies and job reviews open in a new tab. For a proposed BuildTrack change, choose **Approve** or **Decline** on its review card. A same-address job rename and creation can share one card. Expand the step count to see tool activity. Open **Technical details** for code or review arguments. Use **Preview** on an attachment or download the original. See [Agent permissions and reviews](agents.md#using-agent-inside-buildtrack) for remembered approvals and how to clear them.

## Working with Agent in Settings

Members with Agent access can open any Settings section and ask “Which settings am I looking at?” The right pane sends the selected section with each message. In **Document templates**, opening a template also shares its name, file, version and current source, including unsaved edits. Keep secrets out of template text. **Open full workspace** keeps this editor open. **Return to Settings** brings you back to the draft. A separate session can open Settings with your approval. It cannot see unsaved changes in another tab.

For a safe test, choose **Edit** on a written page and ask Agent to replace one sentence without saving. Review the controls and replacement before approving. Check the live preview and use **Library** to discard the test. If the target changed, have Agent refresh the controls. Long source text can be truncated. Read-only sessions cannot edit, and normal role checks, confirmations and private sign-in steps still apply. For setup see the [Agent guide](../agent/README.md).

## People and accounts

(Here "accounts" means the companies and households you work with. Who can sign in to BuildTrack, and how, is in [Accounts, sign-in and email](accounts-and-email.md).)

People are standalone records that can belong to several accounts (households, companies, vendors…), and both people and accounts are linked to jobs with a role such as Customer, Architect or Subcontractor.

## Personal connections

Open **Settings → Connections** in your shared workspace. Under **My Connections**, choose **Connect** beside an enabled provider, authorize your own account and return to the same tab. For Gmail, check the mailbox shown before asking the Agent to search it. Each person signs in separately.

The badge beside each app shows its saved connection status. Check the account address and description, then choose **Manage** to change accounts, update permissions, pause or disconnect. The badge does not test live access.

**Pause** suspends access until you resume. **Disconnect** removes the saved credentials from BuildTrack. Revoke consent at the provider to remove its grant too. Neither action removes results already in a conversation. If the page or provider is missing, ask an administrator to check [installation and access](gmail.md#verify-and-troubleshoot).

Owners and admins can expand a provider under **Team Connector Permissions**. The dropdown controls who may connect. Each person still authorizes their own account. Individual choices override role defaults and save immediately. Denying access stops use while leaving the connection saved.

The indicator beside each person shows **Connected**, **Paused** or **Not connected** based on saved setup. It does not check with the provider or show the linked account address or contents. Reload to see changes made by teammates. If **Status unavailable** persists, check that the connector service is up to date.

### Connect Gusto

Only the workspace owner linked to a Gusto company administrator during [server setup](../connectors/README.md#gusto-for-one-workspace-owner) can connect. In **Settings → Connections → Team Connector Permissions → Gusto**, choose **Allow** for your account. Role defaults do not apply. Under **My Connections**, choose **Connect** beside Gusto and review the company and permissions before authorizing. Gusto may grant access to change payroll data.

After the badge shows **Connected**, open Agent chat, choose **Ask first** or **Automatic** and ask to see your pay schedules. Read only mode blocks the Gusto tools. Review the Gusto request and choose **Approve once** or **Decline**. Each Agent call requires confirmation, even in Automatic mode. Results may appear in chat history. Check the exact amounts and recipients before approving any changes.

### Use Google Workspace in Agent chat

After an administrator [sets up Workspace](google-workspace.md), open **Settings → Connections → My Connections → Google Workspace → Connect**. Check the Google account shown on return. Try these requests in Agent chat, including in Read only mode.

- “Find the sample estimate in Drive and list its spreadsheet tabs. Show the first ten rows of Materials.”
- “Summarize the text in the project notes Doc and the kickoff Slides.”
- “Check my calendar for availability tomorrow between 9 and noon Pacific.”
- “Find the saved contact named Sam Example.”

Gmail handles email. Workspace handles files, calendars and contacts. Each has its own Google consent and can be paused or disconnected separately. For large results ask the Agent to continue. Chat history can retain private results.

#### Edit Google Workspace

When your administrator has enabled editing, **Connect** requests read and edit access together. Otherwise it requests read access only. For an existing read-only account, choose **Manage → Update permissions** to enable editing when available. Review Google's permissions and verify the account on return. **Automatic** creates files and folders in My Drive or verified private folders, renames Drive items, moves private files between private folders you own, edits Docs, Sheets and Slides, and creates calendar events without guests. Edits to existing files are visible to anyone who already has access. Creating inside a shared or unverified folder, updating an existing event and changing contacts still require approval. **Ask first** reviews each change. **Read only** blocks all edits.

- Create a folder, Doc, spreadsheet or presentation. Rename a file or folder. Moves exclude folders, shortcuts and shared locations. Files created in a shared folder can inherit its permissions.
- Append text to the first tab of a Doc or add a title and body slide. Text replacements affect every exact, case-sensitive match in the Doc or presentation.
- Write up to 20 rows by 10 columns in a spreadsheet. Check the existing cells and formulas before overwriting them. New values are literal, including text starting with an equals sign.
- Create or edit a single timed event on your primary calendar without guests. Recurring events, invitations and all-day events are excluded.
- Create a saved contact or update a name, phone or email. If a contact has several values for the field, edit it in Google Contacts.

Select **Ask first**, then try “Create a folder called Sample review in My Drive” and decline the card to test without saving. If the target changed or a result is uncertain, inspect it before asking again. Use **Read only** to block edits in chat. To remove access entirely, disconnect Workspace. Revoke the editing grant in Google if no longer needed.

### Use Gmail in Agent chat

Connect your mailbox in **Settings → Connections → My Connections**. A **Connected** account is ready to use. Choose **Change account** to sign in again or switch accounts. If Gmail offers **Update permissions**, use it to authorize additional mailbox actions. Each person uses their own account. Ask the hosted Agent to try any of these actions.

- “Find the latest email about the sample job and summarize the thread.” You can also list labels and inspect drafts. The Agent can identify attachments by name but cannot open incoming files.
- “Save a Gmail draft to pat@example.com about the site walk.” Include CC or BCC addresses for new mail. Asking for wording alone keeps it in chat.
- “Reply to that message confirming Thursday.” Specify **reply all** if needed. Check the recipients, especially when the sender uses a different reply address. Choose **Save draft** in Ask first. Automatic saves the draft directly. Both modes require **Send email** to deliver. Declining delivery leaves the draft in Gmail. Finish previously saved or edited drafts in Gmail.
- “Archive that message.” You can also move one message back to the inbox, mark it read or unread, move it to Trash, restore it, star it or apply and remove existing custom labels. Check the message and action before approving. Restore removes the Trash label and may leave the message outside the inbox.

Use **Ask first** or **Automatic** for changes. Mailbox changes such as archiving and trashing always require approval. If an action times out, check the mailbox before retrying. The Agent sends plain text and supports attachments through the proposal workflow below.

### Find job correspondence

With Gmail connected, open hosted Agent and ask “What did the owners want changed in the Oak Street proposal?” Agent can check correspondence when the answer depends on customer feedback, a commitment or a prior discussion. It skips ordinary edits. Say “use only BuildTrack records” to exclude mail. No inbox runs in the background.

When you send a proposal through BuildTrack, Agent remembers the Gmail thread for that proposal and job. Replies on that thread can be found even if the subject never mentions the site. For other correspondence, Agent can search by job name, street address and document number, then check the people and details. Similar matches remain unconfirmed. Ask for sender, subject and date to verify an answer. A missing search result cannot establish that nobody replied.

Links belong to your current Gmail connection. Other employees do not inherit them. Saved drafts, messages sent later from Gmail and older mail are searchable but have no automatic link. Reconnecting starts a new set of links. Agent does not automatically write email summaries to About or the shared Log. As with other Gmail reads, excerpts can remain in private chat history.

### Email a proposal with Gmail

1. Verify the connected mailbox. If you connected Gmail before proposal email was available, choose **Update permissions** and grant the requested mailbox access.
2. Open **Estimating → Proposals**, select the proposal and check **Document**. In the hosted Agent, use **Ask first** or **Automatic** and ask “Email the job owners this proposal as a PDF.” To stop after creating a draft, ask for a Gmail draft only.
3. In **Ask first**, choose **Review attached PDF** and check recipients, the subject and the message before choosing **Save draft**. In **Automatic**, Agent saves the draft directly. Recipients come from the job’s Customer links. Decline if anyone is missing or should be excluded. Open **Drafts** in Gmail to inspect the attachment. The draft stays unsent.
4. For a send request, check the recipients, PDF and message on the delivery card and choose **Send email** to send or **Decline** to keep the draft. Even in Automatic, sending requires a separate approval. If you edited the Gmail draft or changed the proposal, decline and request a new draft. If delivery is uncertain, check Gmail **Sent** before retrying.

The job can have up to 20 linked customers. Each needs a valid email address, and any proposal addressee must be among them. Everyone on the To line can see the other addresses. If the PDF has missing files or exceeds 8 MiB, check the saved document before trying again.

## Scanning the jobs list

Anyone with Jobs access can open **Jobs → List** without setup. Jobs start grouped by status. Each heading shows the count and total for matching jobs. Tap a heading to fold it or use **Collapse all** and **Expand all** beside **Group by**. Choose **Customer** to group by primary customer or **None** to sort the whole list together.

When grouped by **Status**, drag a job row onto another group’s heading or rows to save its new status immediately. Collapsed headings accept drops too. Empty stages appear at the bottom while dragging. On touchscreens or with a keyboard, use the row’s status menu.

Use **All stages** to filter the list. The stage filter also applies to Board. Changing a job’s status in its row saves immediately and moves it to its new group, which may be collapsed or filtered out.

## Finding your way around a job

Anyone with access to a job can open **Jobs**, select the job and switch areas. On larger screens, use the top row to choose an area and the second row to choose a view.

On phones, tap the bar showing your current area and view below the job name. The menu opens from the bottom with your current view checked. Tap an area to reveal its views, then tap a view to open it. Areas with only one view open directly. Tap **Close** to stay on the current page. The same menu is available on job documents. No extra setup or data migration is required. If an area is missing, check which features are enabled under **Settings → Modules & features**.

| Area | What you’ll find |
| --- | --- |
| Overview | Job details, contacts, notes and the activity log |
| Estimating | Proposals, change orders and subcontractor bids |
| Financials | Summary, invoices, vendor bills, expenses and job costing |
| [Crew](crew.md) | Report hours, schedule employees, review timesheets and prepare payroll |
| Schedule | Gantt and list views, plus crew assignments |
| Tasks | Open and completed tasks |
| Procurement | Selections, orders and items at risk for this job. Use Procurement in the sidebar to see all jobs. |
| [Files](files.md) | [Manage native folders](files.md#native-server-storage), upload, tag and link workspace files, [search company Dropbox](company-files.md) or browse your own Dropbox |
| Documents | All documents, packets and signed or attached files |

In **Procurement**, use the search box above the tabs to find items, suppliers, order or quote numbers, jobs, projects, contacts, finishes, statuses and notes. Try combining a supplier with part of a product name. A PO number finds its linked selections, and an item finds its order. The tab counts update as you type. Other filters still apply, and searching inside a job stays within that job. Delete the search text to keep your filters. Print sheets use the same search.

To try it with sample data, open **Estimating → Proposals** and select a proposal. Estimating stays highlighted. Choose **Financials → Invoices** to see invoices for the same job, or **Job proposals** to return to its proposals. Older Billing bookmarks open the financial summary. Older budget bookmarks open Proposals.

## Task descriptions

Open **Tasks → + Task** or select a task name in Tasks, a project or a job. Put the short action in **What needs doing?** and use **Description** for optional steps, links and acceptance criteria. Save, then reopen the task to read or edit the full text. Clear the field and save to remove it.

**Tasks** opens in **My Incomplete Tasks**. This includes shared assignments. Choose **All Tasks** and search by assignee name or type to find other visible work. On phones the job, type, assignees and due date appear above the task. Personal dashboard task tables also show the type and assignees. **Unassigned** means nobody is assigned. If your list looks empty, check the scope, search and the email on your team member record.

In **Tasks**, choose **Org tasks** from **All scopes** to see tasks without a job. They show **Org** in the Job column or above the task name on phones. A project without a job also falls under Org. Search for its name to narrow the list to that project. Choose **Job tasks** for job-linked work. The scope filter respects the current view and privacy settings, so choose **All Tasks** to include completed work and tasks assigned to others that you can see.

The task list previews the first two lines and searches the full description. Spreadsheet exports include the description. Anyone who can see the task can read its details, including when you change a private task to shared. Existing tasks start with a blank description. No extra setup is required when Tasks is enabled.

## Budgets

A job has no single budget table. Instead, each **proposal** or **change order** is its own budget with its own line items and its own document. A job can have several (e.g. two alternate proposals and three change orders), and the job's contract is the sum of the approved ones.

- Change status with the **status dropdown** next to the back link on a budget's page (statuses that aren't allowed yet are greyed out). **Draft** budgets are editable. Setting **Sent** locks a budget so it always matches what the customer saw; to change it, **Clone** it and send the copy. Sent budgets can be approved, declined or voided; approved ones can only be voided.
- Setting **Approved** records who signed and when, and can attach the signed copy (PDF or photo). When one of several proposals on a job is signed, it offers to decline the others. A signed copy can also be attached, replaced or viewed later. Signed copies and other attachments are shared with the team on the live app (stored in Supabase) and cached in each browser; in the browser-only version they stay in the browser they were added from. They aren't part of Settings → backups.
- Each budget page shows its own history: created, cloned, sent, approved, signed copy attached.
- Lines can be negative, e.g. a credit for a design fee paid under another contract.
- Every line has a **cost code**. Job costing is by cost code: expenses are recorded against a job and cost code, and linking an expense to a specific budget line is optional.

- **Send options for review.** In a job’s Billing tab, open a proposal or change order and choose **Document**. New drafts and clones start unsigned. Add a cover letter under **Parts** if useful. Clone for each alternative and give it a distinct title. Download leaves the draft editable. Sharing a review link marks it Sent and locks the price. A review link does not request a signature. For standalone acceptance, enable signature lines before sharing.
- **Prepare the chosen proposal.** Select **Prepare contract** under **Parts**. On an unsigned sent proposal, confirm a new numbered draft so the original link and scope stay intact. On a draft, this adds the agreement in place. The agreement handles signatures. To return to review, uncheck the contract. For a change order use its own acceptance option.
- Expand **Contract details** to check payments. Existing schedules are preserved. Weekly progress and milestone suggestions use each priced scope line. Combine or edit phases to describe the work or materials and dollar amounts. Resolve credits or rounding manually. Choose **Upon completion** for a single final payment. Check the total and due terms before locking. These suggestions do not issue invoices. With a reviewed contract, set status to Sent to lock it before preparing a SignuDoc draft. Sending for signature is separate.
- Each budget is its own customer **document** (`budgetDocument()` in `src/core/documents/budget.ts`, drawn from the Standard templates in `src/documents/standard/`). Switch between **Lines** to edit the budget and **Document** to preview it. Open **Details** from either view for the title, recipient, notes, payment schedule, signed copy and history. Proposal packets always include the proposal. You can add a cover letter or Home Improvement Contract and reorder the parts. The document shows prices only, never cost or markup. You choose how much the customer sees: every line priced, group totals only, or one total for the whole scope, with or without quantities. Change orders also show what was previously approved on the job and the new approved total. **Download PDF** saves the document as a PDF file named after it (`Proposal 12-1.pdf`), the same file an agent gets. To include an agreement, select the agreement under **Parts** before downloading. A company's own document templates can change these layouts or add others (Document templates, below). Where BuildTrack runs without a server (the demo, a preview) the button is **Print / PDF**, and you save a PDF from the print dialog; a layout's entry there prints the package's documents and pages together, without page numbers or job files.

Budgets live on each job's **Budgets** tab (grouped by status, so the Approved row is the job's signed total) and in the top-level **Budgets** page. Both lists can be sorted and grouped (by status, type or, on the Budgets page, job). A job can have any number of approved proposals, e.g. a separate piece of work that isn't a change order, and they all count toward its approved total. The rules are in `src/core/money-in/budgets.ts`.

## Invoices

Invoices are progress bills against approved budgets (`src/core/money-in/invoices.ts`). A new invoice includes every approved proposal and change order on the job (you can untick any), and shows one section per budget. For each line, or a whole group at once, you enter the **percent complete to date**; the invoice bills the difference from what was billed before, and works out the amount due, billed to date and balance to finish. **Bill to 100%** finishes a budget in one click.

- Draft invoices are editable. Setting the status to **Sent** (same dropdown) locks the invoice and freezes what had been billed before it, so its amounts never change afterwards. Sent invoices can be marked paid or voided; a voided invoice's amounts become billable again on the next draft.
- The invoice document shows every line or group totals only, with contract, previously billed, percent complete and this invoice, and prints or saves as a PDF like budgets.
- Each job has an **Invoices** tab (contract, billed, paid, outstanding, left to bill) and the top-level **Invoices** page lists them all, with an Overdue filter.
- Older invoice records from the documents list (no line items) are left as they are and still count on the Home page.

## Bids

A **bid package** (`src/plugins/bids/bids.ts`) is a scope of work on a job sent to subcontractors for pricing, e.g. "Electrical — rough and finish". It has a trade (cost code), a bids-due date, the written scope, optional items to price (written fresh or **imported from a budget** — copied, never live-linked, and never showing your costs), and files such as plans and specs.

- **Delivery is by email.** The package prints as a *Bid request* PDF. Each invited sub has an **Email** button that opens a ready-to-send message in your mail app and records the date it went out (or, with no email on file, shows the text to copy). **Mark as sent** records it for everyone you emailed yourself. There's no portal.
- Bids come back by email and are entered by hand: a total (required), optional prices per item, inclusions, exclusions, how long the price is good for, notes and their quote file. Subs who decline are marked as such.
- **Compare bids** lines the subs up side by side, highlights the lowest price in each row, and shows each against the job's budgeted cost for the package's cost code.
- **Award** marks the bid Awarded (and, optionally, the others Not selected) and creates a **draft bill** from that sub for the bid amount, coded to the package's cost code. More bills can be made against the same award for progress billing; the package shows awarded, billed and paid. An award can be undone while its bills are still drafts. More than one bid can be awarded for a split scope.
- The **Bids** page lists open packages (out for bid, ready to award, due this week); each job has a **Bids** tab and each vendor's account page lists their bids.

## Job costing

Each job has a **Financials → Job costing** view (`src/plugins/costing/`) with one row per cost code. Click a row to see the budget lines, awarded bids, bills and expenses in it.

- **Budget**: cost (not price) of the job's approved proposal and change-order lines.
- **Committed**: awarded bids.
- **Actual**: approved vendor bills (open or paid) plus recorded expenses; **paid out** is what's been paid on those bills.
- **Projected**: the committed amount once a bid is awarded, otherwise the budget, and never less than actual. **Variance** is budget minus projected.

The totals give the projected cost, profit and margin, which also show on the job's Overview.

## Bills

Bills are what we owe vendors and subcontractors on a job (`src/core/money-out/bills.ts`). Each one is entered from the vendor's invoice: their invoice number, dates, and one or more charges, each with a **cost code** so job costing can total what each part of the job cost. Files such as the vendor's invoice or a lien release can be attached.

- A bill starts as **Draft** while it's checked, then **Approve to pay** makes it **Open** and locks the amounts. An open bill can go back to draft or be voided until a payment is made on it.
- **Record payment** logs each payment (date, amount, method, check or reference number). The bill turns **Paid** automatically when payments cover it, and reopens if a payment is removed. Lists show when it was paid, and an open bill past its due date shows as **Overdue**.
- Payments made on bills share the payments table with payments received on invoices (`billId` instead of `invoiceId`).
- The **Bills** page lists every bill (owed, overdue, due this week, paid this month, drafts to review); each job has a **Bills** tab and each vendor's account page lists its bills. A bill prints or saves as a PDF record of what was paid.

## Document templates

Every document (proposals, change orders, invoices, bills, bid packages) on screen, printed and as a PDF is drawn from the company's **document templates**: BuildTrack's own design, **Standard**, until you activate your own. Open **Settings → Document templates** to see the template library. It works without any uploads or setup.

- **Preview** opens a sample job. Choose a job and document to check your own data. For a written page, **With document** supplies details such as the proposal total. A job without a matching document can still be previewed by switching back to the sample.
- **Edit** changes a written page’s wording or a document’s introductory message and standard heading. Keep merge fields and blocks where you need live values. Custom layouts without the standard heading can be edited under **Edit layout source**. The preview updates as you type. **Restore default** replaces the current editor text with the built-in template for that item. Shared styles and other templates stay in place.
- **Save version** lets a team member save a complete set of templates for review without changing the active design. Choose **Template version** to continue working on a saved version without activating it. Owners and admins can **Save and activate** for everyone. Check the preview first, since existing records use the new templates when rendered again. Previously exported files stay unchanged.

The sample Home Improvement Contract requires professional review and your own terms. A written page can include `{{! review-payment-schedule }}` on a separate line to remind staff to compare job amounts and due dates against its terms. This warning stays outside the PDF. It does not calculate deadlines, enforce deposit limits or attach notices. Check all required forms and signatures before delivery.

**Optional California contract kit.** Template administrators can put `{{! attach-cancellation }}` on its own line in `pages/construction-agreement.md` and supply `pages/three-day-cancellation.md`, `pages/five-day-cancellation.md` and `pages/seven-day-cancellation.md`. Each must include the applicable right and two separate cancellation forms. Have counsel check the language, contact details, delivery method, billing terms and applicability before activation. The built-in sample does not opt in.

In **Contract details**, choose the applicable period and enter signing, signed-copy delivery and work dates, commencement, subcontractor use and any salesperson details. Verify the calculated deadline from delivery. Reissue if dates change. Confirm the schedule and the absence of a down payment or finance charge. Missing information or rendering warnings can block export. For weekly billing, check the template matches the Friday 5 pm cutoff and five-calendar-day terms. Use a separately reviewed template for different terms.

For electronic signing, use `{{^contract.electronic}}` … `{{/contract.electronic}}` around paper signature lines. The signing service expects US Letter sheets with “Receipt and signatures” and “performance and payment bond”, a separate period-specific “Three-Day Right to Cancel” (or Five/Seven) with “anything you paid”, and two “Notice of Cancellation” sheets with “I hereby cancel this transaction”. Leave room below the receipt and notice for fields. Check signer emails are distinct. Test with a sample job and inspect the PDF and field placement in an unsent draft. If placement fails, check headings, page breaks and available space before retrying.

Expand **Advanced** for ZIP kits, version history and rollback.

- **Download kit** saves the templates as a zip: HTML templates, a stylesheet, its fonts, a `GUIDE.md` listing every field a document gives them, sample documents of every kind, and a `preview.html` that shows your changes from disk. Change them by hand or with an AI agent; add a logo or fonts in `theme/assets/`.
- The kit also holds **pages**: written pages in Markdown (`pages/`: a sample cover letter, About page, terms and Home Improvement Contract, all sample wording to replace with your own), and for each kind of data BuildTrack offers (a contract summary, a payment schedule, allowances, the scope by area, billing, the job, its schedule, signature lines) a **data page** of its own (`data-pages/`) and a **block** a written page places with `{{block contract_summary}}` (`blocks/`). A page fills in merge fields such as `{{customer.name}}` or `{{contract_summary.total}}`; every figure comes from BuildTrack, already worked out. `GUIDE.md` lists every merge field and data source. What someone typed into a name or address prints as typed: it can't change the page.
- **Upload kit** checks the zip and keeps it as a new version, with a note of what changed. One with a script, a link or image from a web address, a field or data source BuildTrack doesn't have, a page block that isn't on a line of its own, a merge field in a link, a file over 2 MB or more than 10 MB in all is refused, naming the file and line, and nothing is kept. A page using data from a feature that's switched off is only noted: it shows nothing there until the feature is on. Anyone on the team can upload.
- **Preview** shows any document, page or data page of any job drawn with a version, before anyone sees it. A page can be shown with one of the job's documents (the agreement's payment schedule is its proposal's), and the preview warns about a merge field that is empty on that job.
- **Activate** makes a version the one every document and PDF uses (agents' PDFs included); **Roll back** goes to the version before, and **Reset to Standard** goes back to BuildTrack's design. Only owners and admins can do these. History lists each upload, activation and reset.
- If the active version can't be drawn (a file it needs is missing), documents use Standard and their pages say why.

## Previewing Letter PDFs

Open **Document** on a proposal, change order, invoice, vendor bill or bid package. With the PDF service connected, BuildTrack waits for saved changes and shows the generated PDF one sheet at a time. When you reopen the same unchanged preview, BuildTrack can reuse the PDF in memory. While **Updating PDF preview…** appears, you’re seeing the previous version. Wait for the update to finish before checking your edits. Resizing scales each US Letter sheet (8.5 × 11 inches) without moving text or page breaks. Attached PDFs keep their own paper sizes. Opening a preview generates a stored PDF through the existing download service. It does not send the document or change its status.

**Download PDF** reuses the current preview while its temporary link is valid. For multiple recipients choose **Preview and download for** to inspect each copy. Marking a packet sent saves each recipient’s PDF. **Copy for** selects the saved version to view or share. New PDF-backed review links keep their own copy, so later edits do not change what the customer sees.

If a preview fails, check the save status and document warnings before retrying. With no PDF service, in the template editor, or on older links without a PDF, the fixed-width HTML layout is an approximation. Use the connected Document view to verify page breaks. Procurement check-in sheets use browser printing with the selected Letter orientation.

To check locally, start `npm run dev:pdf -- --port 5279` with sample data and run `node scripts/letter-preview-ui.mjs` in another terminal. Set `CHROME_PATH` to your Chromium executable if it is not at `/usr/bin/chromium`.

## Packages

A **package** is one PDF put together from parts of one job: its documents, written pages, data pages and files.

- On the **Document** tab, review the **Parts** list in PDF order. Use a layout or expand **Add a part** to include a page or file. Download the PDF, send it manually, then use **Status** above the download button to record delivery. Changing the document status does not freeze a packet.
- **Download Proposal Only** appears on the **Document** tab and the packet page for a draft proposal packet with the PDF service connected. It saves just the linked proposal using the active template, even if the attached contract lacks required details. The cover letter, contract and attachments stay in the packet. This works for a locked proposal with a draft packet and does not change its status or send anything. For a proposal without a packet, use **Download PDF**.
- **New package** on the Packages list asks for the job first, then the document it goes with, if any.
- The **package page** lists the parts on the left and draws each one on the right as you change them. **Add a part** offers the job's documents, the data pages and written pages of the company's templates, and the files the job's records hold (bills' attachments, bid package files, signed copies, including linked Dropbox files). While Dropbox is connected, **Add from Dropbox** opens the job's Dropbox folder (and the chosen Dropbox folders) to add plan sets, photos or other PDFs, JPEGs and PNGs straight to the package. Drag a part, or use its arrows, to reorder; **Use a layout** replaces the parts with a layout's. Use the pencil to edit a written page. A file shows as a card and goes in when the PDF is made.
- On the separate package page, **For** chooses who it goes to, the document's customer by default.
- **Warnings** say what won't go in or prints empty: a data page whose feature is off, a document or job that was deleted, an empty merge field. A part that can't be drawn can still be removed.
- **Download PDF** makes the PDF from the draft's parts, numbered through; without a server (the demo, a preview) **Print / PDF** prints its documents and pages without job files. **Delete package** deletes it with its parts.
- On the separate package page, **Mark as sent** freezes a package in one change: it saves a snapshot of every part as sent (and, with a server, each recipient's PDF, named for that recipient on a bid package), locks the package, moves each document in it by its own rule (a draft proposal or billable invoice to Sent, a bid package to Out for bid with its invited vendors marked sent, bills unchanged), and lists the package under **Sent** on each document's page. Undoing the send returns the package and its documents to Draft unless a document has moved on (approved, paid or awarded).
- Two people can add parts to the same draft at once and both are kept: each part is its own record. Moving a part isn't listed in History; adding and removing are.
- The **Documents** page and each job's **Documents** tab switch between **Documents** and **Packages** (drafts first, then sent), filtered by status, job and words.

## Plugins

Open **Settings → Modules & features** to see what is available. Owners and admins can change features for the whole company. Other members can view the list. In browser-only mode, changes affect the local sample workspace. No additional setup is needed. Use **Settings → Navigation** to change only your own sidebar.

**Construction ERP** is required. Expand **View 14 included features** to see the workflows that share jobs and financial records. Estimating, budgets, cost codes, proposals, change orders, catalog, bids, bills, expenses, invoices, payments, job costing and financial reports stay available together. **Platform** includes shared features such as Notes, Contacts, Documents and History.

**Optional modules** has five independent switches for Base, Crew, Procurement, Schedule and Tasks. Review the company-wide change in the confirmation dialog. Choose the named action (for example, **Turn off Tasks**) to apply it, or choose **Cancel** or press Escape to leave settings unchanged. Turning a module off keeps its records and does not change permissions.

**Upgrading** automatically makes Construction ERP and Notes available again, even if someone previously switched off individual features. Existing records and optional module choices are preserved. No migration or extra setup is required.

To test with sample data, turn off Procurement, reload Settings and check that its switch stays off. Turn it back on and open a job and select **Procurement** to see the same selections. If the sidebar entry is still missing, check Navigation.

Where the build includes alternatives for a role, use **Select** to switch implementations. See [`src/plugins/README.md`](../src/plugins/README.md) to change or replace one.

## AI agents and skills

Open **Settings → Skills** in a hosted workspace to review company instructions and manage your personal skills. Owners and admins control company edits and rollout. See [Skills](agents.md#skills) and [connecting an external agent](agents.md#delegating-to-buildtrack-agent).

## Review links and SignuDoc signatures

Open **Document** on a proposal or change order. Choose the pages under **Parts** and check the preview. Replace sample agreement wording before client use.

- **Share link** creates a read-only snapshot of the selected pages in order. Anyone with the link can read it until expiration or revocation. Creating the link marks a draft Sent and locks it. Copy and deliver the link yourself. Later changes require a new link. If a part cannot be displayed, including a file attachment, use **Download PDF** and verify the complete PDF before sharing it.
- **Existing links** keep their original permissions. Revoke any older signable links before using SignuDoc. Signing through an older link can still approve the record directly.
- **Request signature** appears on Sent records. To skip the review link, set the status to Sent after checking the document. Verify the customer name and email, then choose **Prepare in SignuDoc**. This creates a draft with a final customer acceptance page. It sends no invitation. Use **Open SignuDoc** to check all pages, the signature field and recipient before sending. Changing Parts later does not update an existing envelope.
- Return to the record or choose **Refresh status**. With [automatic import](self-hosting.md#automatic-signature-import) enabled, the signed PDF and certificate arrive on the next scheduled check even when BuildTrack is closed. Otherwise the configured operator must open the record to import them. At **Signed — awaiting review**, inspect both files, then use **Review approval** to confirm the signer and scope. The contract total changes only after approval. To replace an outstanding request, void it in SignuDoc before cloning the record.

### Optional signing setup

On a VPS or Mac mini, configure the server process handling /api/pdf with SIGN_ORIGIN (the HTTPS SignuDoc origin), SIGN_API_KEY (a dedicated envelope write key with document download access), SIGN_COMPANY_ID (the BuildTrack company ID) and SIGN_OPERATOR (the authorized operator's lowercase login email). Restart the PDF process. Keep these settings out of browser builds. Leave SIGN_LOCAL_BRIDGE unset unless a private proxy is listening on port 3815 inside the handler's network environment. No webhook is required. Review links use the existing Supabase share_links migration and /api/share route independently of SignuDoc.

Use a sample job and a test inbox you control. Open a new link in a private window, check the page order and **Review only**, then revoke it and reload. Prepare a test envelope and verify it remains a draft. If preparation fails, check the operator, company, PDF warnings and service availability. Check SignuDoc for an existing draft before retrying. Disable new requests by removing the signing key and restarting the PDF process. This does not revoke existing links or invitations.

### Generated document names

When you download a document or create a package, BuildTrack defaults to the job, linked customer, document type and number, for example **Oak Hill - Smith - Proposal - 42-2.pdf**. A layout uses its label. Missing customers are skipped. Unnumbered documents use their record ID and standalone packages use their package ID. Long names are shortened and unsafe filename characters are replaced. Check the name before sharing externally because it can identify the customer.

Custom package names, existing packages and previously saved files keep their names. No setup is required.
