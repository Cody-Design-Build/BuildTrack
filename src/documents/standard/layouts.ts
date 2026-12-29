// Standard's package layouts (src/core/documents/package.ts): a document sent with pages around it,
// one PDF. The files' text, read as a company's layouts/<name>.json are; a company's version with
// layouts of its own uses those instead, and one without any uses these.
import proposalContract from './layouts/proposal-contract.json?raw';
import changeOrderAgreement from './layouts/change-order-agreement.json?raw';

export const STANDARD_LAYOUT_FILES: Record<string, string> = {
  'proposal-contract': proposalContract,
  'change-order-agreement': changeOrderAgreement,
};
