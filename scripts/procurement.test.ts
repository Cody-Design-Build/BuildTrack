// Procurement plugin domain rules, all 5 invariants, MCP tools end-to-end, and plugin toggle-off behavior.
// Run with `node scripts/agent-test.mjs scripts/procurement.test.ts`.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import type { Db } from '../src/data';
import { ALL_LISTS, readyDb, seed } from '../src/seed';
import { activeOf, normalizeChoices } from '../src/plugins/activation';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { allBases } from '../src/plugins/installed';
import { mcpHandlerFor } from '../src/agent/http';
import { FilesRefused, type AgentContext } from '../src/agent/sdk';
import {
  atRiskReasons,
  buildOrder,
  buildSelection,
  createOrderFromSelections,
  deleteOrder,
  deleteSelection,
  isAtRisk,
  linkSelectionOrder,
  orderTotal,
  ordersForSelection,
  putOrder,
  putSelection,
  removePartyFromProcurement,
  selectionsForOrder,
  supplierLabel,
  whyNotOrder,
  whyNotSelection,
} from '../src/plugins/procurement/rules';
import type { Order, ProcurementDb, Selection } from '../src/plugins/procurement/types';
import {
  buildPrintSheetData,
  DEFAULT_PRINT_SHEET_OPTIONS,
  PRINT_SHEET_LAYOUTS,
  renderPrintSheetHtml,
} from '../src/plugins/procurement/print-sheets';
import {
  buildLookups,
  collectGroupItems,
  collectGroupKeys,
  groupOrders,
  groupSelections,
  PROCUREMENT_VIEW_PRESETS,
  sortOrders,
  sortSelections,
} from '../src/plugins/procurement/grouping';

