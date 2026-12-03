import test from 'node:test';
import assert from 'node:assert/strict';
import { proxyControl } from '../../../apps/web/functions/control/[[path]].js';
const env={CONTROL_API_ORIGIN:'https://test-app.test-region.azurecontainerapps.io',CONTROL_PUBLIC_ORIGIN:'https://workstation.example.test'};
const headers={'cf-access-jwt-assertion':'unit-test-token'};
const request=(path='/v1/assets/id/content',options={})=>new Request(`${env.CONTROL_PUBLIC_ORIGIN}/control${path}`,{headers,...options});
test('fixed proxy strips exactly /control and preserves query, range, streaming and relative asset content',async()=>{
  const response=await proxyControl(request('/v1/assets/id/content?download=1',{headers:{...headers,range:'bytes=0-3',cookie:'private',authorization:'secret','x-forwarded-host':'evil'}}),env,async(url,init)=>{
    assert.equal(url,`${env.CONTROL_API_ORIGIN}/v1/assets/id/content?download=1`);
    assert.equal(init.headers.get('range'),'bytes=0-3'); assert.equal(init.headers.get('cookie'),null); assert.equal(init.headers.get('authorization'),null); assert.equal(init.headers.get('x-forwarded-host'),null);
    assert.equal(init.redirect,'manual');
    return new Response('data',{status:206,headers:{'content-range':'bytes 0-3/10','set-cookie':'do-not-forward','content-type':'audio/wav'}});
  });
  assert.equal(response.status,206);assert.equal(response.headers.get('content-range'),'bytes 0-3/10');assert.equal(response.headers.get('set-cookie'),null);assert.equal(await response.text(),'data');
});
test('uploads forward streaming bodies and explicit metadata without buffering',async()=>{
  const input=request('/v1/assets',{method:'POST',headers:{...headers,origin:env.CONTROL_PUBLIC_ORIGIN,'x-file-name':'source.wav','x-asset-metadata':'{}','content-type':'audio/wav'},body:'audio'});
  const body=input.body;
  const response=await proxyControl(input,env,async(url,init)=>{assert.equal(init.body,body);assert.equal(init.headers.get('x-file-name'),'source.wav');return Response.json({contentUrl:'/control/v1/assets/id/content'});});
  assert.equal((await response.json()).contentUrl,'/control/v1/assets/id/content');
});
test('rejects unconfigured proxy, missing assertion, wrong host, cross-origin and arbitrary destinations without fetching',async()=>{
  const noFetch=()=>{throw new Error('must not fetch');};
  assert.equal((await proxyControl(request(),{},noFetch)).status,503);
  assert.equal((await proxyControl(request(),{...env,CONTROL_API_ORIGIN:'http://127.0.0.1:8787'},noFetch)).status,503);
  assert.equal((await proxyControl(request('',{headers:{}}),env,noFetch)).status,404);
  assert.equal((await proxyControl(request('/v1/assets',{headers:{}}),env,noFetch)).status,401);
  assert.equal((await proxyControl(request('/v1/assets',{method:'POST',headers,body:'x'}),env,noFetch)).status,403);
  assert.equal((await proxyControl(request('/notify'),env,noFetch)).status,404);
  assert.equal((await proxyControl(new Request('https://evil.example.test/control/v1/assets',{headers}),env,noFetch)).status,403);
  assert.equal((await proxyControl(request('/v1/assets',{headers:{...headers,origin:'https://evil.example.test'}}),env,noFetch)).status,403);
});
test('upstream redirects cannot exfiltrate credentials',async()=>{
  const response=await proxyControl(request(),env,async()=>new Response(null,{status:302,headers:{location:'https://evil.example.test'}}));
  assert.equal(response.status,502);assert.equal(response.headers.get('location'),null);
});
