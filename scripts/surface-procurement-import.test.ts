// Synthetic unit tests for the generic CDB Surface -> BuildTrack Procurement importer.
// Zero company-specific IDs or real records.
// Run with `node scripts/agent-test.mjs scripts/surface-procurement-import.test.ts`.
import { readBackup, seed } from '../src/seed';
import {
  formatSurfaceImportAudit,
  importSurfaceProcurement,
  type SurfaceImportSource,
} from '../src/plugins/procurement/surface-import';
import type { ProcurementDb } from '../src/plugins/procurement/types';

let failed = 0;
function check(what: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || !detail ? '' : `: ${detail}`}`);
}

const TODAY = '2026-12-03';

// ── 1. Raw Surface { types, records } snapshot with field IDs, forward + reverse links, deleted rows ──
{
  const baseDb = seed() as ProcurementDb;
  const origSelCount = baseDb.selections.length;
  const origOrdCount = baseDb.orders.length;

  const rawSnapshot: SurfaceImportSource = {
    types: [
      {
        id: 't_sel',
        key: 'selection',
        fields: [
          { id: 'f_job', key: 'job' },
          { id: 'f_area', key: 'area' },
          { id: 'f_trade', key: 'trade' },
          { id: 'f_prod', key: 'product' },
          { id: 'f_fin', key: 'finish' },
          { id: 'f_qty', key: 'quantity' },
          { id: 'f_unit', key: 'unit' },
          { id: 'f_price', key: 'reference_price' },
          { id: 'f_sup', key: 'supplier' },
          { id: 'f_url', key: 'product_link' },
          { id: 'f_st', key: 'order_status' },
          { id: 'f_by', key: 'ordered_by' },
          { id: 'f_need', key: 'needed_on_site' },
          { id: 'f_eta', key: 'expected_delivery' },
          { id: 'f_ords', key: 'orders' },
          { id: 'f_notion', key: 'notion_url' },
        ],
      },
      {
        id: 't_ord',
        key: 'order',
        fields: [
          { id: 'fo_job', key: 'job' },
          { id: 'fo_st', key: 'status' },
          { id: 'fo_sup', key: 'supplier' },
          { id: 'fo_con', key: 'contact' },
          { id: 'fo_q', key: 'quote_number' },
          { id: 'fo_dt', key: 'ordered' },
          { id: 'fo_eta', key: 'expected_delivery' },
          { id: 'fo_po', key: 'order_number' },
          { id: 'fo_sub', key: 'subtotal' },
          { id: 'fo_tax', key: 'tax' },
          { id: 'fo_ship', key: 'shipping' },
          { id: 'fo_tot', key: 'total' },
          { id: 'fo_sels', key: 'selections' },
        ],
      },
    ],
    records: [
      // Target job Order (matched to existing sample account 'v1' = Stoneworks Tile Co.)
      {
        id: 'ordA1',
        type_id: 't_ord',
        title: 'Synthetic Tile & Trim Order',
        body: 'Carrier: Acme Freight #1234',
        updated_at: '2026-12-01T10:00:00Z',
        deleted_at: null,
        fields: {
          fo_job: ['surf_job_1'],
          fo_st: 'Partially received',
          fo_sup: 'Stoneworks Tile', // suffix-stripped match to 'Stoneworks Tile Co.'
          fo_con: 'Unknown Rep',
          fo_q: 'Q-900',
          fo_dt: '2026-11-15',
          fo_eta: '2026-12-20',
          fo_po: 'PO-900',
          fo_sub: 2000,
          fo_tax: 185,
          fo_ship: 95,
          fo_sels: ['selA1', 'selA2'], // reverse link!
        },
      },
      // Order belonging to a different Surface job (must be filtered out)
      {
        id: 'ordOther',
        type_id: 't_ord',
        title: 'Other Job Order',
        body: '',
        deleted_at: null,
        fields: { fo_job: ['surf_job_other'], fo_st: 'Ordered' },
      },
      // Soft-deleted Order (must be skipped)
      {
        id: 'ordDeleted',
        type_id: 't_ord',
        title: 'Deleted Order',
        body: '',
        deleted_at: '2026-11-20T00:00:00Z',
        fields: { fo_job: ['surf_job_1'], fo_st: 'Ordered' },
      },
      // Selection 1: forward link overlaps reverse link (must dedupe!), curly apostrophe in area, fuzzy ETA
      {
        id: 'selA1',
        type_id: 't_sel',
        title: 'Synthetic Shower Valve',
        body: 'Valve body on site; trim backordered.',
        updated_at: '2026-12-01T11:00:00Z',
        deleted_at: null,
        fields: {
          f_job: ['surf_job_1'],
          f_area: 'Kids\u2019 Bath', // smart apostrophe
          f_trade: 'Plumbing',
          f_prod: 'Synth-V100',
          f_fin: 'Brushed Nickel',
          f_qty: 2,
          f_unit: 'set',
          f_price: 890,
          f_sup: 'Stoneworks Tile Co.',
          f_url: 'https://example.com/v100',
          f_st: 'Partially received',
          f_by: 'Contractor',
          f_need: '2026-12-10',
          f_eta: '2026-12-15', // independent from ordA1's 2026-12-20!
          f_ords: ['ordA1'], // overlaps reverse link -> must dedupe to ['sf-ord-ordA1']
          f_notion: 'https://notion.so/example-selA1',
        },
      },
      // Selection 2: only linked via Order's reverse link, unmatched supplier text fallback, fuzzy ETA string
      {
        id: 'selA2',
        type_id: 't_sel',
        title: 'Synthetic Niche Mosaic',
        body: 'Special order glass.',
        deleted_at: null,
        fields: {
          f_job: ['surf_job_1'],
          f_area: 'Master Bath',
          f_trade: 'Tile',
          f_sup: 'Boutique Glass Studio',
          f_st: 'Not ordered',
          f_by: 'Designer',
          f_need: '2026-12-12',
          f_eta: 'Dec 18-24', // fuzzy string -> must NOT invent date, move to notes!
        },
      },
    ],
  };

  const res = importSurfaceProcurement(baseDb, rawSnapshot, {
    targetJobId: 'j12',
    surfaceJobId: 'surf_job_1',
    today: TODAY,
  });

  check('Filters by surfaceJobId and skips soft-deleted records',
    res.selections.length === 2 && res.orders.length === 1);

  check('Non-destructively preserves all pre-existing BuildTrack records',
    res.db.selections.length === origSelCount + 2 &&
    res.db.orders.length === origOrdCount + 1 &&
    res.db.jobs.length === baseDb.jobs.length);

  const ord1 = res.orders[0];
  check('Deterministic order ID, auto-calculated total, matched Account + preserved supplierName',
    ord1.id === 'sf-ord-ordA1' &&
    ord1.jobId === 'j12' &&
    ord1.status === 'Partially received' &&
    ord1.supplierId === 'v1' &&
    ord1.supplierName === 'Stoneworks Tile' &&
    ord1.contactId === undefined &&
    ord1.contactName === 'Unknown Rep' &&
    ord1.total === 2280 &&
    ord1.orderDate === '2026-11-15' &&
    ord1.expectedDelivery === '2026-12-20');

  const sel1 = res.selections.find((s) => s.id === 'sf-sel-selA1')!;
  check('Selection maps curly apostrophe, deduplicates forward+reverse links, preserves independent ETA & sourceUrl',
    sel1.area === "Kids' Bath" &&
    sel1.orderStatus === 'Partially received' &&
    sel1.orderIds.join(',') === 'sf-ord-ordA1' &&
    sel1.expectedDelivery === '2026-12-15' && // NOT overwritten by ord1's 2026-12-20
    sel1.sourceUrl === 'https://notion.so/example-selA1' &&
    sel1.supplierId === 'v1');

  const sel2 = res.selections.find((s) => s.id === 'sf-sel-selA2')!;
  check('Selection inherits reverse order link, preserves unmatched supplierName, moves fuzzy date to notes',
    sel2.orderIds.join(',') === 'sf-ord-ordA1' &&
    sel2.supplierId === undefined &&
    sel2.supplierName === 'Boutique Glass Studio' &&
    sel2.expectedDelivery === undefined &&
    sel2.notes.includes('Dec 18-24'));

  // Re-running import is 100% idempotent
  const rerun = importSurfaceProcurement(res.db, rawSnapshot, {
    targetJobId: 'j12',
    surfaceJobId: 'surf_job_1',
    today: TODAY,
  });
  check('Re-running importer is idempotent (updates in place, zero duplicates)',
    rerun.db.selections.length === res.db.selections.length &&
    rerun.db.orders.length === res.db.orders.length &&
    rerun.audit.selectionsUpdated === 2 &&
    rerun.audit.ordersUpdated === 1);

  // Validated backup round-trip
  const parsed = readBackup(JSON.stringify(res.db)) as ProcurementDb;
  check('Merged backup round-trips cleanly through BuildTrack readBackup()',
    parsed.selections.some((s) => s.id === 'sf-sel-selA1') &&
    parsed.orders.some((o) => o.id === 'sf-ord-ordA1'));

  // Markdown audit report
  const md = formatSurfaceImportAudit(res);
  check('Audit report includes counts, matched & unmatched suppliers, at-risk summary, and warnings',
    md.includes('Selections imported | 2') &&
    md.includes('Orders imported | 1') &&
    md.includes('Stoneworks Tile Co.') &&
    md.includes('Boutique Glass Studio') &&
    md.includes('At-Risk Selections (2)') &&
    md.includes('Warnings'));
}

// ── 2. Pre-keyed { selections, orders } export shape ─────────────────────────────────────────
{
  const baseDb = seed() as ProcurementDb;
  const keyed: SurfaceImportSource = {
    orders: [
      {
        id: 'kOrd1',
        title: 'Keyed Order',
        body: 'Will-call',
        fields: { status: 'Ordered', supplier: 'Valley Plumbing', order_number: 'PO-K1', total: 500 },
      },
    ],
    selections: [
      {
        id: 'kSel1',
        title: 'Keyed Faucet',
        body: '',
        fields: { area: 'Kitchen', trade: 'Plumbing', order_status: 'Ordered', ordered_by: 'Contractor', orders: ['kOrd1'] },
      },
    ],
  };
  const res = importSurfaceProcurement(baseDb, keyed, { targetJobId: 'j6', targetProjectId: 'p1', today: TODAY });
  check('Pre-keyed { selections, orders } source imports cleanly with targetProjectId',
    res.selections.length === 1 &&
    res.selections[0].projectId === 'p1' &&
    res.selections[0].orderIds.join(',') === 'sf-ord-kOrd1' &&
    res.orders[0].supplierId === 'v5');
}

if (failed > 0) {
  console.error(`\n${failed} surface-procurement import test(s) failed.`);
  process.exit(1);
}
console.log('\nAll surface-procurement import tests passed.');
