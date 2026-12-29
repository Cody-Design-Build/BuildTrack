// History: every version of every record, kept by the database (record_history, see
// supabase/migrations/20261128223744_record_history.sql). Each save is one change, with an id the
// client makes and a description in plain words. Pure types, shared by the app and the agent server.

/** What a client says about one change. `id` and `description` get their own columns; the rest is kept as `context`. */
export interface ChangeContext {
  id: string;
  description?: string;
  /** The agent tool that made it. */
  tool?: string;
  /** Why, in the agent's words. */
  reason?: string;
  /** A label the CLI gives its runs. */
  label?: string;
  /** How the person said yes to a change that asks first: a form in the agent, a CLI flag, or the agent passing `confirmed`. */
  confirmed?: 'form' | 'flag' | 'agent';
}

/** One record's change, before it is saved or as read back from history. */
export interface RecordChange {
  collection: string;
  recordId: string;
  op: 'insert' | 'update' | 'delete';
  before: unknown;
  after: unknown;
}

/** A row of record_history. */
export interface HistoryEntry extends RecordChange {
  seq: number;
  at: string;
  by: string | null;
  clientId: string | null;
  changeId: string;
  description: string | null;
  context: Omit<ChangeContext, 'id' | 'description'> | null;
}
