// Standard's pages (src/documents/pages.ts): the frame every page is drawn in, its stylesheet, a
// data page and a block for each data source core and the built-in plugins offer, and sample
// written pages. Its own module, so it loads only where pages are drawn or a kit is made: documents
// don't need it. A company's bundle uses these for any page file it doesn't have.
import type { PageFiles } from '../render';
import frame from './pages/page.mustache?raw';
import css from './pages.css?raw';
import coverLetter from './pages/cover-letter.md?raw';
import about from './pages/about.md?raw';
import terms from './pages/terms.md?raw';
import agreement from './pages/construction-agreement.md?raw';
import signaturesPage from './data-pages/signatures.mustache?raw';
import scopeByAreaPage from './data-pages/scope_by_area.mustache?raw';
import allowancesPage from './data-pages/allowances.mustache?raw';
import paymentSchedulePage from './data-pages/payment_schedule.mustache?raw';
import contractSummaryPage from './data-pages/contract_summary.mustache?raw';
import agreementPricePage from './data-pages/agreement_price.mustache?raw';
import billingSummaryPage from './data-pages/billing_summary.mustache?raw';
import jobSummaryPage from './data-pages/job_summary.mustache?raw';
import scheduleMilestonesPage from './data-pages/schedule_milestones.mustache?raw';
import signaturesBlock from './blocks/signatures.mustache?raw';
import scopeByAreaBlock from './blocks/scope_by_area.mustache?raw';
import allowancesBlock from './blocks/allowances.mustache?raw';
import paymentScheduleBlock from './blocks/payment_schedule.mustache?raw';
import contractSummaryBlock from './blocks/contract_summary.mustache?raw';
import agreementPriceBlock from './blocks/agreement_price.mustache?raw';
import billingSummaryBlock from './blocks/billing_summary.mustache?raw';
import jobSummaryBlock from './blocks/job_summary.mustache?raw';
import scheduleMilestonesBlock from './blocks/schedule_milestones.mustache?raw';

/** A file's last newline would print between table cells, so templates are read without it (as Standard's documents are). */
const template = (text: string) => text.replace(/\n$/, '');
const templates = (list: Record<string, string>) => Object.fromEntries(Object.entries(list).map(([k, v]) => [k, template(v)]));

export const STANDARD_PAGES: PageFiles = {
  frame: template(frame),
  css,
  written: { 'cover-letter': coverLetter, 'about': about, 'terms': terms, 'construction-agreement': agreement },
  data: templates({ signatures: signaturesPage, scope_by_area: scopeByAreaPage, allowances: allowancesPage, payment_schedule: paymentSchedulePage, agreement_price: agreementPricePage, contract_summary: contractSummaryPage, billing_summary: billingSummaryPage, job_summary: jobSummaryPage, schedule_milestones: scheduleMilestonesPage }),
  blocks: templates({ signatures: signaturesBlock, scope_by_area: scopeByAreaBlock, allowances: allowancesBlock, payment_schedule: paymentScheduleBlock, agreement_price: agreementPriceBlock, contract_summary: contractSummaryBlock, billing_summary: billingSummaryBlock, job_summary: jobSummaryBlock, schedule_milestones: scheduleMilestonesBlock }),
};
