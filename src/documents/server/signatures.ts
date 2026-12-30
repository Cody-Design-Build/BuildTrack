import { contractFields } from './contractFields';
import { contractProblem } from '../../core/money-in/contract';
import { activeBundle } from '../../core/documents/bundle';
import { includesAcceptance } from '../../core/documents/budget';
import { createHash } from 'node:crypto';
import { PDFDocument } from '@cantoo/pdf-lib';
import { json, loadCompany, type SignedIn } from '../../agent/signin';
import type { Budget } from '../../core/money-in/types';
import type { StoredFile } from '../../data';

export async function signatureWork(auth: SignedIn, input: unknown, render: (id: string, kind: string) => Promise<Response>,
  save: (bytes: Uint8Array, name: string) => Promise<{fileId: string} | Response>) {
  const { SIGN_API_KEY, SIGN_COMPANY_ID, SIGN_OPERATOR, SIGN_ORIGIN } = process.env;
  const { company, user, sb } = auth;
  const error = (message: string) => json(400, { error_description: message });
  if (!SIGN_API_KEY || company.id !== SIGN_COMPANY_ID || user.email !== SIGN_OPERATOR || !SIGN_ORIGIN?.startsWith('https://'))
    return error('Signing is unavailable for this account.');
  const { id, name, email, action } = input as Record<string, unknown>;
  const { db } = await loadCompany(sb, company.id);
  const b = db.budgets.find(x => x.id === id);
  if (!b || b.status !== 'Sent' || b.signedCopy) return error('Use a sent, unsigned proposal or change order.');
  return exchangeSignature(company.id, b, action, save, async (headers, root, key) => {
    if (typeof email !== 'string' || typeof name !== 'string') return error('Check the signer.');
    const parts = (input as {packet?:{parts?:unknown[]}}).packet?.parts;
    const agreement = Array.isArray(parts) && parts.some(p=>p && typeof p==='object' && 'page' in p && p.page==='construction-agreement');
    const managed = agreement && activeBundle(db).pages?.written?.['construction-agreement']?.includes('{{! attach-cancellation }}');
    if (!agreement && !includesAcceptance(b)) return error('This is a review copy. Prepare a contract or enable signature lines first.');
    if (managed && contractProblem(db,b)) return error(contractProblem(db,b));
    const result = await render(b.id, b.kind === 'Proposal' ? 'proposal' : 'change-order');
    if (!result.ok) return result;
    const { fileId, warnings } = await result.json();
    if (warnings?.length) return error('Resolve the PDF warnings before signing: ' + warnings.join(' '));
    const { data } = await sb.storage.from('files').download(company.id + '/' + fileId);
    if (!data) return error('Could not retrieve the document PDF.');
    const bytes = new Uint8Array(await data.arrayBuffer());
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    const signers = [{ ref: 'customer', name, email }];
    let fields;
    if (managed) {
      if (!b.contract?.days || email.toLowerCase()===user.email.toLowerCase()) return error('Choose a buyer distinct from the contractor.');
      fields = await contractFields(bytes,doc,b.contract.days);
      if (!fields) return error('Check the receipt, cancellation forms and signing space before preparing this contract.');
      signers.push({ref:'contractor', name:user.name || db.companyName, email:user.email});
    } else {
      const page = doc.addPage([612,792]);
      page.drawText(b.kind + ' acceptance', { x: 54, y: 700, size: 22 });
      page.drawText('I accept the terms of the preceding document.', { x: 54, y: 650, size: 13 });
      page.drawText('Customer signature', { x: 54, y: 570, size: 12 });
      fields = [{ signer: 'customer', type: 'signature', page: doc.getPageCount(), x: .09, y: .30, width: .5, height: .1 }];
    }
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(await doc.save())], { type: 'application/pdf' }), 'packet.pdf');
    form.set('data', JSON.stringify({ title: (b.kind + ' ' + b.number + ' - ' + b.title).slice(0,120),
      metadata: { buildtrack: key }, signers, fields }));
    headers.set('Idempotency-Key', key);
    const created = await fetch(root, { method: 'POST', headers, body: form, redirect: 'error' });
    return created.ok ? created : error('Check the request in the signing service before retrying.');
  });
}

type Save = (bytes: Uint8Array, name: string) => Promise<{ fileId: string } | Response>;

export async function exchangeSignature(companyId: string, b: Budget, action: unknown, save: Save,
  prepare?: (headers: Headers, root: string, key: string) => Promise<Response>) {
  const { SIGN_ORIGIN, SIGN_API_KEY, SIGN_COMPANY_ID } = process.env;
  const error = (message: string) => json(400, { error_description: message });
  if (!SIGN_API_KEY || !SIGN_ORIGIN?.startsWith('https://') || companyId !== SIGN_COMPANY_ID ||
      b.status !== 'Sent' || b.signedCopy) return error('Signing is unavailable.');
  const prior = b.signatureRequest;
  const headers = new Headers({ Authorization: 'Bearer ' + SIGN_API_KEY });
  const root = new URL('/api/v1/envelopes', process.env.SIGN_LOCAL_BRIDGE === '1' ? 'http://127.0.0.1:3815' : SIGN_ORIGIN).href;
  const key = createHash('sha256').update(JSON.stringify([companyId, b.id, b.statusDates?.Sent])).digest('hex');
  let response: Response;
  if (action === 'prepare' && !prior && prepare) {
    response = await prepare(headers, root, key);
    if (!response.ok) return response;
  } else if (action === 'refresh' && prior && /^[a-f0-9-]{36}$/.test(prior.id)) {
    response = await fetch(root + '/' + prior.id, { headers, redirect: 'error' });
  } else return error('Reload the document and try again.');
  if (!response.ok) return error('Check the request in the signing service before retrying.');
  const envelope = await response.json();
  if (envelope.metadata?.buildtrack !== key || !/^[a-f0-9-]{36}$/.test(envelope.id) || (prior && prior.id !== envelope.id))
    return error('This signature request does not match the document.');
  const state = envelope.expired && envelope.status === 'sent' ? 'expired' : envelope.status;
  const request = { id: envelope.id, origin: new URL(SIGN_ORIGIN).origin, state };
  if (state !== 'completed') return json(200, { request });
  async function download(kind: string): Promise<StoredFile> {
    const res = await fetch(root + '/' + envelope.id + '/files/' + kind, { headers, redirect: 'error' });
    if (!res.ok || !res.headers.get('content-type')?.includes('application/pdf')) throw Error();
    const bytes = new Uint8Array(await res.arrayBuffer());
    const filename = b!.kind + ' ' + b!.number + ' - ' + kind + '.pdf';
    const stored = await save(bytes, filename);
    if (stored instanceof Response) throw Error();
    return { name: filename, fileId: stored.fileId, size: bytes.length, type: 'application/pdf', uploaded: new Date().toISOString() };
  }
  const [file, certificate] = await Promise.all([download('signed'), download('certificate')]);
  const signedBy = envelope.signers.filter((s: {role:string}) => s.role === 'signer').map((s: {name:string}) => s.name).join(', ');
  return json(200, { request: { ...request, signedBy, date: new Date(envelope.completedAt).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" }), certificate }, file });
}
