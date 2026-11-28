import type { ReactNode } from 'react';

/** One card of a Settings section: a title, an optional note under it, then the controls. */
export function SettingsCard({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="card">
      <div className="card-head">
        <h2>{title}</h2>
      </div>
      <div className="card-body">
        {note && <p className="form-note mb-4 text-muted-foreground">{note}</p>}
        {children}
      </div>
    </section>
  );
}
