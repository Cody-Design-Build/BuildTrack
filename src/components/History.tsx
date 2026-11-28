// What has happened to a record (a budget, an invoice, a bill…), from the activity feed: the
// Activity card. Every change to a record is in the History panel (src/plugins/history/).
import type { Activity } from '../data';
import { useStore } from '../store';
import { sameDayLabel, timeLabel } from '../model';
import { tone } from '../colors';

/** Activity entries matching a record (a budget, an invoice…), newest first. */
export function History({ match, empty }: { match: (a: Activity) => boolean; empty: string }) {
  const { db } = useStore();
  // newest first; events in the same second keep the order they were recorded in
  const events = db.activity
    .map((a, i) => ({ a, i }))
    .filter(({ a }) => match(a))
    .sort((x, y) => y.a.date.localeCompare(x.a.date) || y.i - x.i)
    .map(({ a }) => a);
  return (
    <section className="card mt-4">
      <div className="card-head"><h2>Activity</h2></div>
      <div className="card-body">
        {events.length === 0 && <p className="text-sm text-muted-foreground">{empty}</p>}
        <ol className="flex flex-col gap-2">
          {events.map((a) => (
            <li key={a.id} className="flex items-start gap-2.5 text-sm">
              <span className="mt-1.5 size-2 shrink-0 rounded-full" style={{ background: tone(a.color) }} />
              <span className="grow">{a.text}</span>
              <span className="whitespace-nowrap text-xs text-muted-foreground">{sameDayLabel(a.date, new Date())} · {timeLabel(a.date)}</span>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
