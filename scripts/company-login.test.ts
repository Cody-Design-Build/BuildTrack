import assert from 'node:assert/strict';
import { companyProvider, companyReturn, workspaceOrigin } from '../src/companyLogin';

assert.equal(companyProvider('custom:company'), 'custom:company');
for (const value of [undefined, '', 'google', 'custom:', 'custom:company&redirect_to=elsewhere']) {
  assert.equal(companyProvider(value), undefined);
}
const consent = 'https://example.test/oauth/consent?authorization_id=agent';
assert.deepEqual(companyReturn(consent), { callback: false, redirectTo: consent });
for (const suffix of ['&code=expired', '&error=access_denied&error_description=denied', '#error=access_denied', '#access_token=token']) {
  assert.deepEqual(companyReturn(consent + suffix), { callback: true, redirectTo: consent });
}

assert.equal(workspaceOrigin(undefined), undefined);
assert.equal(workspaceOrigin(''), undefined);
assert.equal(workspaceOrigin('https://ai.example.test/'), 'https://ai.example.test');
for (const invalid of ['http://localhost', 'https://name@example.test', '//example.test', 'https://example.test/path', 'https://example.test?q=1']) {
  assert.equal(workspaceOrigin(invalid), undefined);
}
assert.equal(companyReturn('https://example.test/?workspace=1&code=used').redirectTo, 'https://example.test/?workspace=1');
console.log('PASS company provider, callback cleanup, agent consent and trusted workspace origins');

assert.equal(companyReturn('https://example.test/settings?section=connections#connection_state=sample&connection_code=sample').callback, false);
