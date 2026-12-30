import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { syncSignatures } from '../src/documents/server/signature-sync';

const company = 'sample';
const id = '11111111-1111-1111-1111-111111111111';
const budget = { id: 'test', status: 'Sent', kind: 'Proposal', number: 'P-1',
  signatureRequest: { id, state: 'sent' }, statusDates: { Sent: 'test-date' } };
const key = createHash('sha256').update(JSON.stringify([company, budget.id, 'test-date'])).digest('hex');
Object.assign(process.env, { SIGN_COMPANY_ID: company, SIGN_ORIGIN: 'https://sign.example.org',
  SIGN_API_KEY: 'sample', SIGN_LOCAL_BRIDGE: '0' });
for (const scenario of ['completed', 'pending', 'wrong envelope', 'missing certificate', 'concurrent edit']) {
  let writes = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/records')) {
      const filter = url.searchParams;
      assert.equal(filter.get('company_id'), 'eq.sample');
      if (init?.method === 'PATCH') {
        assert.equal(filter.get('updated_at'), 'eq.original');
        const { data } = JSON.parse(String(init.body));
        assert.equal(data.status, 'Sent');
        assert.equal(data.signatureRequest.state, 'completed');
        assert.ok(data.signedCopy.fileId && data.signatureRequest.certificate.fileId);
        writes++;
        return Response.json(scenario === 'concurrent edit' ? [] : [{ id: budget.id }]);
      }
      assert.equal(filter.get('data->>status'), 'eq.Sent');
      return Response.json(filter.get('id') === 'gt.test' ? [] : [{ id: budget.id, updated_at: 'original', data: budget }]);
    }
    if (url.pathname.includes('/storage/')) return Response.json({ Key: 'sample' });
    if (url.pathname.endsWith(id)) return Response.json({
      id, status: scenario === 'pending' ? 'sent' : 'completed', metadata: { buildtrack: scenario === 'wrong envelope' ? 'wrong' : key },
      completedAt: '2026-01-01T12:00:00Z', signers: [{ role: 'signer', name: 'Example' }],
    });
    if (scenario === 'missing certificate' && url.pathname.endsWith('certificate')) return new Response(null, { status: 404 });
    return new Response('%PDF-sample', { headers: { 'content-type': 'application/pdf' } });
  };
  const sb = createClient('https://db.example.org', 'test', { global: { fetch: globalThis.fetch } });
  const result = await syncSignatures(sb, company);
  assert.deepEqual(result, { checked: 1, imported: Number(scenario === 'completed'),
    failed: Number(['wrong envelope', 'missing certificate'].includes(scenario)) }, scenario);
  assert.equal(writes, Number(['completed', 'concurrent edit'].includes(scenario)));
  console.log('Passed', scenario);
}
