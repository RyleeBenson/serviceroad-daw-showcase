import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createAccessVerifier,createRequestAuthorizer} from '../src/access-auth.mjs';
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const issuer='https://offline.cloudflareaccess.com',epoch=1770000000000;
const key={...publicKey.export({format:'jwk'}),kid:'known',alg:'RS256',use:'sig'};
const access={issuer,audience:'owner-app',allowedEmails:new Set(['owner@example.test'])};
function token(claims={},header={}){const parts=[{alg:'RS256',kid:'known',...header},{iss:issuer,aud:['owner-app'],sub:'owner',email:'OWNER@example.test',iat:epoch/1000-5,exp:epoch/1000+3600,...claims}].map(x=>Buffer.from(JSON.stringify(x)).toString('base64url'));return `${parts.join('.')}.${sign('RSA-SHA256',Buffer.from(parts.join('.')),privateKey).toString('base64url')}`;}
function fixture(){let clock=epoch,calls=0;const verify=createAccessVerifier(access,{now:()=>clock,fetchImpl:async(url,options)=>{calls++;assert.equal(url,issuer+'/cdn-cgi/access/certs');assert.equal(options.redirect,'error');return Response.json({keys:[key]});}});return {verify,get calls(){return calls;},advance(ms){clock+=ms;}};}
test('real RSA verifier normalizes owner email and rejects signature, issuer, audience, time and owner drift',async()=>{
 const f=fixture();assert.deepEqual(await f.verify(token()),{subject:'owner',email:'owner@example.test'});
 for(const claims of [{iss:'https://evil.test'},{aud:['other']},{email:'other@example.test'},{exp:epoch/1000},{iat:epoch/1000+1},{nbf:epoch/1000+1},{sub:''},{exp:'9999999999'}])await assert.rejects(f.verify(token(claims)),{code:'authentication_required'});
 for(const header of [{alg:'none'},{alg:'HS256'},{crit:['unexpected']},{kid:'missing'}])await assert.rejects(f.verify(token({},header)),{code:'authentication_required'});
 const forged=token().split('.');forged[2]=(forged[2][0]==='A'?'B':'A')+forged[2].slice(1);await assert.rejects(f.verify(forged.join('.')),{code:'authentication_required'});
});
test('parallel verification shares refresh and unknown key attempts are throttled',async()=>{
 const f=fixture();await Promise.all(Array.from({length:12},()=>f.verify(token())));assert.equal(f.calls,1);
 for(let i=0;i<4;i++)await assert.rejects(f.verify(token({},{kid:'missing-'+i})),{code:'authentication_required'});assert.equal(f.calls,1);
 f.advance(30000);await assert.rejects(f.verify(token({},{kid:'new-key'})),{code:'authentication_required'});assert.equal(f.calls,2);
 f.advance(300000);await f.verify(token());assert.equal(f.calls,3);
});
test('invalid or oversized JWKS fails closed without ambient network fallback',async()=>{
 for(const payload of [{keys:Array(33).fill(key)},{keys:[{...key,kty:'EC'}]},{keys:'wrong'},null]){
  const verify=createAccessVerifier(access,{now:()=>epoch,fetchImpl:async()=>Response.json(payload)});await assert.rejects(verify(token()),{code:'authentication_required'});
 }
 for(const fetchImpl of [async()=>new Response('x'.repeat(128*1024+1)),async()=>new Response('no',{status:403}),async()=>{throw Error('offline');}])await assert.rejects(createAccessVerifier(access,{now:()=>epoch,fetchImpl})(token()),{code:'authentication_required'});
});
test('same-origin signed mutations succeed; spoofed identity and cross-site reads cannot bypass JWT authorization',async()=>{
 const config={production:true,access,publicOrigin:'https://app.example.test',allowedOrigins:new Set(['https://app.example.test'])};
 const authorize=createRequestAuthorizer(config,{now:()=>epoch,fetchImpl:async()=>Response.json({keys:[key]})});
 const headers={origin:config.publicOrigin,'cf-access-jwt-assertion':token()};const request={method:'POST',headers};await authorize(request);assert.equal(request.identity.email,'owner@example.test');
 for(const bad of [{method:'GET',headers:{'cf-access-authenticated-user-email':'owner@example.test'}},{method:'POST',headers:{'cf-access-jwt-assertion':token()}},{method:'POST',headers:{...headers,origin:'https://evil.test'}},{method:'GET',headers:{...headers,'sec-fetch-site':'cross-site'}}])await assert.rejects(authorize(bad),e=>e.status===401||e.status===403);
});
