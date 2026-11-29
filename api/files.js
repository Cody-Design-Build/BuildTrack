// BuildTrack's Files service, served at /api/files: the company's Dropbox connection, for
// Settings → Files. See src/files-server/http.ts and docs/files.md.
//
// Its own function, so it loads only what it needs (no MCP server, no company records).
// `npm run build` bundles the work into api/_files.mjs.
import { handleFilesRequest } from './_files.mjs';

const env = {
  supabaseUrl: process.env.VITE_SUPABASE_URL,
  supabaseKey: process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  dropboxAppKey: process.env.DROPBOX_APP_KEY,
  dropboxAppSecret: process.env.DROPBOX_APP_SECRET,
  tokenKey: process.env.FILES_TOKEN_KEY,
  tokenKeyPrevious: process.env.FILES_TOKEN_KEY_PREVIOUS,
};

export const POST = (request) => handleFilesRequest(request, env);
