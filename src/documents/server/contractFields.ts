import type { PDFDocument } from '@cantoo/pdf-lib';
import { pdfium } from './png';

// Locate the actual receipt and notice sheets after pagination. Reject ambiguous layouts
// and any sheet without room for the fields rather than covering contract language.
export async function contractFields(bytes: Uint8Array, doc: PDFDocument, days: 3 | 5 | 7) {
  const pdf = await (await pdfium()).loadDocument(bytes);
  const period = { 3: 'Three', 5: 'Five', 7: 'Seven' }[days];
  const fields: { signer: string; type: string; page: number; x: number; y: number; width: number; height: number }[] =
    [];
  let receipt = 0,
    notice = 0,
    copies = 0;
  try {
    for (let i = 0; i < pdf.getPageCount(); i++) {
      const page = pdf.getPage(i);
      try {
        const text = page.getText().replace(/\s+/g, ' ');
        if (text.includes('Notice of Cancellation') && text.includes('I hereby cancel this transaction')) copies++;
        const isReceipt = text.includes('Receipt and signatures') && text.includes('performance and payment bond');
        const isNotice = text.includes(period + '-Day Right to Cancel') && text.includes('anything you paid');
        if (!isReceipt && !isNotice) continue;
        if (isReceipt) receipt++;
        else notice++;
        const sheet = doc.getPage(i);
        if (sheet.getWidth() !== 612 || sheet.getHeight() !== 792) return;
        const { width, height, data } = await page.render({ scale: 1, render: 'bitmap' });
        let bottom = height - 36;
        // Ignore the running page number in the bottom half inch.
        for (; bottom > 0; bottom--) {
          const row = data.subarray(bottom * width * 4, (bottom + 1) * width * 4);
          if (row.some((v, j) => j % 4 !== 3 && v < 170)) break;
        }
        let y = bottom + 25;
        const add = (signer: string, type: string, x: number, w: number, h: number) => {
          fields.push({ signer, type, page: i + 1, x: x / 612, y: y / 792, width: w / 612, height: h / 792 });
        };
        const label = (value: string, x = 40) => sheet.drawText(value, { x, y: 792 - y - 17, size: 11 });
        if (isReceipt) {
          label('Initial receipt of the ' + period + '-Day Right to Cancel');
          add('customer', 'initials', 340, 85, 30);
          y += 42;
        }
        for (const signer of isReceipt ? ['customer', 'contractor'] : ['customer']) {
          label(signer === 'contractor' ? 'Contractor' : 'Owner');
          add(signer, 'signature', 118, 250, 52);
          label('Date', 382);
          add(signer, 'date', 424, 140, 34);
          y += 64;
        }
        if (y > 756) return;
      } finally {
        page.close();
      }
    }
  } finally {
    pdf.destroy();
  }
  if (receipt === 1 && notice === 1 && copies === 2) return fields;
}
