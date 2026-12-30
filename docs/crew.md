# Crew

Open **Crew** in Operations. Use **Contacts → People** to mark employees. Each employee needs one contact. Signing in is optional for workers. The employee flag gives no access to payroll.

In Ask Agent, type “Mark Avery Reed and Jordan Lee as employees.” The hosted Agent searches existing contacts, asks you to approve changes to unique matches and checks the saved employee flags. Give an email or another identifying detail if a name is ambiguous. This does not invite anyone or assign pay.

Ask Agent receives the visible Crew context, excluding private pay, access settings and notes. The daily page shares saved reports only.

## Manage Crew in chat

Open **Ask Agent** in the signed-in app with Crew and the [hosted Agent](agents.md) enabled. The Agent loads **Crew scheduling and hours** when needed. Deploy the app and Agent worker together. No extra connector or migration is required. The same job scope, approval permissions and payroll locks apply in chat. Crew records require an active app session.

Try a read first. Ask “Which scheduled shifts are missing reports this week?” Compare the names and dates with **Board → Both**. Then try requests like these with your own employees and jobs.

- “Copy last week’s schedule into empty days next week.”
- “Report six hours for Alex Chen at Oak Street yesterday and two at the shop.”
- “Correct Alex’s shop report to one hour because the crew left early.”
- “Delete the duplicate Oak Street report for Tuesday and keep the schedule.”
- “Show the payroll blockers for last week.” Payroll staff can also prepare worksheets, review rates and mappings, and reconcile documented payments. Owners can manage location grants.

Check requested changes in the review card. If several shifts match, specify the date, employee and site. After a connection failure, check **Review** for a draft before resubmitting. Refresh Crew if the screen is stale. If a tool is unavailable, check the active company, Crew permissions and worker version.

## Set up access

Owners can open **Crew → Settings**. Select a signed-in company member. Project managers schedule and submit hours for selected jobs. Grant non-job access separately for the shop or other sites. Time reviewers can also approve or return hours. Both roles see a lock on frozen time. Payroll staff and owners see all jobs, rates, worksheets and payments. Only owners grant access. Company admins need an explicit grant.

Match employees to Schedule team members to show upcoming project milestones on the board. A connection does not create hours. Open **Schedule → Crew assignments** to see upcoming shifts.

## Use the weekly board

Crew opens on **Board**. Each employee has a row and each day has a column. Use the arrows to move by week or **Today** to return. On phones, swipe the grid horizontally. Choose **Both**, **Scheduled** or **Worked** without leaving the week. Worked totals include drafts, submitted hours and approved time. Scheduled totals are separate.

- Click an empty cell. Today and earlier dates default to **Worked** in Both mode. Future dates can only be scheduled. Choose a location, enter hours such as 7.5 or 7:30, then **Submit hours** for review or **Save schedule**. A plan can have no hours.
- To add a second site, open a filled cell and choose **Log hours**. To submit a planned shift as shown, choose **Confirm worked**. For changes or plans without hours choose **Adjust hours** and save a draft. Use **Did not work** for an absence.
- Choose **Select cells**, tap the employee days and choose **Fill selection**. The same shift applies to each selected cell. Any future day makes the whole selection a schedule. **Copy previous week** previews the previous week’s visible assignments, skipping occupied target days. Copying never creates worked hours.
- To correct submitted time, open the cell in **Both** or **Worked**. Owners, payroll staff and time reviewers can choose **Edit hours**, enter a reason and **Save and resubmit**, or choose **Delete hours**, enter a reason and confirm. Deletion removes the hours from totals and keeps the cancelled record. The schedule stays intact. If interrupted, check for a draft before retrying. Project managers need a reviewer to correct submitted time. Return approved hours to draft first. Frozen hours remain locked.
- In Both or Worked, use **Review** to submit drafts, approve submitted hours or return unlocked entries with a reason. If submission is interrupted, check for drafts before retrying. Approval and payment are separate.
- **Filters & tools** includes grouping by job, employee and location filters, day and range views, advanced scheduling, timed hours with breaks, and **Daily entry** for reporting several employees at once. Daily entry still supports copying yesterday and using scheduled shifts. Select **Board** to return.

Dates use Pacific time. The board supports up to 31 days and 500 shifts per save. Location is recorded from the plan or report. BuildTrack does not track devices. If data changes while editing, refresh and review before retrying. New jobs need explicit grants for project managers and reviewers.

With a connected Agent, try “Report Alex Chen’s time yesterday, six hours at Oak Street and two at the shop.” Check the submitted rows in Worked. To test safely in the local sample workspace, schedule two fictional employees for last week, confirm one shift, then check that only that shift counts as worked. No additional installation or migration is required.

## Prepare payroll

Open an employee's **Crew profile** or **Payroll → Employee pay**. Enter the effective date and hourly rate in USD. Check the employee ID in Gusto before saving the link. Rate changes return affected, unfrozen approvals to review. Complete setup before removing the employee flag. Re-enable it if a former employee needs a correction.

Choose the period, schedule, payday and workweek start. Check work across all sites, including days outside a partial workweek. Resolve missing reports, mappings and rates. Classify overtime and double time manually. The estimate uses 1.5× and 2× the base rate. Check mixed rates, leave, adjustments and final amounts in Gusto. BuildTrack does not calculate withholding, determine applicable pay rules or send payroll.

Freeze the worksheet and download its private CSV for manual entry. A download never marks time paid. Reconcile each line against the register and payment evidence. Record the run reference, paid date, minutes, gross amount and evidence reference. Check partial days and reversals. Void only unused worksheets. A reversal preserves the original payment. Correct a paid wage difference in Gusto and retain the evidence. This release has no adjustment ledger or automatic job-cost posting.

## Storage and recovery

Live Crew data stays in the private database schema. Ordinary JSON backups and checkpoints exclude it. Preserve the private schema in database backups. Restoring or replacing shared contacts and jobs can break their links to Crew. Sample mode stores synthetic entries locally and clears them on sample reset. Use fictional data there.

If a rollout fails, disable the Crew plugin and roll back the app using the [release procedure](vps-releases.md). Keep the database tables. Disabling navigation does not revoke grants. Revoke staff access separately if needed.

### Employee profiles

Open an employee’s name on the Crew board, then choose Edit. Enter a job title independently of any outside company role. An administrator can connect an existing team profile with the same work email. Saving shares the employee’s name, title and phone with Team & Members. A blank phone or title initially uses the teammate’s value. Disconnect before changing email. An employee can work without a login. Linking does not change invitations, permissions or payroll. Crew → Settings controls schedule connections separately.
