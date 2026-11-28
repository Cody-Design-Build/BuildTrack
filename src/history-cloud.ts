// History from the database (record_history, see supabase/migrations/…_record_history.sql) for
// the open company: who made each change worked out from the company's members, and agents
// named through history_clients().
import type { TeamMember } from './data';
import { cloud, companyTeam, currentCompany, savePending } from './cloud';
import { viaOf, whoOf, type HistoryClient, type HistorySource } from './core/history/source';
import type { HistoryEntry } from './core/history/types';

interface Row {
  seq: number;
  collection: string;
  record_id: string;
  op: HistoryEntry['op'];
  before: unknown;
  after: unknown;
  at: string;
  by: string | null;
  client_id: string | null;
  change_id: string;
  description: string | null;
  context: HistoryEntry['context'];
}

const COLUMNS = 'seq,collection,record_id,op,before,after,at,by,client_id,change_id,description,context';

/** The agents in the company's history. When the database can't say, they're shown as "An agent". */
async function clientsOf(company: string): Promise<HistoryClient[]> {
  const { data, error } = await cloud!.rpc('history_clients', { company });
  return error ? [] : (data as HistoryClient[]);
}

/** `team` is `db.team`, to name the people behind the accounts. */
export function cloudHistory(team: TeamMember[]): HistorySource {
  return {
    async list({ record, by, via, collection, since, before, limit }) {
      await savePending(); // so a change made a moment ago is listed
      const company = currentCompany();
      if (!company) throw new Error('No company is open');
      const people = Promise.all([companyTeam(), clientsOf(company)]);
      let q = cloud!.from('record_history').select(COLUMNS).eq('company_id', company).order('seq', { ascending: false }).limit(limit);
      if (record) q = q.eq('collection', record.collection).eq('record_id', record.id);
      if (collection) q = q.eq('collection', collection);
      if (via === 'person') q = q.is('client_id', null);
      if (via === 'agent') q = q.not('client_id', 'is', null);
      if (since) q = q.gte('at', since);
      if (before !== undefined) q = q.lt('seq', before);
      if (by) {
        const email = team.find((t) => t.id === by)?.email?.toLowerCase();
        const account = (await people)[0].find((m) => m.email.toLowerCase() === email)?.user_id;
        if (!account) return [];
        q = q.eq('by', account);
      }
      const [[members, clients], { data, error }] = await Promise.all([people, q]);
      if (error) throw new Error(error.message);
      return (data as Row[]).map((r) => ({
        seq: r.seq,
        collection: r.collection,
        recordId: r.record_id,
        op: r.op,
        before: r.before,
        after: r.after,
        at: r.at,
        by: r.by,
        clientId: r.client_id,
        changeId: r.change_id,
        description: r.description,
        context: r.context,
        who: whoOf(r.by, members, team),
        via: viaOf(r.client_id, clients),
      }));
    },
  };
}
