# Budgets

Budgets lets a person start a proposal or change order for a job, build it from priced lines, and see cost, price and margin add up as they type.

## Sub-features

- `budget-create` starts a proposal for a chosen job.
- `budget-line` adds a line and prices it (quantity, unit cost, markup).
- `budget-totals` shows the cost, price and margin of the whole budget.
- `budget-status-menu` offers the statuses a budget can move to.

## How to get to it (user POV)

- Choose `Budgets` in the sidebar, pick a job in `Job for a new budget`, then `New budget`.
- Open a job, then `Budgets` in its sections.
- Open an existing budget from the Budgets list.

## Driving it with bt

Preconditions:

- Baseline run. The recipe uses the sample job `235 Cedar - Pocket Door`.

- **Choose the job.** Run `bt goto /budgets` and `bt select --label "Job for a new budget" --value "235 Cedar - Pocket Door"`. The `New budget` button becomes enabled.
- **Start a proposal.** Run `bt click --role button --name "New budget"`, then `bt click --role menuitem --name Proposal`. `bt url` prints `/budgets/<id>`; the heading starts with `Proposal`, the status button reads `Status: Draft. Change status`, and the page says `No lines yet`.
- **Add a line.** Run `bt click --role button --name "Add first item"`. A table appears with a group row `General` and a row `New item`.
- **Name and price it.** Run `bt fill --label "Item name" --value "Verify pocket door kit"`, then `bt fill --in "row:Verify pocket door kit" --label Quantity --value 10`, `bt fill --in "row:Verify pocket door kit" --label "Unit cost" --value 100` and `bt press --key Tab`.
- **Totals.** Run `bt text --text "Cost $"`. It reads `Cost $1,000·Price $1,200·Margin 16.7%` (the default markup is 20%).
- **Saved.** Run `bt db budgetLines --where "name=Verify pocket door kit"`. One record with `quantity` 10, `unitCost` 100, `markup` 20 and the new budget's id in `budgetId`.
- **Status menu.** Run `bt click --role button --name "Change status"`, then `bt snapshot --role menu`. It lists `Draft`, `Sent`, and `Approved`, `Declined`, `Void` disabled. Run `bt press --key Escape`.
- **Second view.** Run `bt goto /budgets` and `bt fill --label "Search budgets" --value "235 Cedar"`. The table has a row for the new proposal at `$1,200`.
- **Proof.** Run `bt reload`, then `bt snapshot --in main --path budgets/budget-line.aria.txt`, `bt screenshot --path budgets/budget-line.png` and `bt errors`.

## Gotchas

- `New budget` opens a menu (Proposal or Change Order), not the budget. While any menu is open the rest of the page is hidden from the accessibility tree, so `bt snapshot --in main` times out: snapshot without `--in`, or close the menu with `bt press --key Escape`.
- A line's fields save as you leave them: press `Tab` (or click elsewhere) before reading totals.
- Marking a budget `Sent` locks its lines, and approving goes through a signing step. Don't change status in a recipe that still needs to edit lines.
- The budget number is assigned by the app; assert the title starts with `Proposal`, not an exact number.
- Customer documents (the `Document` view and `Print / PDF`) are always black on white, whatever the theme.
