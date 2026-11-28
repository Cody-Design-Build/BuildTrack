// Reading record_history (supabase/migrations/20261128223744_record_history.sql) for a company:
// the filter as a query, and each row with who made it (company_team) and through which agent
// (history_clients). The app (src/history-cloud.ts) and the agent server (ctx.history) both read
// history through it, each with its own signed-in client, so the access rules apply.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { TeamMember } from '../../data';
import { viaOf, whoOf, type HistoryClient, type HistoryFilter, type MemberAccount, type ResolvedEntry } from './source';
import type { HistoryEntry } from './types';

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

/** Entries matching the filter, newest first. `team` is `db.team`, to name the people behind the accounts. */
export async function readHistory(sb: SupabaseClient, company: string, team: TeamMember[], { record, by, via, collection, since, before, limit }: HistoryFilter): Promise<ResolvedEntry[]> {
  const members = sb.rpc('company_team', { company }).then(({ data, error }) => {
    if (error) throw new Error(error.message);
    return data as MemberAccount[];
  });
  // when the database can't name the agents, they're shown as "An agent"
  const clients = sb.rpc('history_clients', { company }).then(({ data, error }) => (error ? [] : (data as HistoryClient[])));
  let q = sb.from('record_history').select(COLUMNS).eq('company_id', company).order('seq', { ascending: false }).limit(limit);
  if (record) q = q.eq('collection', record.collection).eq('record_id', record.id);
  if (collection) q = q.eq('collection', collection);
  if (via === 'person') q = q.is('client_id', null);
  if (via === 'agent') q = q.not('client_id', 'is', null);
  if (since) q = q.gte('at', since);
  if (before !== undefined) q = q.lt('seq', before);
  if (by) {
    const email = team.find((t) => t.id === by)?.email?.toLowerCase();
    const account = (await members).find((m) => m.email.toLowerCase() === email)?.user_id;
    if (!account) return [];
    q = q.eq('by', account);
  }
  const [m, c, { data, error }] = await Promise.all([members, clients, q]);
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
    who: whoOf(r.by, m, team),
    via: viaOf(r.client_id, c),
  }));
}
