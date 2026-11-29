// On a document's page (`recordSections`): each sent package it went out in, "Sent Nov 28 in
// Proposal 12-1 - Proposal + contract to Maya Harper", linking to the package, newest first.
// Nothing when it hasn't been sent in a package.
import { Link } from 'react-router-dom';
import { useStoreOf } from '../../store';
import { fmtDate, partyName } from '../../model';
import { documentOf } from '../../core/documents/kinds';
import { localYmd } from '../../core/documents/model';
import { documentKinds, usePlugins } from '../registry';
import type { DocumentsDb } from './types';

export function SentIn({ collection, id }: { collection: string; id: string }) {
  const { db } = useStoreOf<DocumentsDb>();
  const found = documentOf(db, documentKinds(usePlugins()), collection, id);
  if (!found) return null;
  const kind = found.kind.id;
  const holds = (pkgId: string) => db.packageParts.some((x) => x.packageId === pkgId && 'document' in x.part && x.part.document !== 'this' && x.part.document.kind === kind && x.part.document.id === id);
  const sent = db.packages
    .filter((p) => p.sent && ((p.about?.kind === kind && p.about.id === id) || holds(p.id)))
    .sort((a, b) => b.sent!.at.localeCompare(a.sent!.at));
  if (!sent.length) return null;
  return (
    <section className="card mt-4" aria-label="Sent in">
      <div className="card-head"><h2>Sent</h2></div>
      <ul className="card-body grid gap-1.5 text-sm">
        {sent.map((p) => (
          <li key={p.id}>
            Sent {fmtDate(localYmd(p.sent!.at))} in <Link className="text-primary hover:underline" to={`/packages/${p.id}`}>{p.name}</Link>
            {p.to.length > 0 && <span className="text-muted-foreground"> to {p.to.map((t) => partyName(db, t) || 'someone deleted').join(', ')}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
