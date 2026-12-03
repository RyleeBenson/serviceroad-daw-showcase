import test from 'node:test';
import assert from 'node:assert/strict';
import { probeCases, matchesLogin, verifyObservation, check, ROOT, ISSUER } from './check_access.mjs';
const env = { PAGES_ROOT_ACCESS_AUDIENCE: 'a'.repeat(64), PAGES_PREVIEW_ACCESS_AUDIENCE: 'b'.repeat(64) };
const selection = { run_id: 7, branch: 'pr-2' };
const cases = () => probeCases(selection, env);
const login = probe => {
  const requested = new URL(probe.url);
  return `https://${ISSUER}/cdn-cgi/access/login/${requested.hostname}?${new URLSearchParams({ kid: probe.audience, redirect_url: requested.pathname + requested.search })}`;
};
const observation = probe => ({ firstStatus: 302, firstLocation: login(probe), finalStatus: 200, finalURL: login(probe), heading: probe.heading, headingVisible: true });

test('root, preview alias and wildcard sample each test root, control and static paths', () => {
  const probes = cases(); assert.equal(probes.length, 9);
  assert.equal(probes.filter(p => new URL(p.url).hostname === ROOT).length, 3);
  for (const probe of probes) verifyObservation(probe, observation(probe));
});
test('returned deployment hashes extend the postdeployment gate', () => {
  const probes = probeCases(selection, env, 'Done https://abc123.serviceroad-daw.pages.dev\n');
  assert.equal(probes.length, 12);
  assert.throws(() => probeCases(selection, env, 'No returned URL'));
});
test('missing audiences and unsafe branch/run identity fail closed', () => {
  for (const bad of [{}, { ...env, PAGES_ROOT_ACCESS_AUDIENCE: '' }]) assert.throws(() => probeCases(selection, bad));
  for (const bad of [{ ...selection, run_id: -1 }, { ...selection, branch: '../evil' }]) assert.throws(() => probeCases(bad, env));
});
test('exact issuer, host, audience and original path are required on both redirects', () => {
  const probe = cases().find(p => p.url === `https://${ROOT}/control/healthz`);
  const good = login(probe);
  for (const wrong of [good.replace(ISSUER, 'other.cloudflareaccess.com'), good.replace(`/${ROOT}?`, '/other.pages.dev?'),
    good.replace('kid=' + probe.audience, 'kid=' + 'c'.repeat(64)), good.replace('redirect_url=%2Fcontrol%2Fhealthz', 'redirect_url=%2F'),
    good.replace('https:', 'http:'), good + '&kid=' + probe.audience, good + '&redirect_url=%2F']) {
    assert.equal(matchesLogin(wrong, probe.url, probe.audience), false);
    for (const key of ['firstLocation', 'finalURL']) assert.throws(() => verifyObservation(probe, { ...observation(probe), [key]: wrong }));
  }
});
test('403/1010, asset200, invisible/wrong heading and failed login never pass', () => {
  const probe = cases()[0];
  for (const change of [{ firstStatus: 403 }, { firstStatus: 200 }, { finalStatus: 403 }, { heading: 'error code: 1010' }, { headingVisible: false }]) {
    assert.throws(() => verifyObservation(probe, { ...observation(probe), ...change }));
  }
});
test('browser launch is refused if deployment or repository credentials are present', async () => {
  for (const key of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN']) {
    await assert.rejects(check(selection, { ...env, [key]: 'synthetic-test-value' }), /credential-free/);
  }
});
