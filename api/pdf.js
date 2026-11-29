// BuildTrack's PDF function, served at /api/pdf: a PDF of any document, for the app, agents
// (download_pdf) and the command line alike. See src/documents/server/http.ts.
//
// Its own function file, so Chromium (about 75 MB) is traced into this function only, never into
// api/mcp.js. `npm run build` bundles the work into api/_pdf.mjs.
import { handlePdfRequest } from './_pdf.mjs';

const env = {
  supabaseUrl: process.env.VITE_SUPABASE_URL,
  supabaseKey: process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  vercelEnv: process.env.VERCEL_ENV,
  dropboxAppKey: process.env.DROPBOX_APP_KEY,
  dropboxAppSecret: process.env.DROPBOX_APP_SECRET,
  tokenKey: process.env.FILES_TOKEN_KEY,
  tokenKeyPrevious: process.env.FILES_TOKEN_KEY_PREVIOUS,
};

const handle = (request) => handlePdfRequest(request, env);

export const GET = handle;
export const POST = handle;
