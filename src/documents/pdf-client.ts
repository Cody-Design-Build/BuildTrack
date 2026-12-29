// Asks the PDF function (/api/pdf, ./server/http.ts) for a PDF of one document, or of a package
// from one of its kind's layouts or of given parts (a draft package), as the signed-in person: the same file an agent's download_pdf
// and the command line get. No browser APIs but fetch, so the tests run it against the real
// function (scripts/pdf.test.ts); the Download PDF button (src/plugins/documents/DownloadPdf.tsx)
// gives it the session's token.
import type { PdfReply } from '../agent/sdk';
import type { PartSpec } from '../core/documents/package';

/** Why no PDF came, in a sentence to show the person. `status` is the HTTP status, 0 when no answer came. */
export class PdfFailure extends Error {
  constructor(message: string, public status = 0) {
    super(message);
  }
}

/** The PDF function's answer to one request: its reply, or the PdfFailure it stands for. */
export function pdfAnswer(status: number, text: string): PdfReply {
  let body: (Partial<PdfReply> & { error_description?: string }) | null = null;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON: a proxy's or the platform's page (a timeout, a deployment in progress)
  }
  if (status >= 200 && status < 300 && body && typeof body.url === 'string') return body as PdfReply;
  throw new PdfFailure(body?.error_description || `The PDF service answered ${status}.`, status);
}

/** What to make: one document, or a package of it from one of its kind's layouts (by name), or of these parts, numbered through unless `numbering` is false. */
export interface PdfAsk {
  document: { kind: string; id: string };
  layout?: string;
  parts?: PartSpec[];
  numbering?: boolean;
  to?: string; // a person's or company's id: the copy for them (with parts or a layout)
}

/** A PDF of one document, or of a package: a link to the stored file, good for 10 minutes. `headers` say who asks, for which company. */
export async function askPdf(ask: PdfAsk, headers: Record<string, string>, fetcher: typeof fetch = fetch): Promise<PdfReply> {
  let res: Response;
  try {
    res = await fetcher('/api/pdf', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(ask) });
  } catch {
    throw new PdfFailure("The PDF service couldn't be reached. Check your connection and try again.");
  }
  return pdfAnswer(res.status, await res.text());
}
