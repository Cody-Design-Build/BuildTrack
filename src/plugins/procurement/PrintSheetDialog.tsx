// Printable physical check-in sheet builder modal & strictly black-on-white print preview/trigger.
// Supports the 4 specialized clipboard layouts PLUS "Current View (Custom Groups & Sort)" mirroring multi-level grouping.
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { Modal } from '../../components/Page';
import { projectRefs } from '../registry';
import { useStoreOf } from '../../store';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  DEFAULT_ORDER_SORT,
  DEFAULT_SELECTION_SORT,
  ORDER_GROUP_FIELDS,
  ORDER_SORT_FIELDS,
  SELECTION_GROUP_FIELDS,
  SELECTION_SORT_FIELDS,
  type OrderGroupField,
  type OrderSortField,
  type SelectionGroupField,
  type SelectionSortField,
  type SortSpec,
} from './grouping';
import { GroupSortControls } from './ProcurementControls';
import {
  buildPrintSheetData,
  PRINT_SHEET_LAYOUTS,
  renderPrintSheetHtml,
  type PrintOrientation,
  type PrintSheetFilters,
  type PrintSheetLayout,
  type ReceivingSortBy,
} from './print-sheets';
import type { ProcurementDb } from './types';

function printHtmlDocument(html: string) {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.setAttribute('aria-hidden', 'true');
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;
  if (!doc || !win) {
    document.body.removeChild(iframe);
    return;
  }

  doc.open();
  doc.write(html);
  doc.close();

  const cleanup = () => {
    if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
  };
  win.addEventListener('afterprint', cleanup, { once: true });
  requestAnimationFrame(() => {
    win.focus();
    win.print();
  });
}

