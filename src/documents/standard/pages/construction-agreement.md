# Construction agreement

*This agreement is sample wording, not legal advice. Replace it with your own, checked by your lawyer, before you send it to anyone.*

This agreement is between {{company.name}} ("the Contractor") and {{customer.name}} ("the Owner") for {{job.name}}.

## The work

The Contractor will do the work described in the documents listed below, at {{job.address}}.

## Price

{{#agreement_price}}

The contract price is {{agreement_price.total}}. It is made up of the following.

{{/agreement_price}}

{{block agreement_price}}

{{^agreement_price}}

The contract price is {{contract_summary.total}}. It is made up of the following.

{{/agreement_price}}

{{^agreement_price}}

{{block contract_summary}}

{{/agreement_price}}

{{#payment_schedule}}

## Payments

The approved proposal is paid as follows. Each change order is billed as its work is done.

{{/payment_schedule}}

{{block payment_schedule}}

{{#allowances.items.length}}

## Allowances

The price includes these allowances. The difference between an allowance and the cost of what is chosen is settled by change order.

{{/allowances.items.length}}

{{block allowances}}

## Schedule

{{#job.start}}Work is planned to start on {{job.start}}{{#job.end}} and to finish by {{job.end}}{{/job.end}}. {{/job.start}}Dates may move with weather, changes and the supply of materials, and the Contractor will keep the Owner informed.

## Terms

The terms and conditions attached are part of this agreement.

## Signatures

By signing, the Owner and the Contractor agree to this agreement and its terms.

{{block signatures}}

{{^signatures}}

Owner: \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_ Date: \_\_\_\_\_\_\_\_\_\_\_\_

Contractor: \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_ Date: \_\_\_\_\_\_\_\_\_\_\_\_

{{/signatures}}
