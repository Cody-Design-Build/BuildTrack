import assert from 'node:assert/strict';
import { companyProvider, companyReturn } from '../src/companyLogin';

assert.equal(companyProvider('custom:company'), 'custom:company');
for (const value of [undefined, '', 'google', 'custom:', 'custom:company&redirect_to=elsewhere']) {
  assert.equal(companyProvider(value), undefined);
}
const consent = 'https://example.test/oauth/consent?authorization_id=agent';
assert.deepEqual(companyReturn(consent), { callback: false, redirectTo: consent });
for (const suffix of ['&code=expired', '&error=access_denied&error_description=denied', '#error=access_denied', '#access_token=token']) {
  assert.deepEqual(companyReturn(consent + suffix), { callback: true, redirectTo: consent });
}
console.log('PASS company provider, error return, callback cleanup and agent consent');
