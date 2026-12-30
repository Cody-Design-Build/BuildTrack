// /share/:token — Standalone public Live Share Link & In-Browser Signing page.
//
// Mounted outside CloudGate (zero customer accounts, zero company data outside the link's
// safe payload + live invoice payments / approval status). New links carry PDF bytes.
// Older HTML pages stay inside the sealed DocumentFrame sandbox.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import {
  CheckCircle2,
  Eraser,
  FileText,
  Link2Off,
  Loader2,
  PenTool,
  Printer,
  ShieldCheck,
  Type,
} from 'lucide-react';
import { PdfSheets } from '../components/PdfSheets';
import { DocumentFrame, type FramedPage } from '../components/DocumentFrame';
import { fmtDate, money, round2 } from '../model';
import { fetchPublicShare, ShareApiError, submitPublicSignature } from '../share/client';
import type { PublicShareView, SharePageItem, ShareSignature, ShareSignReply } from '../share/types';

function tokenFromPath(pathname: string): string {
  const stripped = pathname.replace(/^\/share\/?/, '').replace(/\/+$/, '');
  try {
    return decodeURIComponent(stripped).trim();
  } catch {
    return stripped.trim();
  }
}

function extractBody(html: string): string {
  const m = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  return m ? m[1] : html;
}

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return fmtDate(iso);
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function SharedPdf({ data }: { data: string }) {
  const file = useMemo(() => new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: 'application/pdf' }), [data]);
  return <PdfSheets file={file} />;
}

function SharedDocumentFrame({ page }: { page: SharePageItem }) {
  const framed = useMemo<FramedPage>(
    () => ({
      body: extractBody(page.html),
      html: () => page.html,
    }),
    [page.html],
  );
  return (
    <div className="isolate overflow-hidden rounded-lg bg-[#eef0f3] px-2 print:bg-white print:px-0">
      <DocumentFrame page={framed} title={page.title || 'Shared document'} />
    </div>
  );
}

/** HTML5 canvas drawing pad for handwritten customer signatures (exports compact PNG data URL). */
function SignaturePad({
  onChange,
}: {
  onChange: (dataUrl: string | null) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const hasInk = useRef(false);
  const [empty, setEmpty] = useState(true);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#111827';
  }, []);

  const point = (e: PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const onDown = (e: PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    canvas.setPointerCapture(e.pointerId);
    const p = point(e);
    drawing.current = true;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    // Draw a subtle dot so a single tap still registers cleanly
    ctx.lineTo(p.x + 0.1, p.y + 0.1);
    ctx.stroke();
    hasInk.current = true;
    setEmpty(false);
  };

  const onMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    e.preventDefault();
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const p = point(e);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  };

  const finishStroke = () => {
    if (!drawing.current) return;
    drawing.current = false;
    const canvas = canvasRef.current;
    if (canvas && hasInk.current) {
      onChange(canvas.toDataURL('image/png'));
    }
  };

  const clear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    hasInk.current = false;
    setEmpty(true);
    onChange(null);
  };

  return (
    <div className="space-y-2">
      <div className="relative overflow-hidden rounded-lg border border-[#d1d5db] bg-white">
        <canvas
          ref={canvasRef}
          width={640}
          height={180}
          aria-label="Draw your signature"
          className="block h-36 w-full cursor-crosshair touch-none bg-white"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
        />
        {empty && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-[#9ca3af]">
            Sign here with your mouse or finger
          </div>
        )}
        <div className="pointer-events-none absolute inset-x-6 bottom-6 border-b border-dashed border-[#d1d5db]" />
      </div>
      <div className="flex justify-end">
        <button
          type="button"
          onClick={clear}
          disabled={empty}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#d1d5db] bg-white px-2.5 py-1 text-xs font-medium text-[#374151] transition-colors hover:bg-[#f9fafb] disabled:opacity-40"
        >
          <Eraser size={13} /> Clear
        </button>
      </div>
    </div>
  );
}

