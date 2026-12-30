import { documentTitle } from '../../core/documents/title';
// After a document is downloaded or printed from its page: "Sent this to Maya Harper? Mark as sent",
// a small bar in the corner that can be closed. Mark as sent saves a sent package of what was just
// downloaded (the document alone, or the layout's package) in one change, as the package page's
// Mark as sent does: the document moves by its kind's rule, and the package keeps the snapshot and,
// with a server, the very PDF that was downloaded. Offered only for kinds that change when sent (not
// bills). The rules and the snapshot load when the button is pressed.
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Send, X } from 'lucide-react';
import { useStoreOf } from '../../store';
import { meOf, partyName, uid } from '../../model';
import type { DocumentRef } from '../../core/documents/kinds';
import type { Layout } from '../../core/documents/package';
import { dataSources } from '../../core/documents/data';
import { customerOf } from '../../core/documents/merge';
import { usualRecipients } from '../../core/documents/sent';
import type { Bundle } from '../../documents/render';
import type { PdfReply } from '../../agent/sdk';
import { documentKinds, fileUses, usePlugins } from '../registry';
import type { DocumentsDb } from './types';

export interface Offer {
  doc: DocumentRef;
  layout?: Layout;
  reply?: PdfReply; // the PDF just downloaded, when a server made one
}

export function SentBar({ offer, bundle, onClose }: { offer: Offer; bundle?: Bundle; onClose: () => void }) {
  const { db, update } = useStoreOf<DocumentsDb>();
  const latest = useRef(db);
  latest.current = db;
  const plugins = usePlugins();
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState('');
  const [done, setDone] = useState<string>();
  const { doc, layout, reply } = offer;
  const party = doc.partyId || customerOf(db, doc.jobId);
  const to = usualRecipients(db, documentKinds(plugins), doc) ?? (party ? [party] : []);
  const names = to.map((id) => partyName(db, id)).filter(Boolean);

  const mark = async () => {
    setBusy(true);
    setWhy('');
    try {
      const [{ customize, sendPackage, whyNotSend }, { freeze }] = await Promise.all([import('./packages'), import('./send')]);
      const ctx = (d: DocumentsDb) => ({ kinds: documentKinds(plugins), sources: dataSources(plugins), files: fileUses(d) });
      const id = uid('pk');
      const at = new Date().toISOString();
      const now = latest.current;
      const name = documentTitle(now, doc.jobId, layout?.label ?? documentKinds(plugins).find((k) => k.id === doc.kind)?.label ?? 'Document', doc.number || doc.id);
      const make = (d: DocumentsDb) => customize(d, ctx(d), doc, layout, id, at, name);
      const draft = make(now);
      const pkg = draft.packages.find((p) => p.id === id);
      const refused = pkg ? whyNotSend(draft, ctx(draft), pkg) : `${doc.name} couldn't be put in a package.`;
      if (refused || !pkg || !bundle) return setWhy(refused || 'The document templates are still loading. Try again in a moment.');
      const sent = await freeze({
        db: draft, ctx: ctx(draft), pkg, bundle, numbering: layout?.numbering ?? true, by: meOf(now)?.id ?? '', at,
        made: reply && pkg.to.length === 1 && pkg.to[0] === party ? { to: party, reply } : undefined,
      });
      const later = latest.current;
      const again = make(later);
      const stillWhy = again.packages.some((p) => p.id === id) ? whyNotSend(again, ctx(again), again.packages.find((p) => p.id === id)!) : `${doc.name} couldn't be put in a package.`;
      if (stillWhy) return setWhy(stillWhy);
      update((d) => sendPackage(make(d as DocumentsDb), ctx(d as DocumentsDb), id, sent));
      setDone(id);
    } catch (e) {
      setWhy(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="region" aria-label="Mark as sent" className="fixed right-4 bottom-4 z-40 flex max-w-sm items-start gap-3 rounded-lg border bg-background p-3 text-sm shadow-lg">
      <Send size={16} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
      <div className="grid min-w-0 gap-2">
        {done ? (
          <p role="status">Marked as sent. <Link className="text-primary hover:underline" to={`/packages/${done}`} onClick={onClose}>Open the package</Link></p>
        ) : (
          <>
            <p>Sent this to {names.length ? names.join(', ') : 'someone'}?</p>
            {why && <p role="alert" className="text-[var(--destructive)]">{why}</p>}
            <div><button type="button" className="btn primary" disabled={busy || !to.length} onClick={() => void mark()}>{busy ? 'Marking…' : 'Mark as sent'}</button></div>
          </>
        )}
      </div>
      <button type="button" className="btn icon-only ml-auto" aria-label="Close" onClick={onClose}><X size={14} /></button>
    </div>
  );
}