let failed = 0;
function check(what: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || !detail ? '' : `: ${detail}`}`);
}

const seedDb = () => seed() as ProcurementDb;

// ── 1. Sample data & readyDb isolation ───────────────────────────────────────────────────────
{
  const db = seedDb();
  check('ALL_LISTS includes selections and orders from procurement base',
    ALL_LISTS.includes('selections') && ALL_LISTS.includes('orders'));
  check('seed() populates sample selections and orders',
    db.selections.length >= 6 && db.orders.length >= 4);
  check('every sample selection passes whyNotSelection',
    db.selections.every((s) => !whyNotSelection(db, s)));
  check('every sample order passes whyNotOrder',
    db.orders.every((o) => !whyNotOrder(db, o)));

  const own = readyDb({ companyName: 'Custom Builder LLC' }) as ProcurementDb;
  check('a company without sample jobs gets empty selections and orders lists',
    Array.isArray(own.selections) && own.selections.length === 0 &&
    Array.isArray(own.orders) && own.orders.length === 0);
}

// ── 2. Domain invariants (all 5) ─────────────────────────────────────────────────────────────
{
  const db = seedDb();
  const TODAY = '2026-12-03';

  // Invariant 1 & 5: Partially received != Received; At-risk detection
  const partialLate = buildSelection({
    title: 'Shower Tile',
    orderStatus: 'Partially received',
    neededOnSite: '2026-12-10',
    expectedDelivery: '2026-12-15',
  });
  check('Partially received with ETA > neededOnSite is still flagged At Risk (not treated as Received)',
    isAtRisk(partialLate, TODAY) && atRiskReasons(partialLate, TODAY).includes('ETA after needed on site'));

  const receivedLate = buildSelection({ ...partialLate, orderStatus: 'Received' });
  check('Received selection is never flagged At Risk', !isAtRisk(receivedLate, TODAY));

  const cancelledBlocked = buildSelection({
    title: 'Cancelled item',
    orderStatus: 'Cancelled',
    neededOnSite: '2026-12-04',
  });
  check('Cancelled selection is never flagged At Risk', !isAtRisk(cancelledBlocked, TODAY));

  const blocked = buildSelection({ title: 'Blocked range', orderStatus: 'Blocked' });
  check('Blocked selection is always flagged At Risk', isAtRisk(blocked, TODAY));

  const urgentNotOrdered = buildSelection({
    title: 'Urgent sconces',
    orderStatus: 'Not ordered',
    neededOnSite: '2026-12-17', // exactly 14 days from 2026-12-03
  });
  check('Not ordered within 14 days (inclusive) is flagged At Risk', isAtRisk(urgentNotOrdered, TODAY));

  const orderStartedSoon = buildSelection({
    title: 'Started cabinet hardware',
    orderStatus: 'Order started',
    neededOnSite: '2026-12-10',
  });
  check('Order started within 14 days is flagged At Risk', isAtRisk(orderStartedSoon, TODAY));

  const safe15Days = buildSelection({
    title: 'Far out faucet',
    orderStatus: 'Not ordered',
    neededOnSite: '2026-12-18', // 15 days out
  });
  check('Not ordered 15 days out is NOT flagged At Risk', !isAtRisk(safe15Days, TODAY));

  const orderedSoonOnTime = buildSelection({
    title: 'Ordered valve on time',
    orderStatus: 'Ordered',
    neededOnSite: '2026-12-10',
    expectedDelivery: '2026-12-09',
  });
  check('Ordered selection with ETA <= neededOnSite is NOT flagged At Risk', !isAtRisk(orderedSoonOnTime, TODAY));

  // Invariant 2: Independent dates & strict validation
  const noDates = buildSelection({ title: 'Pending spec', notes: 'Est. Dec 10–18' });
  check('Unknown dates stay undefined while ranges live in notes',
    noDates.neededOnSite === undefined && noDates.expectedDelivery === undefined && noDates.notes === 'Est. Dec 10–18');
  check('Invalid date strings are refused by whyNotSelection',
    whyNotSelection(db, { title: 'Bad date', expectedDelivery: 'Dec 10-18' }) !== '' &&
    whyNotSelection(db, { title: 'Bad calendar date', neededOnSite: '2026-02-30' }) !== '');

  // Invariant 3: Zero automatic ETA rollup between Orders and Selections
  const ord = buildOrder({ title: 'Fixture PO', jobId: 'j12', expectedDelivery: '2026-12-20', subtotal: 1000, tax: 92.5, shipping: 50 });
  check('orderTotal auto-calculates subtotal + tax + shipping when total omitted', orderTotal(ord) === 1142.5 && ord.total === 1142.5);
  let next = putOrder(db, ord);
  const sel = buildSelection({
    title: 'Wall Sconce',
    jobId: 'j12',
    neededOnSite: '2026-12-15',
    expectedDelivery: '2026-12-12',
    orderIds: [ord.id],
  });
  next = putSelection(next, sel);
  // Now move the Order ETA forward and confirm Selection ETA did NOT move
  next = putOrder(next, buildOrder({ title: ord.title, expectedDelivery: '2027-01-10' }, ord));
  const selAfterOrderEdit = next.selections.find((s) => s.id === sel.id)!;
  check('Updating Order.expectedDelivery never silently overwrites Selection.expectedDelivery',
    selAfterOrderEdit.expectedDelivery === '2026-12-12' && selAfterOrderEdit.neededOnSite === '2026-12-15');

  // Invariant 4: Single source of truth for Selection <-> Order links + deleteOrder cleanup
  check('selectionsForOrder derives linked selections from Selection.orderIds',
    selectionsForOrder(next, ord.id).map((s) => s.id).join(',') === sel.id);
  check('ordersForSelection resolves linked orders',
    ordersForSelection(next, selAfterOrderEdit).map((o) => o.id).join(',') === ord.id);

  const afterDelOrder = deleteOrder(next, ord.id);
  check('deleteOrder removes order and strips its id from linked selections',
    !afterDelOrder.orders.some((o) => o.id === ord.id) &&
    afterDelOrder.selections.find((s) => s.id === sel.id)!.orderIds.length === 0);

  // Bulk createOrderFromSelections
  const bulk = createOrderFromSelections(db, ['sel_sample_2', 'sel_sample_3'], { orderNumber: 'PO-BULK-1' });
  check('createOrderFromSelections inherits shared job & supplier and links all selected items',
    bulk.order.jobId === 'j12' &&
    bulk.order.supplierId === 'v5' &&
    bulk.db.selections.find((s) => s.id === 'sel_sample_2')!.orderIds.includes(bulk.order.id) &&
    bulk.db.selections.find((s) => s.id === 'sel_sample_3')!.orderIds.includes(bulk.order.id));

  // removeParty preserves supplierName fallback
  const afterPartyDel = removePartyFromProcurement(db, 'v5');
  const sel3 = afterPartyDel.selections.find((s) => s.id === 'sel_sample_3')!;
  const ord2 = afterPartyDel.orders.find((o) => o.id === 'ord_sample_2')!;
  check('removePartyFromProcurement clears supplierId while preserving supplierName fallback',
    sel3.supplierId === undefined &&
    sel3.supplierName === 'Valley Plumbing' &&
    supplierLabel(afterPartyDel, sel3) === 'Valley Plumbing' &&
    ord2.supplierId === undefined &&
    ord2.supplierName === 'Valley Plumbing');

  // deleteSelection leaves orders intact
  const afterDelSel = deleteSelection(db, 'sel_sample_1');
  check('deleteSelection removes selection without deleting linked order',
    !afterDelSel.selections.some((s) => s.id === 'sel_sample_1') &&
    afterDelSel.orders.some((o) => o.id === 'ord_sample_1'));

  // linkSelectionOrder idempotency
  const linkedTwice = linkSelectionOrder(linkSelectionOrder(db, 'sel_sample_5', 'ord_sample_1', 'add'), 'sel_sample_5', 'ord_sample_1', 'add');
  check('linkSelectionOrder add is idempotent and remove detaches cleanly',
    linkedTwice.selections.find((s) => s.id === 'sel_sample_5')!.orderIds.filter((id) => id === 'ord_sample_1').length === 1 &&
    linkSelectionOrder(linkedTwice, 'sel_sample_5', 'ord_sample_1', 'remove')
      .selections.find((s) => s.id === 'sel_sample_5')!.orderIds.length === 0);
}

// ── 3. Real MCP client tests + Toggle-off isolation ──────────────────────────────────────────
type Store = { db: Db };

async function connect(store: Store) {
  const ctx = async (): Promise<AgentContext> => ({
    db: store.db,
    plugins: activeOf(allBases(PLUGIN_BASES, store.db), normalizeChoices(store.db.plugins)),
    company: { id: 'c1', name: store.db.companyName },
    user: { email: 'dana@example.com', name: 'Dana Cole' },
    save: async (next) => void (store.db = next),
    rpc: async () => null as never,
    history: async () => [],
    hasPdf: false,
    pdf: async () => { throw new Error('No PDF'); },
    templates: async () => { throw new Error('No templates'); },
    files: async () => { throw new FilesRefused('not_configured', 'No files'); },
  });

  const fetch = async (url: string | URL, init?: RequestInit) =>
    mcpHandlerFor(await ctx()).fetch(new Request(url, init));
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch });
  const client = new Client({ name: 'procurement-test', version: '1.0.0' });
  await client.connect(transport);
  const skills = new SkillsClient(client);
  return {
    client,
    skills,
    call: async (name: string, args: Record<string, unknown> = {}) => {
      const res = await client.callTool({ name, arguments: args });
      const text = (res.content as { type: string; text?: string }[])[0]?.text ?? '';
      return { isError: Boolean(res.isError), data: text ? JSON.parse(text) : null, text };
    },
    close: () => client.close(),
  };
}

const PROCUREMENT_TOOLS = [
  'list_selections',
  'create_selection',
  'update_selection',
  'delete_selection',
  'list_orders',
  'create_order',
  'update_order',
  'delete_order',
  'link_selection_order',
];

async function runMcpTests() {
  const store: Store = { db: seed() };
  const mcp = await connect(store);

  const tools = (await mcp.client.listTools()).tools.map((t) => t.name);
  check('MCP exposes all 9 procurement tools when plugin is on',
    PROCUREMENT_TOOLS.every((t) => tools.includes(t)),
    `missing: ${PROCUREMENT_TOOLS.filter((t) => !tools.includes(t)).join(', ')}`);

  const skillList = await mcp.skills.list();
  check('MCP exposes tracking-procurement skill when plugin is on',
    skillList.skills.some((s) => s.frontmatter?.name === 'tracking-procurement'));

  // list_selections with atRiskOnly
  const listed = await mcp.call('list_selections', { jobId: 'j12', atRiskOnly: true });
  check('list_selections filters by jobId and atRiskOnly',
    !listed.isError && listed.data.count >= 3 && listed.data.selections.every((s: Selection & { atRisk: boolean }) => s.jobId === 'j12' && s.atRisk));

  // create_selection
  const createdSel = await mcp.call('create_selection', {
    title: 'Powder Room Mirror',
    jobId: 'j12',
    area: 'Guest Bath',
    trade: 'Hardware',
    product: 'Rejuvenation Oval Mirror',
    finish: 'Aged Brass',
    quantity: 1,
    unit: 'ea',
    orderStatus: 'Not ordered',
    orderedBy: 'Designer',
    neededOnSite: '2026-12-28',
    notes: 'Est. ship window Dec 18–24',
  });
  check('create_selection persists new selection via MCP',
    !createdSel.isError && createdSel.data.id.startsWith('sel_') && createdSel.data.title === 'Powder Room Mirror');
  const selId = createdSel.data.id as string;

  // create_order linked to selId
  const createdOrd = await mcp.call('create_order', {
    title: 'Guest Bath Mirror & Hardware PO',
    jobId: 'j12',
    status: 'Ordered',
    supplierName: 'Rejuvenation',
    orderNumber: 'PO-12-99',
    expectedDelivery: '2026-12-22',
    subtotal: 450,
    shipping: 35,
    selectionIds: [selId],
  });
  check('create_order persists order, computes total, and links selectionIds',
    !createdOrd.isError &&
    createdOrd.data.computedTotal === 485 &&
    createdOrd.data.linkedSelectionCount === 1 &&
    createdOrd.data.linkedSelections[0].id === selId);
  const ordId = createdOrd.data.id as string;

  // update_order ETA must NOT overwrite selection ETA
  const updatedOrd = await mcp.call('update_order', {
    orderId: ordId,
    expectedDelivery: '2026-12-30',
    status: 'Shipped',
  });
  check('update_order updates status and ETA without rolling ETA onto linked selection',
    !updatedOrd.isError &&
    updatedOrd.data.status === 'Shipped' &&
    updatedOrd.data.linkedSelections[0].expectedDelivery === null);

  // update_selection to Partially received with its own ETA
  const updatedSel = await mcp.call('update_selection', {
    selectionId: selId,
    orderStatus: 'Partially received',
    expectedDelivery: '2026-12-29',
  });
  check('update_selection sets Partially received and flags At Risk when ETA > neededOnSite',
    !updatedSel.isError && updatedSel.data.orderStatus === 'Partially received' && updatedSel.data.atRisk === true);

  // link_selection_order remove + add
  const unlinked = await mcp.call('link_selection_order', { selectionId: selId, orderId: ordId, action: 'remove' });
  check('link_selection_order removes link cleanly', !unlinked.isError && unlinked.data.orderIds.length === 0);
  const relinked = await mcp.call('link_selection_order', { selectionId: selId, orderId: ordId, action: 'add' });
  check('link_selection_order re-adds link cleanly', !relinked.isError && relinked.data.orderIds.includes(ordId));

  // list_orders with includeLinkedSelections
  const ordersRes = await mcp.call('list_orders', { jobId: 'j12', includeLinkedSelections: true });
  const foundOrd = (ordersRes.data.orders as (Order & { linkedSelections?: Selection[] })[]).find((o) => o.id === ordId);
  check('list_orders returns expanded linkedSelections when requested',
    !ordersRes.isError && Boolean(foundOrd?.linkedSelections?.some((s) => s.id === selId)));

  // delete_order requires confirmation first, then deletes and unlinks
  const delOrdAsk = await mcp.call('delete_order', { orderId: ordId });
  check('delete_order asks for confirmation before deleting',
    !delOrdAsk.isError && Boolean(delOrdAsk.data.needsConfirmation) && (store.db as ProcurementDb).orders.some((o) => o.id === ordId));
  const delOrdYes = await mcp.call('delete_order', { orderId: ordId, confirmed: true });
  check('delete_order deletes after confirmed: true and unlinks selection',
    !delOrdYes.isError &&
    delOrdYes.data.deleted === true &&
    !(store.db as ProcurementDb).orders.some((o) => o.id === ordId) &&
    (store.db as ProcurementDb).selections.find((s) => s.id === selId)!.orderIds.length === 0);

  // delete_selection requires confirmation
  const delSelAsk = await mcp.call('delete_selection', { selectionId: selId });
  check('delete_selection asks for confirmation before deleting',
    !delSelAsk.isError && Boolean(delSelAsk.data.needsConfirmation));
  const delSelYes = await mcp.call('delete_selection', { selectionId: selId, confirmed: true });
  check('delete_selection deletes after confirmed: true',
    !delSelYes.isError && delSelYes.data.deleted === true &&
    !(store.db as ProcurementDb).selections.some((s) => s.id === selId));

  await mcp.close();

  // ── Toggle Procurement plugin OFF in db.plugins.off ────────────────────────────────────────
  const selectionCountBefore = (store.db as ProcurementDb).selections.length;
  const orderCountBefore = (store.db as ProcurementDb).orders.length;
  store.db = { ...store.db, plugins: { off: ['buildtrack.procurement'], roles: {} } };

  const mcpOff = await connect(store);
  const toolsOff = (await mcpOff.client.listTools()).tools.map((t) => t.name);
  const skillsOff = await mcpOff.skills.list();

  check('Toggling buildtrack.procurement off removes all 9 procurement MCP tools',
    PROCUREMENT_TOOLS.every((t) => !toolsOff.includes(t)));
  check('Toggling buildtrack.procurement off removes tracking-procurement skill',
    !skillsOff.skills.some((s) => s.frontmatter?.name === 'tracking-procurement'));
  check('Toggling buildtrack.procurement off preserves underlying selections and orders in Db',
    (store.db as ProcurementDb).selections.length === selectionCountBefore &&
    (store.db as ProcurementDb).orders.length === orderCountBefore);

  await mcpOff.close();
}

await runMcpTests();

// ── 4. Printable Physical Check-In Sheets (all 4 layouts & safety defaults) ─────────────────
{
  const db = seedDb();

  check('Default print sheet options: includePrices is OFF, hideCompleted is ON, orientation is landscape',
    DEFAULT_PRINT_SHEET_OPTIONS.includePrices === false &&
    DEFAULT_PRINT_SHEET_OPTIONS.hideCompleted === true &&
    DEFAULT_PRINT_SHEET_OPTIONS.orientation === 'landscape');

  check('All 5 check-in sheet layouts are registered (Current View + 4 specialized layouts)',
    PRINT_SHEET_LAYOUTS.map((l) => l.id).join(',') ===
      'current-view,delivery-checkin,area-walkthrough,trade-handoff,receiving-schedule');

  // Delivery / Receiving Check-In (default: prices hidden, Received/Cancelled hidden)
  const delData = buildPrintSheetData(db, { layout: 'delivery-checkin', filters: { jobId: 'j12' } });
  const delHtml = renderPrintSheetHtml(db, { layout: 'delivery-checkin', filters: { jobId: 'j12' }, printedDate: '2026-12-03' });
  check('Delivery Check-In groups j12 orders & unlinked selections cleanly and hides Received items',
    delData.deliveryGroups.length >= 2 &&
    delHtml.includes('Delivery / Receiving Check-In') &&
    delHtml.includes('Received by (signature)') &&
    delHtml.includes('Packing slip #') &&
    delHtml.includes('Shortages / Damage notes') &&
    delHtml.includes('PO-12-01'));
  check('Delivery Check-In NEVER leaks prices when includePrices is false (default)',
    !delHtml.includes('Ref. Price') &&
    !delHtml.includes('Order Total') &&
    !delHtml.includes('$7,298.85') &&
    !delHtml.includes('$4,120'));

  // Explicit opt-in includePrices: true shows prices
  const delWithPrices = renderPrintSheetHtml(db, {
    layout: 'delivery-checkin',
    filters: { jobId: 'j12' },
    includePrices: true,
    printedDate: '2026-12-03',
  });
  check('Delivery Check-In includes Order Total and Ref. Price only when includePrices is explicitly true',
    delWithPrices.includes('Ref. Price') &&
    delWithPrices.includes('Order Total') &&
    delWithPrices.includes('$7,298.85'));

  // Jobsite Room / Area Walk-Through
  const areaData = buildPrintSheetData(db, { layout: 'area-walkthrough', filters: { jobId: 'j12' } });
  const areaHtml = renderPrintSheetHtml(db, { layout: 'area-walkthrough', filters: { jobId: 'j12' }, printedDate: '2026-12-03' });
  check('Area Walk-Through groups by Area with On site checkbox and Staged Location column, prices hidden',
    areaData.areaGroups.some((g) => g.label === 'Master Bath') &&
    areaData.areaGroups.some((g) => g.label === 'Kitchen') &&
    areaHtml.includes('On site') &&
    areaHtml.includes('Staged Location / Notes') &&
    !areaHtml.includes('Ref. Price'));

  // Trade / Subcontractor Handoff
  const tradeData = buildPrintSheetData(db, { layout: 'trade-handoff', filters: { jobId: 'j12' } });
  const tradeHtml = renderPrintSheetHtml(db, { layout: 'trade-handoff', filters: { jobId: 'j12' }, printedDate: '2026-12-03' });
  check('Trade Handoff groups by Trade with Verified checkbox and Spec Notes, prices hidden',
    tradeData.tradeGroups.some((g) => g.label === 'Plumbing') &&
    tradeData.tradeGroups.some((g) => g.label === 'Tile') &&
    tradeHtml.includes('Verified') &&
    tradeHtml.includes('Spec Notes') &&
    !tradeHtml.includes('Ref. Price'));

  // Incoming Receiving Schedule across all active jobs (default status filter: Ordered/Shipped/Partially received)
  const recvData = buildPrintSheetData(db, { layout: 'receiving-schedule' });
  const recvHtml = renderPrintSheetHtml(db, {
    layout: 'receiving-schedule',
    orientation: 'portrait',
    receivingSortBy: 'neededOnSite',
    printedDate: '2026-12-03',
  });
  check('Incoming Receiving Schedule spans multiple jobs, excludes Not ordered/Received/Blocked by default, respects portrait CSS',
    recvData.receivingRows.length >= 3 &&
    recvData.receivingRows.every((r) => r.selection.orderStatus !== 'Received' && r.selection.orderStatus !== 'Blocked' && r.selection.orderStatus !== 'Not ordered') &&
    recvHtml.includes('size: letter portrait') &&
    recvHtml.includes('display: table-header-group') &&
    recvHtml.includes('break-inside: avoid') &&
    recvHtml.includes('Sorted by Needed on Site'));

  // hideCompleted: false reveals Received selections (e.g. sel_sample_7 on j8)
  const withCompleted = buildPrintSheetData(db, { layout: 'area-walkthrough', filters: { jobId: 'j8' }, hideCompleted: false });
  const withoutCompleted = buildPrintSheetData(db, { layout: 'area-walkthrough', filters: { jobId: 'j8' }, hideCompleted: true });
  check('hideCompleted toggle hides Received selections when true and includes them when false',
    withoutCompleted.itemCount === 0 && withCompleted.itemCount >= 1);

  // Strict HTML escaping of user-entered fields
  const xssSel = buildSelection({ title: '<script>alert(1)</script> Fixture', jobId: 'j12', area: 'Kitchen' });
  const xssDb = putSelection(db, xssSel);
  const xssHtml = renderPrintSheetHtml(xssDb, { layout: 'area-walkthrough', filters: { jobId: 'j12' } });
  check('renderPrintSheetHtml strictly escapes HTML characters',
    !xssHtml.includes('<script>') && xssHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
}

// ── 5. Multi-level grouping, workflow-aware sorting & Current View print sheets ─────────────
{
  const db = seedDb();
  const lookups = buildLookups(db);
  const TODAY = '2026-12-03';

  check('Built-in presets cover both Selections and Orders workflows',
    PROCUREMENT_VIEW_PRESETS.some((p) => p.id === 'purchasing' && p.selectionGroupBy.join(',') === 'supplier,status') &&
    PROCUREMENT_VIEW_PRESETS.some((p) => p.id === 'room-walkthrough' && p.selectionGroupBy.join(',') === 'area,trade') &&
    PROCUREMENT_VIEW_PRESETS.some((p) => p.id === 'orders-by-supplier' && p.orderGroupBy.join(',') === 'supplier,status'));

  // Workflow-aware status sorting: Blocked < Not ordered < Ordered < Partially received < Received
  const byStatus = sortSelections(db, db.selections, [{ field: 'status', dir: 'asc' }], lookups, TODAY);
  const statusOrder = byStatus.map((s) => s.orderStatus);
  check('Status sort uses workflow urgency order (Blocked -> Not ordered -> Ordered -> Partially received -> Received)',
    statusOrder.indexOf('Blocked') < statusOrder.indexOf('Not ordered') &&
    statusOrder.indexOf('Not ordered') < statusOrder.indexOf('Ordered') &&
    statusOrder.indexOf('Ordered') < statusOrder.indexOf('Partially received') &&
    statusOrder.indexOf('Partially received') < statusOrder.indexOf('Received'));

  // Blank dates always sort after populated dates
  const withBlankDate = [...db.selections, buildSelection({ title: 'No date item', jobId: 'j12' })];
  const byNeed = sortSelections(db, withBlankDate, [{ field: 'neededOnSite', dir: 'asc' }], lookups, TODAY);
  check('Date sort places blank dates after real dates',
    byNeed[byNeed.length - 1].title === 'No date item' && Boolean(byNeed[0].neededOnSite));

  // Multi-level Selection grouping: Supplier -> Status -> Area (3 levels!)
  const tree = groupSelections(
    db,
    db.selections,
    ['supplier', 'status', 'area'],
    [{ field: 'neededOnSite', dir: 'asc' }],
    lookups,
    TODAY,
  );
  const totalLeaves = tree.reduce((sum, n) => sum + collectGroupItems(n).length, 0);
  const stoneworks = tree.find((n) => n.label === 'Stoneworks Tile Co.');
  check('3-level selection grouping preserves every record, computes recursive counts/atRisk, and orders sub-groups by workflow status',
    totalLeaves === db.selections.length &&
    Boolean(stoneworks) &&
    stoneworks!.count === 2 &&
    stoneworks!.atRiskCount === 1 &&
    stoneworks!.children.map((c) => c.label).join(',') === 'Ordered,Partially received' &&
    collectGroupKeys(tree).length > tree.length);

  // Multi-level Order grouping: Supplier -> Status with totalAmount rollup
  const ordTree = groupOrders(db, db.orders, ['supplier', 'status'], [{ field: 'expectedDelivery', dir: 'asc' }], lookups);
  const swOrders = ordTree.find((n) => n.label === 'Stoneworks Tile Co.');
  check('Multi-level order grouping rolls up totalAmount across nested groups',
    Boolean(swOrders) &&
    swOrders!.count === 2 &&
    Math.abs(swOrders!.totalAmount - (7298.85 + 3616.38)) < 0.01 &&
    sortOrders(db, db.orders, [{ field: 'total', dir: 'desc' }], lookups)[0].id === 'ord_sample_1');

  // Current View print sheet (Selections, multi-grouped + page breaks + prices hidden by default)
  const cvSelHtml = renderPrintSheetHtml(db, {
    layout: 'current-view',
    target: 'selections',
    selectionGroupBy: ['supplier', 'status'],
    selectionSortBy: [{ field: 'neededOnSite', dir: 'asc' }],
    pageBreakTopGroup: true,
    printedDate: TODAY,
  });
  check('Current View print sheet renders nested headings, page breaks on top groups, and hides prices by default',
    cvSelHtml.includes('Grouped by Supplier → Status') &&
    cvSelHtml.includes('class="group-heading"') &&
    cvSelHtml.includes('class="sub-group-heading"') &&
    cvSelHtml.includes('group-break') &&
    !cvSelHtml.includes('Ref. Price') &&
    !cvSelHtml.includes('$4,120'));

  // Current View print sheet (Orders, multi-grouped + includePrices: true)
  const cvOrdHtml = renderPrintSheetHtml(db, {
    layout: 'current-view',
    target: 'orders',
    orderGroupBy: ['supplier', 'status'],
    orderSortBy: [{ field: 'expectedDelivery', dir: 'asc' }],
    includePrices: true,
    printedDate: TODAY,
  });
  check('Current View print sheet supports grouped Orders and shows totals only when includePrices is true',
    cvOrdHtml.includes('Procurement Orders') &&
    cvOrdHtml.includes('Grouped by Supplier → Status') &&
    cvOrdHtml.includes('$7,298.85'));
}

if (failed > 0) {
  console.error(`\n${failed} procurement test(s) failed.`);
  process.exit(1);
}
console.log('\nAll procurement tests passed.');
