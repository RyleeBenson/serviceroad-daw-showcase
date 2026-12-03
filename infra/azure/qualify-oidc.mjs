/** Owner-dispatched, no-Azure claims observation. Tokens remain only in memory. */
import { createPublicKey, verify } from 'node:crypto';
import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const ISSUER = 'https://token.actions.githubusercontent.com';
const AUDIENCE = 'api://AzureADTokenExchange';
const REPO = 'SelfMadeSE/ServiceRoadDAW';
const OWNER_ID = '273175456';
const ENVIRONMENT = 'cpu-production';
const WORKFLOW = REPO + '/.github/workflows/deploy-azure.yml@refs/heads/main';
function requireCondition(value) { if (!value) throw new Error('OIDC qualification rejected'); }
function boundedString(value, max = 2048) {
  requireCondition(typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value));
  return value;
}
export function verifySelectedClaims(token, jwks, env, now = Math.floor(Date.now() / 1000)) {
  requireCondition(typeof token === 'string' && token.length <= 65536);
  const parts = token.split('.');
  requireCondition(parts.length === 3 && parts.every(p => /^[A-Za-z0-9_-]+$/.test(p)));
  const header = JSON.parse(Buffer.from(parts[0], 'base64url'));
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url'));
  requireCondition(header.alg === 'RS256' && typeof header.kid === 'string');
  const keys = jwks.keys.filter(k => k.kid === header.kid && k.kty === 'RSA' && (!k.alg || k.alg === 'RS256') && (!k.use || k.use === 'sig'));
  requireCondition(keys.length === 1);
  const key = createPublicKey({key: keys[0], format: 'jwk'});
  requireCondition(verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), key, Buffer.from(parts[2], 'base64url')));
  requireCondition(claims.iss === ISSUER && claims.aud === AUDIENCE);
  requireCondition(Number.isInteger(claims.exp) && claims.exp > now && Number.isInteger(claims.nbf) && claims.nbf <= now + 30 && Number.isInteger(claims.iat) && claims.iat <= now + 30 && claims.iat >= now - 600);
  const expected = {repository: REPO, repository_id: env.GITHUB_REPOSITORY_ID, repository_owner: 'SelfMadeSE', repository_owner_id: OWNER_ID,
    actor: 'SelfMadeSE', actor_id: OWNER_ID, ref: 'refs/heads/main', ref_type: 'branch', event_name: 'workflow_dispatch', environment: ENVIRONMENT,
    workflow_ref: WORKFLOW, workflow_sha: env.GITHUB_SHA, sha: env.GITHUB_SHA, run_id: env.GITHUB_RUN_ID, run_attempt: env.GITHUB_RUN_ATTEMPT,
    runner_environment: 'github-hosted', repository_visibility: 'private'};
  requireCondition(/^[0-9]+$/.test(env.GITHUB_REPOSITORY_ID || '') && /^[0-9a-f]{40}$/.test(env.GITHUB_SHA || ''));
  for (const [name, value] of Object.entries(expected)) requireCondition(Boolean(value) && claims[name] === value);
  requireCondition(env.DEPLOY_MODE === 'qualify-oidc' && env.GITHUB_ACTOR === 'SelfMadeSE' && env.GITHUB_ACTOR_ID === OWNER_ID && env.GITHUB_TRIGGERING_ACTOR === 'SelfMadeSE');
  // No raw token, signature, jti, request bearer, or arbitrary custom claims leave memory.
  const selected = Object.fromEntries(['iss','aud','sub',...Object.keys(expected)].map(name => [name, boundedString(claims[name])]));
  return {schemaVersion:1, signatureVerified:true, observedAt:new Date(now * 1000).toISOString(), selectedClaims:selected,
    trustConfigured:false, note:'Observed signed claims only. Review the exact subject and repository customization before any federation approval; no Azure token exchange or access grant occurred.'};
}
async function getJson(url, headers = {}) {
  const response = await fetch(url, {headers, redirect:'error', signal:AbortSignal.timeout(30000)});
  requireCondition(response.status === 200);
  const body = await response.text();
  requireCondition(body.length <= 131072);
  return JSON.parse(body);
}
export async function observe(env = process.env) {
  requireCondition(env.DEPLOY_MODE === 'qualify-oidc');
  const request = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  requireCondition(request.protocol === 'https:' && request.hostname.endsWith('.actions.githubusercontent.com') && !request.username && !request.password && (!request.port || request.port === '443'));
  request.searchParams.set('audience', AUDIENCE);
  const customization = await getJson('https://api.github.com/repos/' + REPO + '/actions/oidc/customization/sub', {
    authorization:'Bearer ' + env.GH_TOKEN, accept:'application/vnd.github+json', 'X-GitHub-Api-Version':'2022-11-28'});
  requireCondition(typeof customization.use_default === 'boolean');
  requireCondition(customization.include_claim_keys === undefined || (Array.isArray(customization.include_claim_keys) && customization.include_claim_keys.every(k => typeof k === 'string' && /^[a-z_]+$/.test(k))));
  const metadata = await getJson(ISSUER + '/.well-known/openid-configuration');
  requireCondition(metadata.issuer === ISSUER && metadata.jwks_uri === ISSUER + '/.well-known/jwks');
  const jwks = await getJson(metadata.jwks_uri);
  const response = await getJson(request, {authorization:'Bearer ' + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN});
  const result = verifySelectedClaims(response.value, jwks, env);
  result.subjectCustomization = {use_default:customization.use_default, include_claim_keys:customization.include_claim_keys || []};
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await observe();
    await appendFile(process.env.GITHUB_STEP_SUMMARY, 'Verified OIDC subject observation (no Azure login or grants)\n\n```json\n' + JSON.stringify(result, null, 2) + '\n```\n');
    process.stdout.write('OIDC signature and selected owner/current-main/environment claims verified; noncredential claim receipt is in the job summary. No token was logged or saved.\n');
  } catch {
    process.stderr.write('OIDC claims qualification failed; no Azure login or trust configuration was attempted. Check approved environment, exact owner/current-main dispatch and metadata access.\n');
    process.exitCode = 1;
  }
}
