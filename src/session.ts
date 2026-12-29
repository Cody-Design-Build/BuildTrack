// Who is signed in. Kept apart from cloud.ts (which talks to Supabase) so that code shared with
// the agent server (src/agent/) can ask without pulling in the browser app.
//
// The browser has one signed-in person, kept here. The agent server serves many requests at once,
// each for its own person and company, so it runs each one in a request scope (AsyncLocalStorage,
// set up in src/agent/server.ts) and tells this file where to read it; this file imports nothing
// from Node, so the browser bundle stays free of it.
import type { PluginBase } from './plugins/sdk';

export type SignedInAccount = { email: string; name: string };

/** What one agent request acts as: the person and the company's plugins that are on. */
export interface RequestScope {
  account: SignedInAccount;
  plugins: PluginBase[];
}

let account: SignedInAccount | null = null;
let currentScope: () => RequestScope | undefined = () => undefined;

/** The agent request being served, if any (never in the browser). */
export const requestScope = () => currentScope();

/** Called once by the agent server with where each request's scope is kept. */
export function readRequestScopeFrom(get: () => RequestScope | undefined) {
  currentScope = get;
}

/** The signed-in account (email and name), or null when not connected. */
export const signedInAccount = (): SignedInAccount | null => currentScope()?.account ?? account;

export function setSignedInAccount(next: SignedInAccount | null) {
  account = next;
}
