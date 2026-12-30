import { createClient } from '@supabase/supabase-js';
import { syncSignatures } from '../src/documents/server/signature-sync';

const { SIGN_COMPANY_ID, SIGN_SYNC_URL, SIGN_SYNC_SERVICE_KEY, SIGN_ORIGIN, SIGN_API_KEY } = process.env;
if (!SIGN_COMPANY_ID || !SIGN_SYNC_URL || !SIGN_SYNC_SERVICE_KEY || !SIGN_ORIGIN || !SIGN_API_KEY)
  throw Error('Missing signature worker configuration');
const client = createClient(SIGN_SYNC_URL, SIGN_SYNC_SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const result = await syncSignatures(client, SIGN_COMPANY_ID);
console.log(result);
if (result.failed) process.exitCode = 1;
