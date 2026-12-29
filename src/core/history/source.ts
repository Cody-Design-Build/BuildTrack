// Reading history: one interface, two places it comes from. With a database it is record_history
// (src/history-cloud.ts); in browser-only mode (local, previews, the demo) this browser's own
// copy (src/history-local.ts). Pure code: the app and the agent server can both use it.
import type { TeamMember } from '../../data';
import { isVisibleToMe } from '../../model';
import type { HistoryEntry } from './types';

/** Who made a change: a team member when known, always a name to show. */
export interface Who {
  memberId?: string;
  name: string;
}

/** How a change was made: by a person in the app, or for them by an agent or by a command-line connection (cli/). */
export type Via = { kind: 'person' } | { kind: 'agent'; clientId: string; name: string } | { kind: 'cli'; clientId: string; name: string };
/** An agent or command-line connection: how a change was made when not by a person in the app. */
export type Connection = Exclude<Via, { kind: 'person' }>;

/** Whether a row is one `idsStarting` asks for. */
export const startsWithin = (e: { collection: string; recordId: string }, within: NonNullable<HistoryFilter['idsStarting']>) =>
  within.collections.includes(e.collection) && e.recordId.startsWith(within.prefix);

/** Whether a history row is visible to `meId` (private task rows are hidden from other users). */
export function isHistoryEntryVisible(
  entry: { collection: string; before: unknown; after: unknown },
  meId?: string,
): boolean {
  if (entry.collection !== 'tasks') return true;
  const before = entry.before && typeof entry.before === 'object' ? (entry.before as { privateFor?: string }) : null;
  const after = entry.after && typeof entry.after === 'object' ? (entry.after as { privateFor?: string }) : null;
  return isVisibleToMe(before, meId) && isVisibleToMe(after, meId);
}

/** The address every login of the BuildTrack CLI registers as its client_uri (cli/src/login.ts). */
export const CLI_MARKER = 'https://github.com/Cody-Design-Build/BuildTrack#cli';
/** How the CLI names each login's client: "BuildTrack CLI · <connection name>". */
export const CLI_NAME = 'BuildTrack CLI · ';

/** A row of history with who and how worked out. */
export interface ResolvedEntry extends HistoryEntry {
  who: Who;
  via: Via;
}

export interface HistoryFilter {
  /** One record's history. */
  record?: { collection: string; id: string };
  /** The history of the records in these lists whose id starts with `prefix`: a file's tags and links, whose ids start with the file's. */
  idsStarting?: { collections: string[]; prefix: string };
  /** Every row of one change. */
  changeId?: string;
  /** Changes made by this team member (their id in `db.team`). */
  by?: string;
  via?: Via['kind'];
  /** Changes made through this one OAuth client (an agent or a CLI login). */
  clientId?: string;
  collection?: string;
  /** Only entries at or after this time (ISO). */
  since?: string;
  /** Only entries older than this `seq`: the last `seq` of the page before, to page back. */
  before?: number;
  /** Only entries newer than this `seq`, oldest first: to read forward from a change. */
  after?: number;
  limit: number;
}

export interface HistorySource {
  /** Entries matching the filter, newest first (oldest first with `after`), at most `limit`. */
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
  /** Its registered client_uri. */
  uri: string | null;
}

/** The team member behind a signed-in account id: account → email → `db.team`. Someone no longer in the company is a "Former member". */
export function whoOf(by: string | null, members: MemberAccount[], team: TeamMember[]): Who {
  if (!by) return { name: 'Someone' };
  const email = members.find((m) => m.user_id === by)?.email.toLowerCase();
  if (!email) return { name: 'Former member' };
  const member = team.find((t) => t.email?.toLowerCase() === email);
  return member ? { memberId: member.id, name: member.name } : { name: email };
}

/**
 * What an OAuth client is: the CLI, named after its connection, when it registered the CLI's
 * address; otherwise an agent, by its registered name. The address is self-declared, so a client
 * that claims it only changes its label between agent and CLI. It can never pass for a person:
 * that is a change with no client id, which comes from the token.
 */
export function connectionOf(clientId: string, client: { name: string | null; uri: string | null } | undefined): Connection {
  const name = client?.name ?? '';
  if (client?.uri === CLI_MARKER) return { kind: 'cli', clientId, name: (name.startsWith(CLI_NAME) ? name.slice(CLI_NAME.length) : name) || 'a connection' };
  return { kind: 'agent', clientId, name: name || 'An agent' };
}

/** No client id means a person in the app; otherwise the agent or CLI, named when the database can say. */
export function viaOf(clientId: string | null, clients: HistoryClient[]): Via {
  if (!clientId) return { kind: 'person' };
  return connectionOf(clientId, clients.find((c) => c.client_id === clientId));
}
