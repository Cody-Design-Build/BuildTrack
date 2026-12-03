// Printable physical check-in sheet builder modal & strictly black-on-white print preview/trigger.
import { useMemo, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { Modal } from '../../components/Page';
import { useStoreOf } from '../../store';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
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
  // Give the iframe layout a single frame before opening the print dialog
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
  onClose,
}: {
  filters: PrintSheetFilters;
  onClose: () => void;
}) {
  const { db } = useStoreOf<ProcurementDb>();
  const [layout, setLayout] = useState<PrintSheetLayout>('delivery-checkin');
  // Explicit safety defaults from spec: Include prices OFF, Hide Received & Cancelled ON, Landscape ON
  const [includePrices, setIncludePrices] = useState(false);
  const [hideCompleted, setHideCompleted] = useState(true);
  const [orientation, setOrientation] = useState<PrintOrientation>('landscape');
  const [receivingSortBy, setReceivingSortBy] = useState<ReceivingSortBy>('expectedDelivery');

  const sheetData = useMemo(
    () =>
      buildPrintSheetData(db, {
        layout,
        filters,
        includePrices,
        hideCompleted,
        orientation,
        receivingSortBy,
      }),
    [db, layout, filters, includePrices, hideCompleted, orientation, receivingSortBy],
  );

  const html = useMemo(
    () =>
      renderPrintSheetHtml(db, {
        layout,
        filters,
        includePrices,
        hideCompleted,
        orientation,
        receivingSortBy,
      }),
    [db, layout, filters, includePrices, hideCompleted, orientation, receivingSortBy],
  );

  const handlePrint = () => {
    printHtmlDocument(html);
  };

  const handleDownload = () => {
    const slug = `${layout}${sheetData.job ? `-${sheetData.job.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : ''}`;
    downloadHtmlDocument(html, `${slug}.html`);
  };

  return (
    <Modal title="Print Physical Check-In Sheet" onClose={onClose} wide>
      {/* Layout Picker */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {PRINT_SHEET_LAYOUTS.map((l) => {
          const active = layout === l.id;
          return (
            <button
              key={l.id}
              type="button"
              onClick={() => setLayout(l.id)}
              className={cn(
                'flex flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors',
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

      {/* Controls */}
      <div className="flex flex-wrap items-center gap-4 rounded-lg border bg-muted/30 px-3.5 py-2.5 text-sm">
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
            {layout !== 'receiving-schedule'
              ? ` across ${sheetData.groupCount} group${sheetData.groupCount === 1 ? '' : 's'}`
              : ''}
            {!includePrices ? ' · Prices hidden' : ' · Prices included'}
          </span>
          <span className="capitalize">{orientation}</span>
        </div>
        <div className="overflow-hidden rounded-lg border bg-white shadow-xs">
          <iframe
            title="Check-in sheet preview"
            srcDoc={html}
            sandbox=""
            className="h-[360px] w-full border-0 bg-white"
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
