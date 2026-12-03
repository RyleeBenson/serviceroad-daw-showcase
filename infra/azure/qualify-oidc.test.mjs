import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { verifySelectedClaims } from './qualify-oidc.mjs';
const {privateKey, publicKey} = generateKeyPairSync('rsa',{modulusLength:2048});
const jwk = {...publicKey.export({format:'jwk'}),kid:'unit',alg:'RS256',use:'sig'};
const env = {GITHUB_REPOSITORY_ID:'987654321',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',GITHUB_RUN_ATTEMPT:'1',DEPLOY_MODE:'qualify-oidc',GITHUB_ACTOR:'SelfMadeSE',GITHUB_ACTOR_ID:'273175456',GITHUB_TRIGGERING_ACTOR:'SelfMadeSE'};
const claims = {iss:'https://token.actions.githubusercontent.com',aud:'api://AzureADTokenExchange',sub:'unit-observed-subject-do-not-use-for-trust',exp:1100,iat:1000,nbf:1000,
 repository:'SelfMadeSE/ServiceRoadDAW',repository_id:env.GITHUB_REPOSITORY_ID,repository_owner:'SelfMadeSE',repository_owner_id:'273175456',actor:'SelfMadeSE',actor_id:'273175456',ref:'refs/heads/main',ref_type:'branch',event_name:'workflow_dispatch',environment:'cpu-production',workflow_ref:'SelfMadeSE/ServiceRoadDAW/.github/workflows/deploy-azure.yml@refs/heads/main',workflow_sha:env.GITHUB_SHA,sha:env.GITHUB_SHA,run_id:'123',run_attempt:'1',runner_environment:'github-hosted',repository_visibility:'private',jti:'never-output-this-token-identifier',custom_secret:'never-output-this-value'};
function token(payload=claims,header={alg:'RS256',kid:'unit'}) {
 const input=[header,payload].map(v=>Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');
 return input+'.'+sign('RSA-SHA256',Buffer.from(input),privateKey).toString('base64url');
}
test('OIDC verifies signature and exact deploy context, returning only noncredential claims',()=>{
 const raw=token();const result=verifySelectedClaims(raw,{keys:[jwk]},env,1000);
 assert.equal(result.signatureVerified,true);assert.equal(result.trustConfigured,false);
 assert.equal(result.selectedClaims.sub,claims.sub);
 assert.doesNotMatch(JSON.stringify(result),/never-output|custom_secret|jti/);
 assert.ok(!JSON.stringify(result).includes(raw));
});
test('OIDC rejects signature, key, expiry, owner, main, environment and workflow drift',()=>{
 for(const patch of [{aud:'other'},{iss:'https://other.invalid'},{environment:'different'},{repository:'SelfMadeSE/service-road'},{repository_id:'1'},{actor:'other'},{actor_id:'1'},{repository_owner_id:'1'},{event_name:'push'},{ref:'refs/heads/test'},{workflow_ref:'different'},{workflow_sha:'b'.repeat(40)},{sha:'b'.repeat(40)},{exp:999},{iat:1031},{nbf:1031},{sub:'injected\ntext'}]) assert.throws(()=>verifySelectedClaims(token({...claims,...patch}),{keys:[jwk]},env,1000));
 assert.throws(()=>verifySelectedClaims(token(claims,{alg:'none',kid:'unit'}),{keys:[jwk]},env,1000));
 assert.throws(()=>verifySelectedClaims(token(),{keys:[jwk,jwk]},env,1000));
 assert.throws(()=>verifySelectedClaims(token(),{keys:[{...jwk,kid:'wrong'}]},env,1000));
 const raw=token();assert.throws(()=>verifySelectedClaims(raw.slice(0,-8)+'aaaaaaaa',{keys:[jwk]},env,1000));
 assert.throws(()=>verifySelectedClaims(token(),{keys:[jwk]},{...env,DEPLOY_MODE:'bootstrap'},1000));
});
test('claims probe has no Azure exchange, token persistence or full claim dump',()=>{
 const source=readFileSync(new URL('./qualify-oidc.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(source,/login\.microsoftonline\.com|management\.azure\.com|writeFile|console\.log|JSON\.stringify\((claims|response|token)/);
 assert.match(source,/redirect:'error'/);
 assert.match(source,/signatureVerified:true/);
});