function downloadHtmlDocument(html: string, filename: string) {
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function PrintSheetDialog({
  filters,
  initialTarget = 'selections',
  initialSelectionGroupBy = [],
  initialSelectionSortBy = DEFAULT_SELECTION_SORT,
  initialOrderGroupBy = [],
  initialOrderSortBy = DEFAULT_ORDER_SORT,
  onClose,
}: {
  filters: PrintSheetFilters;
  initialTarget?: 'selections' | 'orders';
  initialSelectionGroupBy?: SelectionGroupField[];
  initialSelectionSortBy?: SortSpec<SelectionSortField>[];
  initialOrderGroupBy?: OrderGroupField[];
  initialOrderSortBy?: SortSpec<OrderSortField>[];
  onClose: () => void;
}) {
  const { db } = useStoreOf<ProcurementDb>();
  const projects = useMemo(() => projectRefs(db), [db]);

  const hasCustomGroups =
    initialTarget === 'orders' ? initialOrderGroupBy.length > 0 : initialSelectionGroupBy.length > 0;
  const [layout, setLayout] = useState<PrintSheetLayout>(hasCustomGroups ? 'current-view' : 'delivery-checkin');
  const [target, setTarget] = useState<'selections' | 'orders'>(initialTarget);
  const [selectionGroupBy, setSelectionGroupBy] = useState<SelectionGroupField[]>(initialSelectionGroupBy);
  const [selectionSortBy, setSelectionSortBy] = useState<SortSpec<SelectionSortField>[]>(initialSelectionSortBy);
  const [orderGroupBy, setOrderGroupBy] = useState<OrderGroupField[]>(initialOrderGroupBy);
  const [orderSortBy, setOrderSortBy] = useState<SortSpec<OrderSortField>[]>(initialOrderSortBy);
  const [pageBreakTopGroup, setPageBreakTopGroup] = useState(false);

  // Safety defaults from spec: Include prices OFF, Hide Received & Cancelled ON, Landscape ON
  const [includePrices, setIncludePrices] = useState(false);
  const [hideCompleted, setHideCompleted] = useState(true);
  const [orientation, setOrientation] = useState<PrintOrientation>('landscape');
  const [receivingSortBy, setReceivingSortBy] = useState<ReceivingSortBy>('expectedDelivery');

  const sheetOpts = useMemo(
    () => ({
      layout,
      filters,
      includePrices,
      hideCompleted,
      orientation,
      receivingSortBy,
      target,
      selectionGroupBy,
      selectionSortBy,
      orderGroupBy,
      orderSortBy,
      pageBreakTopGroup,
      projects,
    }),
    [
      layout,
      filters,
      includePrices,
      hideCompleted,
      orientation,
      receivingSortBy,
      target,
      selectionGroupBy,
      selectionSortBy,
      orderGroupBy,
      orderSortBy,
      pageBreakTopGroup,
      projects,
    ],
  );

  const sheetData = useMemo(() => buildPrintSheetData(db, sheetOpts), [db, sheetOpts]);
  const html = useMemo(() => renderPrintSheetHtml(db, sheetOpts), [db, sheetOpts]);

  const sheet = useRef<HTMLIFrameElement>(null);
  const width = orientation === 'portrait' ? 816 : 1056;
  const height = orientation === 'portrait' ? 1056 : 816;
  useLayoutEffect(() => {
    const frame = sheet.current!;
    const host = frame.parentElement!;
    const fit = new ResizeObserver(() => {
      frame.style.transform = 'scale(' + host.clientWidth / width + ')';
    });
    fit.observe(host);
    return () => fit.disconnect();
  }, [width]);

  const activeGroupCount = target === 'orders' ? orderGroupBy.length : selectionGroupBy.length;

  const handlePrint = () => {
    printHtmlDocument(html);
  };

  const handleDownload = () => {
    const slug = `${layout}${sheetData.job ? `-${sheetData.job.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : ''}`;
    downloadHtmlDocument(html, `${slug}.html`);
  };

  return (
    <Modal title="Print Physical Check-In Sheet" onClose={onClose} wide>
      {/* Layout Picker (Current View + 4 specialized clipboard layouts) */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {PRINT_SHEET_LAYOUTS.map((l) => {
          const active = layout === l.id;
          return (
            <button
              key={l.id}
              type="button"
              onClick={() => setLayout(l.id)}
              className={cn(
                'flex flex-col items-start gap-1 rounded-lg border px-3 py-2 text-left transition-colors',
                l.id === 'current-view' && 'sm:col-span-2',
                active
                  ? 'border-primary bg-primary/10 text-foreground'
                  : 'border-border bg-card text-foreground hover:bg-muted/50',
              )}
            >
              <span className="text-sm font-medium">{l.label}</span>
              <span className="text-xs text-muted-foreground">{l.description}</span>
            </button>
          );
        })}
      </div>

      {/* Custom multi-group & multi-sort controls when Current View is active */}
      {layout === 'current-view' && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="inline-flex rounded-md border bg-background p-0.5">
              {(['selections', 'orders'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTarget(t)}
                  className={cn(
                    'rounded px-2.5 py-1 capitalize transition-colors',
                    target === t
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t}
                </button>
              ))}
            </div>
            {activeGroupCount > 0 && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-foreground">
                <input
                  type="checkbox"
                  checked={pageBreakTopGroup}
                  onChange={(e) => setPageBreakTopGroup(e.target.checked)}
                />
                <span>Start each top-level group on a new page</span>
              </label>
            )}
          </div>

          {target === 'orders' ? (
            <GroupSortControls
              compact
              groupBy={orderGroupBy}
              onGroupByChange={setOrderGroupBy}
              groupFields={ORDER_GROUP_FIELDS}
              sortBy={orderSortBy}
              onSortByChange={setOrderSortBy}
              sortFields={ORDER_SORT_FIELDS}
            />
          ) : (
            <GroupSortControls
              compact
              groupBy={selectionGroupBy}
              onGroupByChange={setSelectionGroupBy}
              groupFields={SELECTION_GROUP_FIELDS}
              sortBy={selectionSortBy}
              onSortByChange={setSelectionSortBy}
              sortFields={SELECTION_SORT_FIELDS}
            />
          )}
        </div>
      )}

      {/* Print Safety & Formatting Controls */}
      <div className="flex flex-wrap items-center gap-4 rounded-lg border bg-muted/30 px-3.5 py-2 text-sm">
        <label className="inline-flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            checked={hideCompleted}
            onChange={(e) => setHideCompleted(e.target.checked)}
          />
          <span>Hide Received &amp; Cancelled</span>
        </label>

        <label className="inline-flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            checked={includePrices}
            onChange={(e) => setIncludePrices(e.target.checked)}
          />
          <span>Include prices</span>
        </label>

        <div className="flex items-center gap-1.5">
          <span className="text-xs text-muted-foreground">Orientation:</span>
          <div className="inline-flex rounded-md border bg-background p-0.5 text-xs">
            {(['landscape', 'portrait'] as const).map((o) => (
              <button
                key={o}
                type="button"
                onClick={() => setOrientation(o)}
                className={cn(
                  'rounded px-2 py-1 capitalize transition-colors',
                  orientation === o
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {o}
              </button>
            ))}
          </div>
        </div>

        {layout === 'receiving-schedule' && (
          <label className="flex items-center gap-1.5 text-xs">
            <span className="text-muted-foreground">Sort by:</span>
            <select
              className="h-7 w-auto rounded border bg-card px-2 text-xs text-foreground"
              value={receivingSortBy}
              onChange={(e) => setReceivingSortBy(e.target.value as ReceivingSortBy)}
            >
              <option value="expectedDelivery">Expected Delivery</option>
              <option value="neededOnSite">Needed on Site</option>
            </select>
          </label>
        )}
      </div>

      {/* Live Black-on-White Sheet Preview */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>
            Black-on-white print preview · {sheetData.itemCount} item{sheetData.itemCount === 1 ? '' : 's'}
            {layout !== 'receiving-schedule' && sheetData.groupCount > 0
              ? ` across ${sheetData.groupCount} top group${sheetData.groupCount === 1 ? '' : 's'}`
              : ''}
            {!includePrices ? ' · Prices hidden' : ' · Prices included'}
          </span>
          <span className="capitalize">{orientation}</span>
        </div>
        <div className="relative mx-auto w-full overflow-hidden rounded-lg border bg-white shadow-xs"
          style={{ aspectRatio: width / height, maxWidth: width }}>
          <iframe ref={sheet} style={{ width, height, maxWidth: 'none' }}
            title="Check-in sheet preview"
            srcDoc={html}
            sandbox=""
            className="absolute left-0 top-0 origin-top-left border-0 bg-white"
          />
        </div>
      </div>

      {/* Actions */}
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        <Button type="button" variant="outline" onClick={onClose}>
          Close
        </Button>
        <Button type="button" variant="outline" onClick={handleDownload}>
          <Download className="size-4" /> Save HTML
        </Button>
        <Button type="button" onClick={handlePrint}>
          <Printer className="size-4" /> Print sheet
        </Button>
      </div>
    </Modal>
  );
}
