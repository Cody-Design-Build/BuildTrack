// BuildTrack's MCP server for AI agents, served at /mcp (and its sign-in metadata at
// /.well-known/oauth-protected-resource/mcp); see vercel.json and docs/agents.md.
//
// The work is in src/agent/. `npm run build` bundles it into api/_agent.mjs (one file, so
// Node can load it as it is; Vercel's own per-file build would leave imports Node can't resolve).
//
// The files tools run the Files service in this process (src/agent/http.ts: filesFor), so this
// function reads the same Dropbox settings as api/files.js.
import { handleAgentRequest, ownOrigin } from './_agent.mjs';

const env = {
  supabaseUrl: process.env.VITE_SUPABASE_URL,
  supabaseKey: process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  appUrl: ownOrigin(process.env),
  dropboxAppKey: process.env.DROPBOX_APP_KEY,
  dropboxAppSecret: process.env.DROPBOX_APP_SECRET,
  tokenKey: process.env.FILES_TOKEN_KEY,
  tokenKeyPrevious: process.env.FILES_TOKEN_KEY_PREVIOUS,
};

const handle = (request) => handleAgentRequest(request, env);

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
export const OPTIONS = handle;
