import type { ReactNode } from 'react';
import { PageHeader } from './Layout';

/** A page with just a title and a line of text: features still to come, turned-off plugins, not found. */
export function Placeholder({ title, text }: { title: string; text: ReactNode }) {
  return (
    <div className="page scroll">
      <PageHeader title={title} />
      <div className="detail narrow">
        <section className="card">
          <div className="card-body">
            <p className="form-note">{text}</p>
          </div>
        </section>
      </div>
    </div>
  );
}
