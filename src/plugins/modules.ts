// BuildTrack ships this module as a unit. Keys are stable source plugin IDs.
// The labels describe capabilities, including those implemented by shared financial code.
export const constructionERP = {
  name: 'Construction ERP',
  features: {
    'buildtrack.jobs': ['Jobs'],
    'buildtrack.budgets': ['Estimating', 'Budgets', 'Cost codes', 'Proposals', 'Change orders'],
    'buildtrack.records': ['Catalog', 'Financial reports'],
    'buildtrack.bids': ['Bids'],
    'buildtrack.bills': ['Bills'],
    'buildtrack.expenses': ['Expenses'],
    'buildtrack.invoices': ['Invoices', 'Payments'],
    'buildtrack.costing': ['Job costing'],
  },
};

export const inConstructionERP = (id: string) => Object.prototype.hasOwnProperty.call(constructionERP.features, id);
