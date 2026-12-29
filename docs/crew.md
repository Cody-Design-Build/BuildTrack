# Crew

Open **Crew** in Operations. Use **Contacts → People** to mark employees. Each employee needs one contact. Signing in is optional for workers. The employee flag gives no access to payroll.

In Ask Agent, type “Mark Avery Reed and Jordan Lee as employees.” The hosted Agent searches existing contacts, asks you to approve changes to unique matches and checks the saved employee flags. Give an email or another identifying detail if a name is ambiguous. This does not invite anyone or assign pay.

On the Crew board, Ask Agent follows the visible date range and filters. Expand the page summary to review the roster, sites and time entries before sending. Pay, access settings, contact details and notes are excluded. Pin freezes the current snapshot. Choose Follow current page to see later changes.

## Set up access

Owners can open **Crew → Access**. Select a signed-in company member. Project managers schedule and submit hours for selected jobs. Grant non-job access separately for the shop or other sites. Time reviewers can also approve or return hours. Both roles see a lock on frozen time. Payroll staff and owners see all jobs, rates, worksheets and payments. Only owners grant access. Company admins need an explicit grant.

Match employees to Schedule team members to show upcoming project milestones on the board. A connection does not create hours. Open **Schedule → Crew assignments** to see upcoming shifts.

## Plan the week and enter time

1. Choose **Schedule crew**. Set a date range and weekdays, choose a job or enter a site, and select employees. Adjust individual rows. Review conflicts before saving. To move one assignment, open its day and edit it.
2. Open an assignment and choose **Confirm worked** or **Did not work**. Confirming opens an editable draft. For unscheduled time choose **Log hours**. Enter the day worked, even for a late report. Use **Add site** to split the day. Enter 7.5 or 7:30 for seven and a half hours. Timed overnight work splits at midnight. Choose which day includes the break.
3. Use **Review** to submit drafts and approve submitted rows. Return unlocked time to draft with a reason. Review entries on a job's Crew tab or filter the board by employee or site. The board uses Pacific dates, shows up to 31 days at a time and accepts up to 500 rows per save. Refresh after other users make changes. A stale save is rejected.
4. Location reflects a plan or a report. BuildTrack does not track devices.

## Prepare payroll

Open an employee's **Crew profile** or **Payroll → Employee pay**. Enter the effective date and hourly rate in USD. Check the employee ID in Gusto before saving the link. Rate changes return affected, unfrozen approvals to review. Complete setup before removing the employee flag. Re-enable it if a former employee needs a correction.

Choose the period, schedule, payday and workweek start. Check work across all sites, including days outside a partial workweek. Resolve missing reports, mappings and rates. Classify overtime and double time manually. The estimate uses 1.5× and 2× the base rate. Check mixed rates, leave, adjustments and final amounts in Gusto. BuildTrack does not calculate withholding, determine applicable pay rules or send payroll.

Freeze the worksheet and download its private CSV for manual entry. A download never marks time paid. Reconcile each line against the register and payment evidence. Record the run reference, paid date, minutes, gross amount and evidence reference. Check partial days and reversals. Void only unused worksheets. A reversal preserves the original payment. Correct a paid wage difference in Gusto and retain the evidence. This release has no adjustment ledger or automatic job-cost posting.

## Storage and recovery

Live Crew data stays in the private database schema. Ordinary JSON backups and checkpoints exclude it. Preserve the private schema in database backups. Restoring or replacing shared contacts and jobs can break their links to Crew. Sample mode stores synthetic entries locally and clears them on sample reset. Use fictional data there.

If a rollout fails, disable the Crew plugin and roll back the app using the [release procedure](vps-releases.md). Keep the database tables. Disabling navigation does not revoke grants. Revoke staff access separately if needed.

### Employee profiles

Open an employee’s name on the Crew board, then choose Edit. Enter a job title independently of any outside company role. An administrator can connect an existing team profile with the same work email. Saving shares the employee’s name, title and phone with Team & Members. A blank phone or title initially uses the teammate’s value. Disconnect before changing email. An employee can work without a login. Linking does not change invitations, permissions or payroll. Crew → Access controls schedule connections separately.
