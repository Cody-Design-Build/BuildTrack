import { hasConstructionAgreement } from '../../core/documents/package';
import { includesAcceptance } from '../../core/documents/budget';
import { useEffect, useState } from 'react';
import { cloud, currentCompany, savedOrWhyNot } from '../../cloud';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { openFile } from '../../components/Attachments';
import type { Budget } from '../../core/money-in/types';
import { recordSignature } from '../../core/money-in/budgets';

export function SignatureRequest({ budget, review, packet }: { budget: Budget; packet?: import('../sdk').SigningPacket; review: () => void }) {
  const { update } = useStore();
  const party = useLookups().party.get(budget.partyId);
  const [name, setName] = useState(party?.name ?? '');
  const [email, setEmail] = useState(party?.person?.email || party?.account?.email || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = budget.signatureRequest;
  const pending = budget.status === 'Sent' && !budget.signedCopy && request?.state !== 'completed';
  async function sync() {
    if (!cloud || busy) return;
    setBusy(true);
    setError('');
    try {
      const problem = await savedOrWhyNot();
      if (problem) throw Error(problem);
      const { data } = await cloud.auth.getSession();
      if (!data.session) throw Error('Sign in again.');
      const response = await fetch('/api/pdf', { method: 'POST', headers: {
        authorization: 'Bearer ' + data.session.access_token, 'x-buildtrack-company': currentCompany() ?? '', 'content-type': 'application/json',
      }, body: JSON.stringify({ signature: { action: request ? 'refresh' : 'prepare', id: budget.id, name, email, packet: request ? undefined : packet } }) });
      const result = await response.json();
      if (!response.ok || !result.request) throw Error(result.error_description || 'Could not load the signature request.');
      update(d => recordSignature(d, budget.id, result.request, result.file));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not check signature status.');
    } finally { setBusy(false); }
  }
  useEffect(() => {
    if (!pending || !request) return;
    void sync();
  }, [budget.id, request?.id, pending]);
  useEffect(() => {
    if (!pending || !request || busy) return;
    const refresh = () => void sync();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  });
  if (!request && (!pending || (!includesAcceptance(budget) && !hasConstructionAgreement(packet?.parts ?? [])))) return null;
  return <section className="card grid gap-2 p-4 text-sm">
    <strong>{request?.state === 'completed' && budget.status === 'Sent' ? 'Signed — awaiting review' : request ? 'SignuDoc' : 'Request signature'}</strong>
    {!request && <div className="flex flex-wrap items-center gap-2">
      <input className="b-input min-w-0 w-full" aria-label="Signer name" value={name} onChange={e => setName(e.target.value)} />
      <input className="b-input min-w-0 w-full" aria-label="Signer email" type="email" value={email} onChange={e => setEmail(e.target.value)} />
      <button className="btn" disabled={!cloud || busy || !name.trim() || !email.trim()} onClick={() => void sync()}>Prepare in SignuDoc</button>
      <p>{cloud ? 'Creates a SignuDoc draft with the selected pages. Review and send it there.' : 'Signing requires a connected company.'}</p>
    </div>}
    {request && <div className="flex flex-wrap items-center gap-3">
      <span>{request.signedBy || request.state}</span>
      {request.origin?.startsWith('https://') && <a className="underline" target="_blank" rel="noreferrer" href={request.origin + '/envelopes/' + encodeURIComponent(request.id) + (request.state === 'draft' ? '/review' : '')}>Open SignuDoc</a>}
      {pending && <button className="btn" disabled={busy} onClick={() => void sync()}>Refresh status</button>}
      {budget.signedCopy && <button className="btn" onClick={() => void openFile(budget.signedCopy!)}>View signed PDF</button>}
      {request.certificate && <button className="btn" onClick={() => void openFile(request.certificate!)}>Certificate</button>}
      {request.state === 'completed' && budget.status === 'Sent' && <button className="btn" onClick={review}>Review approval</button>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
