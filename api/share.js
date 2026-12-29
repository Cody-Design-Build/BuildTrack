// BuildTrack's public Live Share Links endpoint, served at /api/share.
// Uses only the publishable Supabase key and tightly locked Postgres RPCs. See src/share/http.ts.
// `npm run build` bundles the work into api/_share.mjs.
import { handleShareRequest } from './_share.mjs';

const env = {
  supabaseUrl: process.env.VITE_SUPABASE_URL,
  supabaseKey: process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
};

const handle = (request) => handleShareRequest(request, env);

export const GET = handle;
export const POST = handle;
