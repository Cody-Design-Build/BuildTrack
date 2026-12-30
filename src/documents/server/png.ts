// A PDF's pages as PNG images, for previews an agent can look at (preview_bundle): the PDF the
// locked-down render made (./guard.ts) drawn page by page with PDFium, built for WebAssembly, so
// nothing native and nothing that runs the page's code. Chromium can't paginate a screenshot, and
// rasterising the PDF itself shows exactly the pages a download would have.
import { crc32, deflateSync } from 'node:zlib';
import { PDFiumLibrary } from '@hyzyla/pdfium';

let library: Promise<PDFiumLibrary> | undefined;
/** PDFium, loaded once per instance (about 20 ms). */
export const pdfium = () => (library ??= PDFiumLibrary.init().catch((e) => { library = undefined; throw e; }));

export interface PageImage {
  png: Uint8Array;
  width: number;
  height: number;
}

/** 1.5 × 72 dpi: a Letter page is 918 × 1188 pixels, enough to read 8pt text. */
const SCALE = 1.5;

/** The first `max` pages of a PDF as PNGs, and how many pages it has. */
export async function pageImages(pdf: Uint8Array, max: number): Promise<{ pages: number; images: PageImage[] }> {
  const doc = await (await pdfium()).loadDocument(pdf);
  try {
    const pages = doc.getPageCount();
    const images: PageImage[] = [];
    for (let i = 0; i < Math.min(pages, max); i++) {
      const page = doc.getPage(i);
      const { width, height, data } = await page.render({ scale: SCALE, render: 'bitmap' });
      page.close();
      images.push({ png: png(width, height, data), width, height });
    }
    return { pages, images };
  } finally {
    doc.destroy();
  }
}

/** RGBA pixels as a PNG: one IDAT, no filtering, as plain as the format allows. */
function png(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const row = width * 4;
  const raw = Buffer.alloc((row + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * row, (y + 1) * row), y * (row + 1) + 1);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA, deflate, no filter, not interlaced
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}
