# Home Improvement Contract

*This agreement is sample wording, not legal advice. Replace it with your own, checked by your lawyer, before you send it to anyone.*

This agreement is between {{company.name}} ("the Contractor") and {{customer.name}} ("the Owner") for {{job.name}}.

## The work

The Contractor will perform the work described in {{#document.name}}{{document.name}}{{/document.name}}{{^document.name}}the attached scope of work{{/document.name}}{{#job.address}} at {{job.address}}{{/job.address}}.

## Price

{{#agreement_price}}

The contract price is {{agreement_price.total}}. The table below shows how this price was calculated.

{{/agreement_price}}

{{block agreement_price}}

{{^agreement_price}}

The contract price is {{contract_summary.total}}. The table below shows how this price was calculated.

{{/agreement_price}}

{{^agreement_price}}

{{block contract_summary}}

{{/agreement_price}}

{{#payment_schedule}}

## Payments

The Owner will pay according to the schedule below. The Contractor will bill for each change order as the work is completed.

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

Any attached terms and conditions form part of this agreement.

## Signatures

The Owner and Contractor accept the scope, price and terms above.

{{block signatures}}

{{^signatures}}

Owner: \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_ Date: \_\_\_\_\_\_\_\_\_\_\_\_

Contractor: \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_ Date: \_\_\_\_\_\_\_\_\_\_\_\_

{{/signatures}}
