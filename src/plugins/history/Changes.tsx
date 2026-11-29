// The Changes page: every change in the company, newest first, by person, by who made it (people,
// agents or the command line), by kind of record and from a day, with agents' changes grouped by
// run; or one agent run alone (`?run=`). The filters live in the address, so a filtered view can
// be linked and survives a reload.
import { useSearchParams } from 'react-router-dom';
import { PageHeader } from '../../components/Layout';
import { dataLists } from '../../pages/DataSettings';
import { useStore } from '../../store';
import { changesFilter } from '../../core/history/changes';
import { words } from '../../core/history/describe';
import { ChangeList } from '../../components/ChangeList';

/** The address's filters, each a select or a day; an empty value is no filter. */
type Key = 'by' | 'via' | 'type' | 'since';

export function Changes() {
  const { db } = useStore();
  const [params, setParams] = useSearchParams();
  const filter = changesFilter(params);
  const value = (k: Key) => params.get(k) ?? '';
  const set = (k: Key, v: string) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      if (v) next.set(k, v);
      else next.delete(k);
      return next;
    }, { replace: true });
  const filtered = (['by', 'via', 'type', 'since'] as const).some((k) => value(k));
  // every list a change can touch, named as Settings → Data names it, else by its own name in words
  const named = new Map(dataLists().map((t) => [t.key, t.label]));
  const lists = Object.keys(db).filter((k) => Array.isArray((db as unknown as Record<string, unknown>)[k]) && k !== 'activity');
  const types = [...named.keys(), ...lists.filter((k) => !named.has(k)).sort()].filter((k) => lists.includes(k));
  const run = params.get('run');
  if (run) {
    return (
      <div className="page scroll">
        <PageHeader title="Changes" />
        <div className="toolbar flex-wrap">
          <span className="text-sm text-muted-foreground">One agent run</span>
          <button type="button" className="btn btn-sm" onClick={() => setParams({}, { replace: true })}>Show all changes</button>
        </div>
        <div className="detail">
          <ChangeList key={run} filter={filter} run={run} records empty="This run isn't in history. The link may be wrong, or the run may be another company's." />
        </div>
      </div>
    );
  }
  return (
    <div className="page scroll">
      <PageHeader title="Changes" />
      <div className="toolbar flex-wrap">
        <select className="btn select-btn" aria-label="Person" value={value('by')} onChange={(e) => set('by', e.target.value)}>
          <option value="">Everyone on the team</option>
          {db.team.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <select className="btn select-btn" aria-label="Made by" value={value('via')} onChange={(e) => set('via', e.target.value)}>
          <option value="">People and agents</option>
          <option value="person">People only</option>
          <option value="agent">Agents only</option>
          <option value="cli">Command line</option>
        </select>
        <select className="btn select-btn" aria-label="Record type" value={value('type')} onChange={(e) => set('type', e.target.value)}>
          <option value="">All records</option>
          {types.map((k) => <option key={k} value={k}>{capital(named.get(k) ?? words(k))}</option>)}
        </select>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          Since
          <input type="date" className="btn select-btn" value={value('since')} onChange={(e) => set('since', e.target.value)} />
        </label>
        {filtered && <button type="button" className="btn btn-sm" onClick={() => setParams({}, { replace: true })}>Clear filters</button>}
      </div>
      <div className="detail">
        <ChangeList key={JSON.stringify(filter)} filter={filter} records runs empty={filtered ? 'No changes match these filters.' : 'No changes yet. Changes show here as soon as anyone on the team, or an agent, makes one.'} />
      </div>
    </div>
  );
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
