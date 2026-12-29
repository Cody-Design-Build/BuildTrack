import { Link } from 'react-router-dom';
import { Empty, Row, Section } from '../../components/Detail';
import { Pill } from '../../components/Status';
import { useStore } from '../../store';
import { money } from '../../model';
import { documentRefs } from '../../core/documents/kinds';
import { documentKinds, usePlugins } from '../registry';

/** The money records a person or company is on (documents/v1): proposals and invoices to them, bills from them. */
export function PartyDocuments({ partyId }: { partyId: string }) {
  const { db } = useStore();
  const docs = documentRefs(db, documentKinds(usePlugins()), { partyId });
  return (
    <Section title="Money records" count={docs.length}>
      {docs.length === 0 && <Empty>No money records</Empty>}
      {docs.map((d) => (
        <Row key={`${d.kind}:${d.id}`}>
          <Link to={d.href} className="truncate text-sm font-medium text-foreground hover:text-primary">{d.name}</Link>
          <Pill label={d.status} color={d.color} />
          <span className="ml-auto text-sm tabular-nums">{d.amount === undefined ? '' : money(d.amount)}</span>
        </Row>
      ))}
    </Section>
  );
}
