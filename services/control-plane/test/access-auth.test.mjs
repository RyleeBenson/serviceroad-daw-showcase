import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createAccessVerifier, createRequestAuthorizer } from '../src/access-auth.mjs';
import { productionBoundary, loopbackHost } from '../src/config.mjs';
import { createAzureCredential } from '../src/azure-credential.mjs';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const now = 1770000000000;
const issuer = 'https://unit-test.cloudflareaccess.com';
const access = { issuer, audience: 'test-audience', allowedEmails: new Set(['owner@example.test']) };
const claims = { iss: issuer, aud: ['test-audience'], sub: 'owner-subject', email: 'owner@example.test', iat: now/1000-30, exp: now/1000+300 };
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
const dependencies = { now: () => now, fetchImpl: async url => { assert.equal(url, `${issuer}/cdn-cgi/access/certs`); return Response.json({ keys: [jwk] }); } };
function token(overrides = {}, header = {}) {
  const parts = [{alg: 'RS256', kid: 'test-key', ...header}, {...claims, ...overrides}].map(value => Buffer.from(JSON.stringify(value)).toString('base64url'));
  return `${parts.join('.')}.${sign('RSA-SHA256', Buffer.from(parts.join('.')), privateKey).toString('base64url')}`;
}
test('valid cryptographic owner assertion is accepted; untrusted identity headers are ignored', async () => {
  assert.deepEqual(await createAccessVerifier(access, dependencies)(token()), { subject: claims.sub, email: claims.email });
});
for (const [name, value] of Object.entries({ missing: undefined, malformed: 'junk', unsigned: 'e30.e30.', forged: token().split('.').map((part,index) => index === 2 ? (part[0] === 'A' ? 'B' : 'A') + part.slice(1) : part).join('.'), expired: token({exp: now/1000}), wrongAudience: token({aud:['other']}), wrongIssuer: token({iss:'https://other.cloudflareaccess.com'}), unauthorizedOwner: token({email:'other@example.test'}), absentEmail: token({email:null}), notYetValid: token({nbf:now/1000+60}), futureIssued: token({iat:now/1000+60}), badAlgorithm: token({}, {alg:'HS256'}) })) {
  test(`rejects ${name} assertion`, async () => { await assert.rejects(createAccessVerifier(access, dependencies)(value), { code:'authentication_required' }); });
}
test('JWKS failure denies access without network/CLI fallback', async () => {
  await assert.rejects(createAccessVerifier(access, { ...dependencies, fetchImpl: async () => { throw new Error('offline'); } })(token()), {code:'authentication_required'});
});
const settings = { production:true, access, publicOrigin:'https://workstation.example.test', allowedOrigins:new Set(['https://workstation.example.test']) };
test('direct Azure requests cannot bypass authentication through spoofed identity headers', async () => {
  const authorize = createRequestAuthorizer(settings, dependencies);
  await assert.rejects(authorize({method:'GET',headers:{'cf-access-authenticated-user-email':claims.email}}), {code:'authentication_required'});
  await assert.rejects(authorize({method:'GET',headers:{'cf-access-jwt-assertion':'forged'}}), {code:'authentication_required'});
  const request = {method:'GET',headers:{'cf-access-jwt-assertion':token()}};
  await authorize(request); assert.equal(request.identity.email, claims.email);
});
test('production mutations require exact same origin even with valid JWT', async () => {
  const authorize = createRequestAuthorizer(settings, dependencies);
  for (const origin of [undefined, 'null', 'https://evil.example.test']) {
    await assert.rejects(authorize({method:'POST',headers:{origin,'cf-access-jwt-assertion':token()}}), error => error.status === 403);
  }
  await authorize({method:'POST',headers:{origin:settings.publicOrigin,'cf-access-jwt-assertion':token(),'sec-fetch-site':'same-origin'}});
  await assert.rejects(authorize({method:'GET',headers:{'cf-access-jwt-assertion':token(),'sec-fetch-site':'cross-site'}}), {code:'cross_site_rejected'});
});
const productionEnv = { CONTROL_RUNTIME_MODE:'production', CONTROL_PUBLIC_ORIGIN:settings.publicOrigin, CONTROL_ACCESS_ISSUER:issuer, CONTROL_ACCESS_AUDIENCE:access.audience, CONTROL_ACCESS_ALLOWED_EMAILS:claims.email, CONTROL_AZURE_CLIENT_ID:'11111111-1111-1111-1111-111111111111' };
test('production is explicit and all boundary settings are mandatory', () => {
  assert.equal(productionBoundary({}).production, false);
  assert.throws(() => productionBoundary({NODE_ENV:'production'}));
  assert.throws(() => loopbackHost('0.0.0.0','CONTROL_API_HOST'));
  assert.equal(productionBoundary(productionEnv).production, true);
  for (const key of Object.keys(productionEnv).filter(key => key !== 'CONTROL_RUNTIME_MODE')) {
    assert.throws(() => productionBoundary({...productionEnv,[key]:''}), undefined, key);
  }
  for (const invalid of ['*','*@example.test']) assert.throws(() => productionBoundary({...productionEnv,CONTROL_ACCESS_ALLOWED_EMAILS:invalid}));
});
test('credential selection has no production CLI or ambient credential fallback', () => {
  class Cli { constructor() { this.type='cli'; } }
  class Managed { constructor(options) { this.options=options; this.type='managed'; } }
  const implementations = {AzureCliCredential:Cli,ManagedIdentityCredential:Managed};
  assert.equal(createAzureCredential({production:false},implementations).type,'cli');
  const result = createAzureCredential(productionBoundary(productionEnv),implementations);
  assert.equal(result.type,'managed'); assert.equal(result.options.clientId,productionEnv.CONTROL_AZURE_CLIENT_ID);
  assert.throws(() => createAzureCredential({production:true},implementations));
});
