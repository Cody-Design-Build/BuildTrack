// Mark as sent, in the browser: what a sent package keeps (PackageSent), made before the one change
// that saves it (sendPackage in ./packages.ts). The snapshot of every part (./snapshot.ts) is stored
// as a file through src/files.ts; with a PDF function (connected, or `npm run dev:pdf`) each
// recipient's copy is made by it, with that recipient as the pages' party, and the file it stored is
// kept as is: its reply names the stored object (pdf-<sha256>), so nothing is uploaded twice and no
// name or hash comes from here. With no server (local, previews, the demo) the snapshot alone is
// kept. Loaded when someone marks a package as sent.
import { putFile } from '../../files';
import { uid } from '../../model';
import type { StoredFile } from '../../data';
import type { Bundle } from '../../documents/render';
import type { PdfReply } from '../../agent/sdk';
import { packageAsk, type PackageContext } from './packages';
import { makeSnapshot } from './snapshot';
import { hasPdfServer, makePdf } from './DownloadPdf';
import type { DocPackage, DocumentsDb, PackageSent } from './types';

const pdfFile = (reply: PdfReply, at: string): StoredFile => ({ fileId: reply.fileId, name: reply.name, type: 'application/pdf', size: reply.bytes, uploaded: at });

export interface Freeze {
  db: DocumentsDb;
  ctx: PackageContext;
  pkg: DocPackage;
  bundle: Bundle;
  numbering: boolean;
  by: string; // team member id
  at: string; // ISO time
  /** A PDF made already for one recipient (the download Mark as sent follows), kept for their copy instead of making it again. */
  made?: { to: string; reply: PdfReply };
}

/** Stores the snapshot and, with a server, each recipient's PDF; returns what the sent package keeps. Throws, saving nothing in the data, when a PDF can't be made. */
export async function freeze({ db, ctx, pkg, bundle, numbering, by, at, made }: Freeze): Promise<PackageSent> {
  const snapshot = makeSnapshot(db, ctx, pkg, bundle, numbering);
  const blob = new Blob([JSON.stringify(snapshot)], { type: 'application/json' });
  const fileId = uid('f');
  await putFile(fileId, blob);
  const copies: PackageSent['copies'] = [];
  for (const to of pkg.to) {
    if (!hasPdfServer()) {
      copies.push({ to });
      continue;
    }
    if (made?.to === to) {
      copies.push({ to, pdf: pdfFile(made.reply, at) });
      continue;
    }
    const ask = packageAsk(db, ctx, pkg, numbering);
    if (typeof ask === 'string') throw new Error(ask);
    copies.push({ to, pdf: pdfFile(await makePdf({ ...ask, to }), at) });
  }
  return {
    at,
    by,
    bundle: bundle.version?.id ?? 'standard',
    copies,
    snapshot: { fileId, name: `${pkg.name} (as sent).json`, type: 'application/json', size: blob.size, uploaded: at },
  };
}
