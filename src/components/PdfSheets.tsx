import { useEffect, useRef, useState } from 'react';
import type { PDFiumDocument } from '@hyzyla/pdfium';
import wasmUrl from '@hyzyla/pdfium/pdfium.wasm?url';

const start = async () => (await import('@hyzyla/pdfium')).PDFiumLibrary.init({ wasmUrl });
let engine: ReturnType<typeof start> | undefined;

export function preparePdfEngine() {
  return engine ??= start().catch(e => { engine = undefined; throw e; });
}

// Render only sheets near the viewport. The PDF owns the page geometry, including
// differently sized plan attachments. CSS scales the whole bitmap without reflow.
function Sheet({ pdf, index }: { pdf: PDFiumDocument; index: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<PDFiumDocument>();
  useEffect(() => {
    const canvas = ref.current!;
    const page = pdf.getPage(index);
    const { originalWidth, originalHeight } = page.getOriginalSize();
    canvas.style.aspectRatio = originalWidth + ' / ' + originalHeight;
    page.close();
    let generation = 0;
    let disposed = false;
    const observer = new IntersectionObserver(async ([entry]) => {
      if (disposed) return;
      const ticket = ++generation;
      if (!entry.isIntersecting) {
        delete canvas.dataset.ready;
        canvas.width = canvas.height = 1;
        return;
      }
      const sheet = pdf.getPage(index);
      try {
        const scale = Math.min(2, 2400 / Math.max(originalWidth, originalHeight));
        const { width, height, data } = await sheet.render({ scale, render: 'bitmap' });
        if (ticket !== generation) return;
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
        canvas.textContent = sheet.getText();
        canvas.dataset.ready = 'true';
      } catch {
        if (ticket === generation) setError(pdf);
      } finally {
        sheet.close();
      }
    }, { rootMargin: '800px' });
    observer.observe(canvas);
    return () => { disposed = true; generation++; observer.disconnect(); };
  }, [pdf, index]);
  return error === pdf ? <p role="alert">Could not display page {index + 1}.</p> :
    <canvas ref={ref} role="img" aria-label={`Page ${index + 1} of ${pdf.getPageCount()}`} className="block w-full bg-white shadow" />;
}

export function PdfSheets({ file }: { file: Blob }) {
  const [pdf, setPdf] = useState<PDFiumDocument>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let closed = false;

    async function open() {
      const library = await preparePdfEngine();
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (closed) return;
      const opened = await library.loadDocument(bytes);
      if (closed) opened.destroy();
      else { setFailed(false); setPdf(opened); }
    }
    open().catch(() => { if (!closed) setFailed(true); });
    return () => { closed = true; };
  }, [file]);
  // The old sheets still use their document until the replacement commits.
  useEffect(() => () => pdf?.destroy(), [pdf]);
  if (failed) return <p role="alert">Unable to display this PDF. Try downloading it.</p>;
  if (!pdf) return <p role="status">Opening PDF…</p>;
  return <div className="mx-auto grid w-full max-w-[816px] min-w-0 grid-cols-1 gap-4">
    {Array.from({ length: pdf.getPageCount() }, (_, i) => <Sheet key={i} pdf={pdf} index={i} />)}
  </div>;
}
