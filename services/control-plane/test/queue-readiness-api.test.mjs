import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const issuer = 'https://queue-unit-test.cloudflareaccess.com';
const origin = 'https://workstation.example.test';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function token(overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const parts = [{ alg: 'RS256', kid: 'test-key' }, { iss: issuer, aud: ['test-audience'], sub: 'owner-subject',
    email: 'owner@example.test', iat: now - 30, exp: now + 300, ...overrides }].map(value => Buffer.from(JSON.stringify(value)).toString('base64url'));
  return `${parts.join('.')}.${sign('RSA-SHA256', Buffer.from(parts.join('.')), privateKey).toString('base64url')}`;
}
const emptyRow = () => ({ ObservedAt: new Date().toISOString(), RelevantJobCount: 0, ActiveJobCount: 0,
  QueuedJobCount: 0, StartingJobCount: 0, RunningJobCount: 0, UnknownJobCount: 0,
  WorkerLeasePresent: 0, WorkerLeaseActive: 0, WorkerLeaseTokenPresent: 0, JobsJson: '[]' });

async function start(t, enabled) {
  const directory = await mkdtemp(join(tmpdir(), 'service-road-queue-readiness-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sqlAudit = join(directory, 'sql.jsonl'), networkAudit = join(directory, 'network.jsonl'), fixture = join(directory, 'fixture.json');
  await writeFile(fixture, JSON.stringify({ recordset: [emptyRow()] }));
  const sqlSource = `
    import {appendFileSync,readFileSync} from 'node:fs';
    export const sql={NVarChar:()=>1,Int:1};
    export const timedQuery=()=>{throw Error('Unexpected timed query');};
    export const withDb=fn=>fn({request(){const inputs={};return{input(name,type,value){inputs[name]=value;return this;},async query(statement){
      if(/\\b(?:INSERT|UPDATE|DELETE|MERGE|EXEC|CREATE|ALTER|DROP)\\b/i.test(statement))throw Error('SQL write attempted');
      appendFileSync(${JSON.stringify(sqlAudit)},JSON.stringify({statement,inputs})+'\\n');
      const fixture=JSON.parse(readFileSync(${JSON.stringify(fixture)},'utf8'));
      if(fixture.error)throw Error(fixture.error);
      return fixture;
    }}}});`;
  const loader = join(directory, 'loader.mjs');
  await writeFile(loader, `const source=${JSON.stringify(sqlSource)};export async function resolve(s,c,n){if(s.endsWith('/sql.mjs'))return{url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true};return n(s,c);}`);
  const preload = join(directory, 'preload.mjs');
  await writeFile(preload, `import{register}from'node:module';import{appendFileSync}from'node:fs';register(${JSON.stringify(pathToFileURL(loader).href)});
    globalThis.fetch=async function(url,options){appendFileSync(${JSON.stringify(networkAudit)},JSON.stringify({url:String(url),method:options?.method||'GET'})+'\\n');
      if(url===${JSON.stringify(`${issuer}/cdn-cgi/access/certs`)})return Response.json({keys:[${JSON.stringify(jwk)}]});
      if(url==='http://127.0.0.1:8788/notify')return Response.json({accepted:true},{status:202});
      throw Error('Unexpected external request');};`);
  const reserve = createServer(); await new Promise(resolve => reserve.listen(0, '127.0.0.1', resolve));
  const port = reserve.address().port; await new Promise(resolve => reserve.close(resolve));
  const child = spawn(process.execPath, ['--import', preload, fileURLToPath(new URL('../src/api.mjs', import.meta.url))], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', CONTROL_RUNTIME_MODE: 'production',
      CONTROL_PROVIDER_DISPATCH_ENABLED: String(enabled), CONTROL_API_PORT: String(port), CONTROL_WORKER_PORT: '8788',
      CONTROL_PUBLIC_ORIGIN: origin, CONTROL_ACCESS_ISSUER: issuer, CONTROL_ACCESS_AUDIENCE: 'test-audience',
      CONTROL_ACCESS_ALLOWED_EMAILS: 'owner@example.test', CONTROL_AZURE_CLIENT_ID: '11111111-1111-1111-1111-111111111111' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = ''; child.stdout.on('data', value => output += value); child.stderr.on('data', value => output += value);
  const exit = new Promise(resolve => child.once('exit', resolve));
  t.after(async () => { child.kill('SIGTERM'); await exit; });
  const until = Date.now() + 5000;
  while (!output.includes('control_api_listening=') && Date.now() < until) await sleep(10);
  assert.match(output, /control_api_listening=/, output);
  const lines = async path => (await readFile(path, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; })).split('\n').filter(Boolean).map(JSON.parse);
  return {
    request: (headers = {}, suffix = '', method = 'GET') => fetch(`http://127.0.0.1:${port}/v1/operations/queue-readiness${suffix}`, { headers, method }),
    sql: () => lines(sqlAudit), network: () => lines(networkAudit),
    setFixture: value => writeFile(fixture, JSON.stringify(value)), output: () => output
  };
}

test('production owner-only queue observation works with providers off; denied requests never reach SQL', { timeout: 10000 }, async t => {
  const api = await start(t, false);
  for (const headers of [ {}, { 'cf-access-authenticated-user-email': 'owner@example.test' },
    { 'cf-access-jwt-assertion': 'forged' }, { 'cf-access-jwt-assertion': token({ email: 'not-owner@example.test' }) },
    { 'cf-access-jwt-assertion': token({ aud: ['wrong-audience'] }) }, { 'cf-access-jwt-assertion': token({ exp: 0 }) }
  ]) {
    const response = await api.request(headers); assert.equal(response.status, 401);
    assert.equal((await response.json()).error.code, 'authentication_required');
  }
  assert.deepEqual(await api.sql(), []);
  const headers = { 'cf-access-jwt-assertion': token() };
  const response = await api.request(headers); assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = await response.json(); assert.equal(result.controlApiProviderDispatchEnabled, false);
  assert.equal(result.inventory.complete, true); assert.equal(result.readiness.status, 'clear');
  assert.equal((await api.sql()).length, 1);
  assert.ok((await api.network()).every(item => item.url === `${issuer}/cdn-cgi/access/certs`));
  for (const suffix of ['?limit=1', '?offset=100', '?cursor=anything', '?status=queued']) {
    assert.equal((await api.request(headers, suffix)).status, 400);
  }
  assert.equal((await api.request({ ...headers, 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await api.request({ ...headers, origin }, '', 'POST')).status, 404);
  assert.equal((await api.sql()).length, 1);
  await api.setFixture({ recordset: [emptyRow(), emptyRow()] });
  const incomplete = await api.request(headers); assert.equal(incomplete.status, 503);
  assert.equal((await incomplete.json()).error.code, 'queue_readiness_unavailable');
  await api.setFixture({ error: 'secret SQL failure/prompt/token' });
  const failure = await api.request(headers); assert.equal(failure.status, 500);
  assert.ok(!(await failure.text()).includes('secret'));
  assert.ok(!api.output().includes('secret'));
});

test('enabled observation does not add a worker wake or provider request beyond existing startup kick', { timeout: 10000 }, async t => {
  const api = await start(t, true);
  const deadline = Date.now() + 1000;
  while (!(await api.network()).some(item => item.url.endsWith('/notify')) && Date.now() < deadline) await sleep(10);
  assert.equal((await api.network()).filter(item => item.url.endsWith('/notify')).length, 1);
  const headers = { 'cf-access-jwt-assertion': token() };
  for (let n = 0; n < 3; n++) {
    const response = await api.request(headers); assert.equal(response.status, 200);
    assert.equal((await response.json()).readiness.status, 'blocked');
  }
  await sleep(50);
  assert.equal((await api.sql()).length, 3);
  const network = await api.network(); assert.equal(network.filter(item => item.url.endsWith('/notify')).length, 1);
  assert.ok(network.every(item => item.url.endsWith('/notify') || item.url === `${issuer}/cdn-cgi/access/certs`));
});
