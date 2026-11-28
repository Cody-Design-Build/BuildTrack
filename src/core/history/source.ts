// Reading history: one interface, two places it comes from. With a database it is record_history
// (src/history-cloud.ts); in browser-only mode (local, previews, the demo) this browser's own
// copy (src/history-local.ts). Pure code: the app and the agent server can both use it.
import type { TeamMember } from '../../data';
import type { HistoryEntry } from './types';

/** Who made a change: a team member when known, always a name to show. */
export interface Who {
  memberId?: string;
  name: string;
}

/** How a change was made: by a person in the app, or by an agent acting for them. */
export type Via = { kind: 'person' } | { kind: 'agent'; clientId: string; name: string };

/** A row of history with who and how worked out. */
export interface ResolvedEntry extends HistoryEntry {
  who: Who;
  via: Via;
}

export interface HistoryFilter {
  /** One record's history. */
  record?: { collection: string; id: string };
  /** Changes made by this team member (their id in `db.team`). */
  by?: string;
  via?: Via['kind'];
  collection?: string;
  /** Only entries at or after this time (ISO). */
  since?: string;
  /** Only entries older than this `seq`: the last `seq` of the page before, to page back. */
  before?: number;
  limit: number;
}

export interface HistorySource {
  /** Entries matching the filter, newest first, at most `limit`. */
  list(filter: HistoryFilter): Promise<ResolvedEntry[]>;
}

/** A company member as the database lists them (company_team). */
export interface MemberAccount {
  user_id: string | null;
  email: string;
}

/** An OAuth client that appears in a company's history (history_clients). */
export interface HistoryClient {
  client_id: string;
  name: string | null;
}

/** The team member behind a signed-in account id: account → email → `db.team`. Someone no longer in the company is a "Former member". */
export function whoOf(by: string | null, members: MemberAccount[], team: TeamMember[]): Who {
  if (!by) return { name: 'Someone' };
  const email = members.find((m) => m.user_id === by)?.email.toLowerCase();
  if (!email) return { name: 'Former member' };
  const member = team.find((t) => t.email?.toLowerCase() === email);
  return member ? { memberId: member.id, name: member.name } : { name: email };
}

/** No client id means a person in the app; otherwise the agent, named when the database can say. */
export function viaOf(clientId: string | null, clients: HistoryClient[]): Via {
  if (!clientId) return { kind: 'person' };
  return { kind: 'agent', clientId, name: clients.find((c) => c.client_id === clientId)?.name || 'An agent' };
}
