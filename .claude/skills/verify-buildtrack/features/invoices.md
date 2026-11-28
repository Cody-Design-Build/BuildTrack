# Invoices and payments

Invoices lets a person see what has been billed on each job, open an invoice, and record money received against it; the invoice's status and balance follow the payments.

## Sub-features

- `invoice-list` lists invoices with status, amount, paid and balance, and totals what is outstanding.
- `invoice-open` opens an invoice with its lines and payments.
- `payment-record` records a payment (amount, date, method, reference).
- `payment-status` moves the invoice to `Partially paid` (or `Paid`) and updates the balance.

## How to get to it (user POV)

- Choose `Invoices` in the sidebar, then an invoice's link.
- `Open invoices` on Home links to the list.
- Open a job, then `Invoices` in its sections.
- On an invoice, `Record payment` (at the top, and again under `Payments`).

## Driving it with bt

Preconditions:

- Baseline run: `Invoice 8-2` (538 Market - Bathroom, Sam Ortiz) is `Sent`, amount `$15,753.13`, nothing paid.

- **List.** Run `bt goto /invoices` and `bt text --role row --name "Invoice 8-2"`. The row reads `Sent`, `$15,753.13`, and a balance of `$15,753.13`.
- **Open.** Run `bt click --role link --name "Invoice 8-2"`. `bt url` prints `/invoices/inv-j8-2`; the page shows `Invoice $15,753.13 Paid $0.00 Balance due $15,753.13` and `Nothing received yet`.
- **Open the payment form.** Run `bt click --role button --name "Record payment" --nth 0`. A dialog named `Record payment · Invoice 8-2` appears with `Amount received` filled with the full balance.
- **Enter a part payment.** Run `bt fill --in "dialog:Record payment" --label "Amount received" --value 5000` and `bt fill --in "dialog:Record payment" --label "Check number" --value 2217`. The confirm button now reads `Record $5,000.00`.
- **Record it.** Run `bt click --in "dialog:Record payment" --role button --name "Record $"`. `bt count --role dialog` prints `0`.
- **On the invoice.** Run `bt text`. It reads `Partially paid`, `Paid $5,000.00`, `Balance due $10,753.13`, and the payments table has a `Check` row with reference `2217`.
- **In the list.** Run `bt goto /invoices` and `bt text --role row --name "Invoice 8-2"`. The row reads `Partially paid`, paid `$5,000.00`, balance `$10,753.13`, and the summary line's outstanding total is $5,000 lower than at baseline (`$103,327 outstanding`).
- **Saved.** Run `bt db payments --where invoiceId=inv-j8-2`. One record: `amount` 5000, `method` `Check`, `reference` `2217`.
- **Proof.** Run `bt reload`, then `bt snapshot --in main --path invoices/payment-record.aria.txt`, `bt screenshot --path invoices/payment-record.png` and `bt errors`.

## Gotchas

- There are two `Record payment` buttons on an invoice; both open the same form. Use `--nth 0`, or a strict-mode error stops the click.
- The dialog's confirm button is named after the amount (`Record $5,000.00`); match it with `--name "Record $"`.
- `Partially paid`, `Overdue` and `Paid` are worked out from payments and dates. The status button still reads `Status: Sent`; assert the text beside it, not the button.
- A `Sent` invoice is locked: its lines can't be edited. Use a `Draft` invoice (sample `Invoice 12-3`) for line edits.
- Which invoices are overdue depends on today's date, so the overdue total is not a stable assertion.