export default function SharePage() {
  const token = useMemo(() => tokenFromPath(window.location.pathname), []);
  const [data, setData] = useState<PublicShareView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Signing form state
  const [signerName, setSignerName] = useState('');
  const [sigMode, setSigMode] = useState<'typed' | 'drawn'>('typed');
  const [typedText, setTypedText] = useState('');
  const [typedEdited, setTypedEdited] = useState(false);
  const [drawnUrl, setDrawnUrl] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [signError, setSignError] = useState('');
  const [justSigned, setJustSigned] = useState<{ reply: ShareSignReply; signature: ShareSignature } | null>(null);

  // Customer-facing pages never use the app's dark mode or custom themes on paper.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.mode = 'light';
    root.classList.remove('dark');
    root.style.colorScheme = 'light';
  }, []);

  useEffect(() => {
    if (!token) {
      setLoadError('This share link is incomplete.');
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    void fetchPublicShare(token)
      .then((view) => {
        if (cancelled) return;
        setData(view);
        if (view.recipientName) {
          setSignerName(view.recipientName);
          setTypedText(view.recipientName);
        }
        const titleParts = [view.title || view.payload?.documentKind, view.payload?.companyName].filter(Boolean);
        if (titleParts.length) document.title = titleParts.join(' · ');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ShareApiError && err.status === 404) {
          setLoadError('This share link is expired, revoked, or no longer available.');
        } else {
          setLoadError(err instanceof Error ? err.message : 'Unable to load this shared document.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleNameChange = (value: string) => {
    setSignerName(value);
    if (!typedEdited) setTypedText(value);
  };

  const handleSignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data || submitting) return;
    setSignError('');

    const cleanName = signerName.trim();
    if (!cleanName) {
      setSignError('Please enter your full printed name.');
      return;
    }
    let signature: ShareSignature;
    if (sigMode === 'typed') {
      const cleanTyped = typedText.trim();
      if (!cleanTyped) {
        setSignError('Please type your signature.');
        return;
      }
      signature = { mode: 'typed', text: cleanTyped };
    } else {
      if (!drawnUrl) {
        setSignError('Please draw your signature on the pad above.');
        return;
      }
      signature = { mode: 'drawn', dataUrl: drawnUrl };
    }
    if (!agreed) {
      setSignError('Please confirm that you have reviewed and agree to this document.');
      return;
    }

    setSubmitting(true);
    try {
      const reply = await submitPublicSignature(token, cleanName, signature);
      setJustSigned({ reply, signature });
      setData((prev) =>
        prev
          ? {
              ...prev,
              signedAt: reply.signedAt,
              signedBy: reply.signedBy,
              signatureData: signature,
              liveStatus: reply.approvedBudgetId ? 'Approved' : prev.liveStatus,
            }
          : prev,
      );
    } catch (err) {
      setSignError(err instanceof Error ? err.message : 'Could not record your signature. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-svh items-center justify-center bg-[#f4f5f7] p-6 text-[#111827] [color-scheme:light]">
        <div className="flex items-center gap-3 rounded-xl border border-[#e5e7eb] bg-white px-6 py-4 shadow-xs">
          <Loader2 size={18} className="animate-spin text-[#4b5563]" />
          <span className="text-sm font-medium text-[#374151]">Loading document…</span>
        </div>
      </div>
    );
  }

  if (loadError || !data) {
    return (
      <div className="flex min-h-svh items-center justify-center bg-[#f4f5f7] p-6 text-[#111827] [color-scheme:light]">
        <main className="w-full max-w-md rounded-xl border border-[#e5e7eb] bg-white p-8 text-center shadow-xs">
          <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-[#fef2f2] text-[#b91c1c]">
            <Link2Off size={22} />
          </div>
          <h1 className="text-lg font-semibold text-[#111827]">Link unavailable</h1>
          <p className="mt-2 text-sm leading-relaxed text-[#4b5563]">
            {loadError || 'This share link is expired, revoked, or no longer available.'}
          </p>
          <p className="mt-4 text-xs text-[#6b7280]">
            If you need access, please ask the sender to share a new link.
          </p>
        </main>
      </div>
    );
  }

  const payload = data.payload ?? { companyName: '', jobName: '', documentKind: '', pages: [] };
  const pages = Array.isArray(payload.pages) ? payload.pages : [];
  const payments = Array.isArray(data.livePayments) ? data.livePayments : [];
  const isInvoice = data.targetKind === 'invoice';
  const invoiceTotal = round2(Number(payload.invoiceTotal ?? 0));
  const paidSoFar = round2(payments.reduce((sum, p) => sum + Number(p.amount ?? 0), 0));
  const balanceDue = round2(invoiceTotal - paidSoFar);
  const invoiceStatus = data.liveStatus || (invoiceTotal > 0 && balanceDue <= 0 ? 'Paid' : 'Sent');

  const isSignableTarget = data.targetKind === 'budget' || data.targetKind === 'package';
  const effectiveSignedBy = justSigned?.reply.signedBy ?? data.signedBy;
  const effectiveSignedAt = justSigned?.reply.signedAt ?? data.signedAt;
  const effectiveSignature = justSigned?.signature ?? data.signatureData;
  const isSigned = Boolean(effectiveSignedAt || effectiveSignedBy);
  const approved = isSignableTarget && (isSigned || data.liveStatus === 'Approved');

  const canSubmitSign =
    Boolean(signerName.trim()) &&
    agreed &&
    (sigMode === 'typed' ? Boolean(typedText.trim()) : Boolean(drawnUrl)) &&
    !submitting;

  return (
    <div className="min-h-svh bg-[#f4f5f7] text-[#111827] [color-scheme:light] print:bg-white">
      <header className="border-b border-[#e5e7eb] bg-white print:border-0">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-base font-semibold tracking-tight text-[#111827]">
                {payload.companyName || 'Shared Document'}
              </span>
              {payload.companyLicense && (
                <span className="rounded bg-[#f3f4f6] px-2 py-0.5 text-xs text-[#4b5563]">
                  Lic. #{payload.companyLicense}
                </span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-[#4b5563]">
              <span className="font-medium text-[#111827]">{data.title || payload.documentKind}</span>
              {payload.jobName && (
                <>
                  <span aria-hidden>·</span>
                  <span>{payload.jobName}</span>
                </>
              )}
              {data.recipientName && (
                <>
                  <span aria-hidden>·</span>
                  <span>Prepared for {data.recipientName}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 print:hidden">
            {isSignableTarget && !data.allowSign && !isSigned && (
              <span className="text-sm text-[#4b5563]">Review only</span>
            )}
            {isSigned && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#ecfdf5] px-3 py-1 text-xs font-semibold text-[#047857]">
                <CheckCircle2 size={14} /> Approved
              </span>
            )}
            {isInvoice && (
              <span
                className={
                  invoiceStatus === 'Paid'
                    ? 'inline-flex items-center gap-1.5 rounded-full bg-[#ecfdf5] px-3 py-1 text-xs font-semibold text-[#047857]'
                    : 'inline-flex items-center gap-1.5 rounded-full bg-[#eff6ff] px-3 py-1 text-xs font-semibold text-[#1d4ed8]'
                }
              >
                {invoiceStatus === 'Paid' && <CheckCircle2 size={14} />}
                {invoiceStatus}
              </span>
            )}
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#d1d5db] bg-white px-3 py-1.5 text-sm font-medium text-[#111827] shadow-2xs transition-colors hover:bg-[#f9fafb]"
            >
              <Printer size={15} /> Print / Save PDF
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6 print:max-w-none print:px-0 print:py-2">
        {isInvoice && (
          <section className="overflow-hidden rounded-xl border border-[#e5e7eb] bg-white shadow-xs print:shadow-none">
            <div className="grid divide-y divide-[#e5e7eb] sm:grid-cols-4 sm:divide-x sm:divide-y-0">
              <div className="p-4">
                <div className="text-xs font-medium uppercase tracking-wide text-[#6b7280]">Total</div>
                <div className="mt-1 text-lg font-semibold tabular-nums text-[#111827]">
                  {money(invoiceTotal, true)}
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs font-medium uppercase tracking-wide text-[#6b7280]">Paid so far</div>
                <div className="mt-1 text-lg font-semibold tabular-nums text-[#047857]">
                  {money(paidSoFar, true)}
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs font-medium uppercase tracking-wide text-[#6b7280]">
                  {balanceDue < 0 ? 'Credit' : 'Balance due'}
                </div>
                <div className="mt-1 text-lg font-semibold tabular-nums text-[#111827]">
                  {money(Math.abs(balanceDue), true)}
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs font-medium uppercase tracking-wide text-[#6b7280]">Status</div>
                <div className="mt-1.5">
                  <span
                    className={
                      invoiceStatus === 'Paid'
                        ? 'inline-flex items-center gap-1 rounded-full bg-[#ecfdf5] px-2.5 py-0.5 text-xs font-semibold text-[#047857]'
                        : 'inline-flex items-center gap-1 rounded-full bg-[#eff6ff] px-2.5 py-0.5 text-xs font-semibold text-[#1d4ed8]'
                    }
                  >
                    {invoiceStatus}
                  </span>
                </div>
              </div>
            </div>

            <div className="border-t border-[#e5e7eb] p-4 sm:p-5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#111827]">Payment history</h2>
                <span className="text-xs text-[#6b7280]">Updates live as payments are recorded</span>
              </div>
              {payments.length === 0 ? (
                <p className="text-sm text-[#6b7280]">No payments recorded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-[#e5e7eb] text-xs font-medium uppercase tracking-wide text-[#6b7280]">
                        <th className="py-2 pr-4">Date</th>
                        <th className="py-2 pr-4">Method</th>
                        <th className="py-2 pr-4">Reference</th>
                        <th className="py-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f3f4f6]">
                      {payments.map((p) => (
                        <tr key={p.id}>
                          <td className="py-2 pr-4 tabular-nums text-[#111827]">{p.date ? fmtDate(p.date) : '—'}</td>
                          <td className="py-2 pr-4 text-[#374151]">{p.method || '—'}</td>
                          <td className="py-2 pr-4 text-[#4b5563]">{p.reference || '—'}</td>
                          <td className="py-2 text-right font-medium tabular-nums text-[#111827]">
                            {money(Number(p.amount ?? 0), true)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        )}

        <section aria-label="Document pages" className="space-y-4">
          {pages.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl border border-[#e5e7eb] bg-white p-6 text-sm text-[#4b5563]">
              <FileText size={18} className="shrink-0 text-[#9ca3af]" />
              <span>No printable document pages were attached to this link.</span>
            </div>
          ) : (
            pages.map((page, index) => (
              <div key={`${page.title}-${index}`} className="space-y-1.5">
                {pages.length > 1 && (
                  <div className="px-1 text-xs font-medium text-[#6b7280] print:hidden">
                    {index + 1}. {page.title}
                  </div>
                )}
                {page.pdf ? <SharedPdf data={page.pdf} /> : <SharedDocumentFrame page={page} />}
              </div>
            ))
          )}
        </section>

        {isSignableTarget && isSigned && (
          <section
            aria-label="Signed and Approved"
            className="rounded-xl border border-[#a7f3d0] bg-[#ecfdf5] p-6 shadow-xs print:shadow-none"
          >
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-[#059669] text-white">
                <ShieldCheck size={18} />
              </div>
              <div className="min-w-0 flex-1 space-y-3">
                <div>
                  <h2 className="text-base font-semibold text-[#065f46]">Signed &amp; Approved</h2>
                  <p className="text-sm text-[#047857]">
                    Electronically approved
                    {effectiveSignedBy ? ` by ${effectiveSignedBy}` : ''}
                    {effectiveSignedAt ? ` on ${formatTimestamp(effectiveSignedAt)}` : ''}.
                  </p>
                </div>

                {effectiveSignature && (
                  <div className="inline-block rounded-lg border border-[#a7f3d0] bg-white px-5 py-3">
                    {effectiveSignature.mode === 'drawn' ? (
                      <img
                        src={effectiveSignature.dataUrl}
                        alt={`Signature of ${effectiveSignedBy || 'customer'}`}
                        className="h-16 max-w-xs object-contain"
                      />
                    ) : (
                      <div className="font-serif text-2xl italic text-[#111827]">
                        {effectiveSignature.text}
                      </div>
                    )}
                  </div>
                )}

                <dl className="grid gap-2 text-xs text-[#065f46] sm:grid-cols-2">
                  <div>
                    <dt className="font-medium uppercase tracking-wide text-[#059669]">Signed by</dt>
                    <dd className="mt-0.5 text-sm font-medium">{effectiveSignedBy || '—'}</dd>
                  </div>
                  <div>
                    <dt className="font-medium uppercase tracking-wide text-[#059669]">Timestamp</dt>
                    <dd className="mt-0.5 text-sm font-medium">{formatTimestamp(effectiveSignedAt) || '—'}</dd>
                  </div>
                </dl>
              </div>
            </div>
          </section>
        )}

        {isSignableTarget && !approved && data.allowSign && (
          <section
            aria-label="Approve and Sign"
            className="rounded-xl border border-[#e5e7eb] bg-white p-6 shadow-xs print:hidden"
          >
            <div className="mb-4">
              <h2 className="text-base font-semibold text-[#111827]">Approve &amp; Sign</h2>
              <p className="mt-1 text-sm text-[#4b5563]">
                Review the document above, then enter your name and signature to approve electronically.
              </p>
            </div>

            <form onSubmit={(e) => void handleSignSubmit(e)} className="space-y-4">
              <div>
                <label htmlFor="share-signer-name" className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#4b5563]">
                  Printed name
                </label>
                <input
                  id="share-signer-name"
                  type="text"
                  required
                  maxLength={200}
                  value={signerName}
                  onChange={(e) => handleNameChange(e.target.value)}
                  placeholder="Your full name"
                  className="w-full rounded-md border border-[#d1d5db] bg-white px-3 py-2 text-sm text-[#111827] outline-none focus:border-[#111827] focus:ring-2 focus:ring-[#111827]/15"
                />
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[#4b5563]">Signature</span>
                  <div className="inline-flex rounded-md border border-[#d1d5db] bg-[#f9fafb] p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setSigMode('typed')}
                      className={
                        sigMode === 'typed'
                          ? 'inline-flex items-center gap-1 rounded bg-white px-2.5 py-1 font-medium text-[#111827] shadow-2xs'
                          : 'inline-flex items-center gap-1 rounded px-2.5 py-1 font-medium text-[#6b7280] hover:text-[#111827]'
                      }
                    >
                      <Type size={13} /> Type signature
                    </button>
                    <button
                      type="button"
                      onClick={() => setSigMode('drawn')}
                      className={
                        sigMode === 'drawn'
                          ? 'inline-flex items-center gap-1 rounded bg-white px-2.5 py-1 font-medium text-[#111827] shadow-2xs'
                          : 'inline-flex items-center gap-1 rounded px-2.5 py-1 font-medium text-[#6b7280] hover:text-[#111827]'
                      }
                    >
                      <PenTool size={13} /> Draw signature
                    </button>
                  </div>
                </div>

                {sigMode === 'typed' ? (
                  <div className="space-y-2">
                    <input
                      type="text"
                      maxLength={200}
                      aria-label="Typed signature"
                      value={typedText}
                      onChange={(e) => {
                        setTypedEdited(true);
                        setTypedText(e.target.value);
                      }}
                      placeholder="Type your signature"
                      className="w-full rounded-md border border-[#d1d5db] bg-white px-3 py-2 text-sm text-[#111827] outline-none focus:border-[#111827] focus:ring-2 focus:ring-[#111827]/15"
                    />
                    <div className="flex min-h-20 items-center justify-center rounded-lg border border-dashed border-[#d1d5db] bg-[#fafafa] px-4 py-3">
                      {typedText.trim() ? (
                        <span className="font-serif text-3xl italic text-[#111827]">{typedText}</span>
                      ) : (
                        <span className="text-sm text-[#9ca3af]">Signature preview</span>
                      )}
                    </div>
                  </div>
                ) : (
                  <SignaturePad onChange={setDrawnUrl} />
                )}
              </div>

              <label className="flex items-start gap-2.5 text-sm text-[#374151]">
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(e) => setAgreed(e.target.checked)}
                  className="mt-1 size-4 rounded border-[#d1d5db]"
                />
                <span>I have reviewed and agree to this document.</span>
              </label>

              {signError && (
                <p role="alert" className="rounded-md border border-[#fecaca] bg-[#fef2f2] px-3 py-2 text-sm text-[#b91c1c]">
                  {signError}
                </p>
              )}

              <div className="flex items-center justify-end gap-3 pt-1">
                <button
                  type="submit"
                  disabled={!canSubmitSign}
                  className="inline-flex items-center gap-2 rounded-md bg-[#111827] px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {submitting ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />}
                  {submitting ? 'Submitting…' : 'Approve & Sign'}
                </button>
              </div>
            </form>
          </section>
        )}

        <footer className="pb-6 text-center text-xs text-[#6b7280] print:hidden">
          {data.expiresAt
            ? `This secure link expires on ${formatTimestamp(data.expiresAt)}.`
            : 'Shared securely via BuildTrack.'}
        </footer>
      </main>
    </div>
  );
}
