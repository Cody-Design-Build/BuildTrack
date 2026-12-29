// Merges a package into one PDF: the PDFs Chromium drew for its documents and pages, and the job's
// files (a PDF's pages as they are; a JPEG or PNG on a Letter page of its own, turned to fit), then
// "Page N of M" stamped on every page when the layout numbers them. Chromium's footer and CSS page
// counters only count within one render, so numbering through the job's files has to come after
// the merge. @cantoo/pdf-lib, the maintained fork of pdf-lib, because pdf-lib quietly writes blank
// pages for a PDF with an owner password (one that opens without a password but may not be
// edited); this one decrypts it. Server only: it's traced into api/pdf.js and nothing else.
import { degrees, PDFDocument, rgb, StandardFonts, type PDFPage } from '@cantoo/pdf-lib';

/** One part to merge: a PDF, or a file from the job (a PDF, JPEG or PNG; anything else is left out with a warning). */
export type PdfPart = { pdf: Uint8Array; name: string };

const LETTER: [number, number] = [612, 792];
const MARGIN = 36; // half an inch, as documents are printed
const STAMP_SIZE = 8;

const isPdf = (b: Uint8Array) => b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46; // %PDF
const isJpeg = (b: Uint8Array) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const isPng = (b: Uint8Array) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
/** Whether these bytes are a file kind a package can include: a PDF, JPEG or PNG. */
export const isSupportedFileBytes = (b: Uint8Array) => isPdf(b) || isJpeg(b) || isPng(b);

/** Why a PDF couldn't be read, in words. */
function unreadable(name: string, e: unknown): string {
  const said = e instanceof Error ? e.message.split('\n')[0] : String(e);
  return /password|encrypt/i.test(said)
    ? `${name} needs a password to open, so it's left out. Save a copy without the password and add that.`
    : `${name} couldn't be read as a PDF (${said}), so it's left out.`;
}

/** Writes "Page N of M" at the bottom right of a page as it's seen, however it's turned or cropped. */
function stamp(page: PDFPage, text: string, font: Awaited<ReturnType<PDFDocument['embedFont']>>) {
  const box = page.getCropBox();
  const turn = ((page.getRotation().angle % 360) + 360) % 360;
  const [seenWidth] = turn % 180 ? [box.height, box.width] : [box.width, box.height];
  const u = seenWidth - MARGIN - font.widthOfTextAtSize(text, STAMP_SIZE); // from the left edge, as seen
  const v = MARGIN / 2; // up from the bottom edge, as seen
  const at = turn === 90 ? { x: box.x + box.width - v, y: box.y + u }
    : turn === 180 ? { x: box.x + box.width - u, y: box.y + box.height - v }
    : turn === 270 ? { x: box.x + v, y: box.y + box.height - u }
    : { x: box.x + u, y: box.y + v };
  page.drawText(text, { ...at, size: STAMP_SIZE, font, color: rgb(0.42, 0.45, 0.5), rotate: degrees(turn) });
}

/**
 * One PDF of the parts in order, its pages counted, and what was left out (a file that isn't a PDF
 * or image, or can't be read). `date` (yyyy-mm-dd) is written as the file's dates, so the same parts
 * make the same bytes.
 */
export async function mergeParts(parts: PdfPart[], opts: { numbering: boolean; date: string }): Promise<{ bytes: Uint8Array; pages: number; warnings: string[] }> {
  const out = await PDFDocument.create({ updateMetadata: false });
  const warnings: string[] = [];
  for (const { pdf: bytes, name } of parts) {
    if (isPdf(bytes)) {
      let pages: PDFPage[];
      try {
        const source = await PDFDocument.load(bytes, { password: '', updateMetadata: false });
        pages = await out.copyPages(source, source.getPageIndices());
      } catch (e) {
        warnings.push(unreadable(name, e));
        continue;
      }
      for (const page of pages) out.addPage(page);
    } else if (isJpeg(bytes) || isPng(bytes)) {
      let image: Awaited<ReturnType<PDFDocument['embedJpg']>>;
      try {
        image = isJpeg(bytes) ? await out.embedJpg(bytes) : await out.embedPng(bytes);
      } catch (e) {
        warnings.push(`${name} couldn't be read as an image (${e instanceof Error ? e.message.split('\n')[0] : String(e)}), so it's left out.`);
        continue;
      }
      const [w, h] = image.width > image.height ? [LETTER[1], LETTER[0]] : LETTER;
      const page = out.addPage([w, h]);
      const scale = Math.min((w - 2 * MARGIN) / image.width, (h - 2 * MARGIN) / image.height);
      page.drawImage(image, { x: (w - image.width * scale) / 2, y: (h - image.height * scale) / 2, width: image.width * scale, height: image.height * scale });
    } else warnings.push(`${name} isn't a PDF, JPEG or PNG, so it's left out.`);
  }
  const total = out.getPageCount();
  if (opts.numbering && total) {
    const font = await out.embedFont(StandardFonts.Helvetica);
    out.getPages().forEach((page, i) => stamp(page, `Page ${i + 1} of ${total}`, font));
  }
  const day = /^\d{4}-\d{2}-\d{2}$/.test(opts.date) ? new Date(`${opts.date}T00:00:00Z`) : new Date(0);
  out.setCreationDate(day);
  out.setModificationDate(day);
  out.setProducer('BuildTrack');
  out.setCreator('BuildTrack');
  // without object streams, so the pages can be counted in the file as every other PDF here is (pdfPages)
  return { bytes: await out.save({ useObjectStreams: false }), pages: total, warnings };
}
