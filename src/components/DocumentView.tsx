// Draws any document (src/core/documents/model.ts) black on white: on its page's Document view
// and, through DocPage, as the printed copy. The only place a document's look is decided.
import { money } from '../model';
import { longDate, type DocCell, type DocColumn, type DocumentModel } from '../core/documents/model';

const cents = (n: number) => money(n, true);

function Cell({ column, value }: { column: DocColumn; value: DocCell }) {
  switch (column.type) {
    case 'text':
      return <td>{value ?? <span className="bd-muted">—</span>}</td>;
    case 'note':
      return <td className="bd-muted">{value}</td>;
    case 'money':
      return <td className="bd-num">{cents(Number(value))}</td>;
  }
}

export function DocumentView({ doc }: { doc: DocumentModel }) {
  const { columns, sections } = doc.table;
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
      {doc.notes && <p className="bd-notes">{doc.notes}</p>}

      <table className="bd-lines">
        <thead>
          <tr>
            {columns.map((c) => <th key={c.label} className={c.type === 'money' ? 'bd-num' : undefined}>{c.label}</th>)}
          </tr>
        </thead>
        {sections.map((rows, s) => (
          <tbody key={s}>
            {rows.map((r, i) => <tr key={i}>{r.cells.map((v, c) => <Cell key={c} column={columns[c]} value={v} />)}</tr>)}
          </tbody>
        ))}
      </table>

      <div className="bd-keep">
        <section className="bd-totals">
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
        </section>
        <section className="bd-sign">
          <p className="bd-muted">{doc.closing}</p>
        </section>
      </div>
    </article>
  );
}
