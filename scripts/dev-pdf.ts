// `npm run dev:pdf`: the app on its browser sample data, with a PDF function to download from.
// /api/pdf is the real function (src/documents/server/http.ts) on scripts/fake-supabase.ts holding
// the same sample data and on this machine's Chrome, so Download PDF can be driven without the
// live database. Development only: vite.config.ts loads this module in `--mode pdf` and nothing
// else imports it, so no build contains it.
//
// The function draws what the fake database holds: fresh sample data, not the browser's edits.
// Its links point back here: GET /__dev/pdf/object/sign/files/<path> serves the stored file as a
// download, as Supabase's signed links do. POST JSON to /__dev/pdf to stage what a test needs:
//   {"fail": "The browser that draws PDFs didn't start."}   the next request to /api/pdf fails, saying this
import { handlePdfRequest, type PdfEnv } from '../src/documents/server/http';
import { seed } from '../src/seed';
import { diffRecords, writeChanges, type AnyDb } from '../src/records';
import { FakeSupabase } from './fake-supabase';

const COMPANY = 'dev-company';
const ENV: PdfEnv = { supabaseUrl: 'http://supabase.dev', supabaseKey: 'publishable' };
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

let world: Promise<FakeSupabase> | undefined;
let failNext = '';

async function start(): Promise<FakeSupabase> {
  const sb = new FakeSupabase();
  sb.by = 'u-dev';
  sb.companies = [{ id: COMPANY, name: 'Acme Design Build Co.', created_at: '2026-01-01' }];
  sb.roles.set(`${COMPANY}:u-dev`, 'owner');
  await writeChanges(sb.client, COMPANY, diffRecords({}, seed() as unknown as AnyDb, new Map(), 'dev'), { id: 'dev', description: 'Sample data' });
  return sb;
}

/** Serves /api/pdf and /__dev/pdf in `--mode pdf`. */
export async function devPdf(request: Request): Promise<Response> {
  const sb = await (world ??= start());
  const url = new URL(request.url);
  sb.storageUrl = `${url.origin}/__dev/pdf`;
  if (url.pathname === '/api/pdf') {
    if (failNext) {
      const said = failNext;
      failNext = '';
      return reply(500, { error: 'server_error', error_description: said });
    }
    return handlePdfRequest(request, ENV, async () => ({ sb: sb.client, claims: { sub: 'u-dev', email: 'dana@example.com', user_metadata: { full_name: 'Dana Cole' } } }));
  }
  if (request.method === 'POST') {
    failNext = String(((await request.json().catch(() => null)) as { fail?: unknown } | null)?.fail ?? '');
    return reply(200, { fail: failNext });
  }
  const file = sb.objects.get(decodeURIComponent(url.pathname.replace('/__dev/pdf/object/sign/', '')));
  if (!file) return reply(404, { error: 'not_found' });
  const name = url.searchParams.get('download') ?? 'file';
  return new Response(file.bytes, { headers: { 'content-type': file.contentType, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` } });
}
