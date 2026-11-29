// Draws any document (src/core/documents/model.ts) black on white: on its page's Document view
// and, through DocPage, as the printed copy. The only place a document's look is decided.
import { money } from '../model';
import { longDate, type DocBody, type DocCell, type DocColumn, type DocRow, type DocumentModel } from '../core/documents/model';

const cents = (n: number) => money(n, true);
const numeric = (c: DocColumn) => c.type !== 'text' && c.type !== 'note';

function Cell({ column, value, sub }: { column: DocColumn; value: DocCell; sub?: string }) {
  switch (column.type) {
    case 'text':
      return <td>{value ?? <span className="bd-muted">—</span>}{sub && <div className="bd-muted">{sub}</div>}</td>;
    case 'note':
      return <td className="bd-muted">{value}</td>;
    case 'money':
      return <td className="bd-num">{cents(Number(value))}</td>;
    case 'percent':
      return <td className="bd-num">{`${Math.round(Number(value) * 10) / 10}%`}</td>;
    case 'quantity':
      return <td className="bd-num">{value}</td>;
    case 'blank':
      return <td className="bd-num bd-blank">&nbsp;</td>;
  }
}

function Row({ row, columns }: { row: DocRow; columns: DocColumn[] }) {
  switch (row.kind) {
    case 'line':
      return <tr>{row.cells.map((v, c) => <Cell key={c} column={columns[c]} value={v} sub={c === 0 ? row.sub : undefined} />)}</tr>;
    case 'heading':
      return <tr className="bd-group"><td colSpan={columns.length}>{row.text}{row.title ? ` · ${row.title}` : ''}</td></tr>;
    case 'subheading':
      return <tr className="bd-subgroup"><td colSpan={columns.length}>{row.text}</td></tr>;
    case 'subtotal':
    case 'total': {
      const tail = columns.slice(columns.length - row.cells.length);
      const span = columns.length - row.cells.length;
      return (
        <tr className="bd-subtotal">
          <td colSpan={span > 1 ? span : undefined}>{row.kind === 'subtotal' ? <>{row.of} subtotal</> : row.label}</td>
          {row.cells.map((v, c) => <Cell key={c} column={tail[c]} value={v} />)}
        </tr>
      );
    }
    case 'group':
      return (
        <tr className="bd-group-only">
          <td>
            <div className="bd-strong">{row.name}</div>
            <div className="bd-muted">{row.items.join(' · ')}</div>
          </td>
          {row.cells.map((v, c) => <Cell key={c} column={columns[c + 1]} value={v} />)}
        </tr>
      );
  }
}

function Body({ body, kind }: { body: DocBody; kind: DocumentModel['kind'] }) {
  if (body.kind === 'empty') return <p className="bd-muted bd-empty">{body.text}</p>;
  if (body.kind === 'scope') {
    return (
      <section className="bd-scope">
        <div className="bd-label">Scope of work</div>
        {body.groups.map((g) => (
          <div key={g.name} className="bd-scope-group">
            <div className="bd-strong">{g.name}</div>
            <ul>
              {g.items.map((l, i) => (
                <li key={i}>
                  {l.name}
                  {l.quantity !== undefined && <span className="bd-muted"> · {l.quantity}</span>}
                  {l.description && <div className="bd-muted">{l.description}</div>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    );
  }
  const { columns, sections } = body;
  return (
    <table className={'bd-lines' + (kind === 'invoice' ? ' bd-invoice' : '')}>
      <thead>
        <tr>
          {columns.map((c) => <th key={c.label} className={numeric(c) ? 'bd-num' : undefined}>{c.label}</th>)}
        </tr>
      </thead>
      {sections.map((rows, s) => (
        <tbody key={s}>
          {rows.map((r, i) => <Row key={i} row={r} columns={columns} />)}
        </tbody>
      ))}
    </table>
  );
}

export function DocumentView({ doc }: { doc: DocumentModel }) {
  const closing = (
    <>
      {doc.totals.length > 0 && <section className="bd-totals">
        <table>
          <tbody>
            {doc.totals.map((t, i) => (
              <tr key={i} className={t.grand ? 'bd-grand' : undefined}>
                {t.payment ? (
                  <th>{`${t.label} `}{longDate(t.payment.date)} <span className="bd-muted">· {t.payment.method}{t.payment.reference ? ` #${t.payment.reference}` : ''}</span></th>
                ) : (
                  <th>{t.label}</th>
                )}
                <td>{t.payment && '−'}{cents(t.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>}
      <section className="bd-sign">
        <p className="bd-muted">{doc.closing}</p>
        {doc.approval && <p className="bd-approved">Approved by {doc.approval.by} on {longDate(doc.approval.date)}.</p>}
        {doc.signatures && (
          <div className="bd-sign-grid">
            {doc.signatures.map((s, i) => (
              <div key={i}>
                <div className="bd-sign-line">{s.date && longDate(s.date)}</div>
                <div className="bd-sign-cap">{s.caption}{s.name !== undefined ? ` — ${s.name}` : ''}</div>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
  return (
    <article className="budget-doc" aria-label={`${doc.name} document`}>
      {doc.stamp && <div className={'bd-stamp' + (doc.stamp === 'Paid' ? ' bd-stamp-paid' : '')} aria-hidden>{doc.stamp}</div>}

      <header className="bd-head">
        <div>
          <div className="bd-company">{doc.company.name}</div>
          {doc.company.license && <div className="bd-muted">License #{doc.company.license}</div>}
        </div>
        <div className="bd-head-right">
          <div className="bd-kind">{doc.type}</div>
          <table className="bd-meta">
            <tbody>
              {doc.meta.map((r) => <tr key={r.label}><th>{r.label}</th><td>{'text' in r ? r.text : longDate(r.date)}</td></tr>)}
            </tbody>
          </table>
        </div>
      </header>

      <section className="bd-parties">
        {doc.parties.map((p) => (
          <div key={p.label}>
            <div className="bd-label">{p.label}</div>
            <div className="bd-strong">{p.name}</div>
            {p.address && <div>{p.address}</div>}
            {p.note && <div className="bd-muted">{p.note}</div>}
          </div>
        ))}
      </section>

      {doc.title && <h2 className="bd-title">{doc.title}</h2>}
      {typeof doc.notes === 'object' ? <p className="bd-muted">{doc.notes.missing}</p> : doc.notes && <p className="bd-notes">{doc.notes}</p>}

      {doc.body && <Body body={doc.body} kind={doc.kind} />}

      {doc.files?.length ? (
        <section className="mt-4">
          <div className="bd-label">Files included</div>
          <ul className="bd-files">
            {doc.files.map((f, i) => <li key={i}>{f}</li>)}
          </ul>
        </section>
      ) : null}

      {doc.kind === 'proposal' || doc.kind === 'change-order' ? closing : <div className="bd-keep">{closing}</div>}
    </article>
  );
}
