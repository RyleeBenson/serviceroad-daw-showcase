import {parse} from 'svelte/compiler';
import test from 'node:test';
import assert from 'node:assert/strict';
import { getWaveformCapabilities, listWaveformJobs, getWaveformJob, startWaveformJob, cancelWaveformJob } from '../src/lib/waveform-api.ts';
import { waveformInputError, reconstructionEnabled, selectionMatches, readPendingWaveform, terminalWaveform, waveformAssetUrl, waveformFilename, rejectedBeforeAdmission, withWaveformAdmissionLock, waveformCatalogSource } from '../src/lib/workspace/waveform-state.ts';
const sha = 'aa061cae25572dfbfcd9a6a67bd25f03d1bd584daf88e9bb14b21a845968fc9a';
const source = { role: 'source', asset: { id: 'source-1', sha256: sha }, decodeSampleRateHz: 48000, sampleCount: 1474496 };
const region = { startSample: 0, endSample: 1474496, sampleRateHz: 48000 };
const caps = { engine: 'yue2-waveform-v1', enabled: true, maxSourceSeconds: 60, modes: { reconstruction: { supported: true }, style_variation: { supported: false }, continuation: { supported: false } } };
const input = { sourceAssetId: source.asset.id, sourceSha256: sha, sourceRegion: region, mode: 'reconstruction', style: 'Owner supplied sound description', lyrics: '[instrumental]', seed: 831006, narSteps: 32 };
const job = { id: 'job-1', songId: 'song', idempotencyKey: 'stable key', source: { assetId: source.asset.id, sha256: sha, region }, status: 'completed' };
async function withFetch(fn, run) { const old = globalThis.fetch; globalThis.fetch = fn; try { await run(); } finally { globalThis.fetch = old; } }
test('client pins exact original waveform, half-open sample range and stable request identity without notation', async () => {
  const calls=[];
  await withFetch(async (url, init) => { calls.push({url,init}); return Response.json({job}); }, async () => { await startWaveformJob('song /1',input,'stable key'); });
  assert.equal(calls.length,1); assert.equal(calls[0].url,'/control/v1/songs/song%20%2F1/waveform-jobs');
  assert.equal(calls[0].init.headers['Idempotency-Key'],'stable key'); assert.deepEqual(JSON.parse(calls[0].init.body),input);
  assert.ok(!/abc|transcri|synth|humanReview/i.test(calls[0].init.body));
});
test('capability, collection, recovery key and job reads never submit inference', async () => {
  const calls=[];
  await withFetch(async (url, init) => {calls.push({url,init});return Response.json({jobs:[]});},async()=>{await getWaveformCapabilities();await listWaveformJobs('song /1','key +/');await getWaveformJob('song /1','job /1');});
  assert.equal(calls[0].url,'/control/v1/waveform-capabilities'); assert.match(calls[1].url,/idempotencyKey=key%20%2B%2F$/);assert.match(calls[2].url,/job%20%2F1$/); assert.ok(calls.every(c=>!c.init.method&&!c.init.body));
});
for (const scenario of ['transport','unreadable','rejection']) test(`uncertain or rejected ${scenario} start makes no automatic retry or fallback`,async()=>{
  let count=0;
  await withFetch(async()=>{count++;if(scenario==='transport')throw new Error('network');if(scenario==='unreadable')return new Response('<html>sign in</html>');return Response.json({error:{code:'unsupported_mode',message:'Reconstruction unavailable'}},{status:503});},async()=>{await assert.rejects(startWaveformJob('song',input,'key'));});assert.equal(count,1);
});
test('cancel is explicit and preserves saved Song/job identity',async()=>{await withFetch(async(url,init)=>{assert.equal(url,'/control/v1/songs/song%2F1/waveform-jobs/job%2F1/cancel');assert.equal(init.method,'POST');return Response.json({job});},()=>cancelWaveformJob('song/1','job/1'));});
test('only explicit engine capability enables reconstruction',()=>{
  assert.equal(reconstructionEnabled(caps),true);
  for(const c of [null,{...caps,enabled:false},{...caps,engine:'abc-yue2'},{...caps,modes:{}},{...caps,modes:{reconstruction:{supported:false}}}])assert.ok(!reconstructionEnabled(c));
});
test('accepted Full original selection is exact and wrong last-half range cannot match',()=>{
  assert.equal(waveformInputError(source,region,caps),'');assert.equal(selectionMatches(job,'song',source,region),true);
  for(const mismatch of [{...region,startSample:1474496,endSample:2227152},{...region,endSample:752640},{...region,sampleRateHz:24000}])assert.equal(selectionMatches(job,'song',source,mismatch),false);
  assert.equal(selectionMatches(job,'another-song',source,region),false);assert.equal(selectionMatches(job,'song',{...source,asset:{...source.asset,sha256:'b'.repeat(64)}},region),false);
});
for(const [label,bad] of Object.entries({negative:{...region,startSample:-1},fraction:{...region,endSample:2.5},pastEnd:{...region,endSample:1474497},zero:{...region,endSample:0},subsecond:{...region,endSample:47999},rate:{...region,sampleRateHz:24000},nonfinite:{...region,endSample:Infinity}}))test(`invalid ${label} selection blocks dispatch`,()=>assert.notEqual(waveformInputError(source,bad,caps),''));
test('engine duration limit and missing source hash fail closed',()=>{assert.match(waveformInputError(source,region,{...caps,maxSourceSeconds:30}),/at most 30/);assert.match(waveformInputError(source,region,{...caps,maxSourceSeconds:NaN}),/valid source duration/);assert.match(waveformInputError({...source,asset:{...source.asset,sha256:''}},region,caps),/SHA/);});
test('pending request roundtrips exact frozen selection/settings; corrupt recovery cannot silently dispatch',()=>{const p={key:'stable',songId:'song',input};assert.deepEqual(readPendingWaveform(JSON.stringify(p),'song'),p);assert.equal(readPendingWaveform(null,'song'),null);assert.throws(()=>readPendingWaveform('{bad','song'));assert.throws(()=>readPendingWaveform(JSON.stringify(p),'other'));});
test('recovery_required remains unresolved',()=>{assert.equal(terminalWaveform({...job,status:'recovery_required'}),false);assert.equal(terminalWaveform({...job,status:'running'}),false);for(const status of ['completed','failed','cancelled'])assert.equal(terminalWaveform({...job,status}),true);});
test('output routes are exact same-origin asset URLs, never a substituted source or remote download',()=>{assert.equal(waveformAssetUrl('/v1/assets/result/content','result'),'/control/v1/assets/result/content');assert.equal(waveformAssetUrl('/control/v1/assets/result/content','result'),'/control/v1/assets/result/content');for(const url of ['https://example.com/result.wav','/v1/assets/source/content','//example.com/result','/v1/assets/result/content?x=1'])assert.throws(()=>waveformAssetUrl(url,'result'));});
test('download name retains selected original, range and source hash',()=>assert.equal(waveformFilename('G06-Switchyard-Signal-Full-original.wav',region,sha),'G06-Switchyard-Signal-Full-original-0-1474496-reconstruction-aa061cae2557.wav'));

test('named registered estimated stems can reconstruct, while unnamed aliases and transformed audio stay blocked',()=>{
  assert.equal(waveformInputError({...source,role:'estimated_stem',stemRole:'other'},region,caps),'');
  assert.match(waveformInputError({...source,role:'estimated_stem'},region,caps),/named registered stem category/);
  assert.match(waveformInputError({...source,role:'flip_candidate'},region,caps),/not transformed audio/);
});
test('same-byte role aliases cannot attach another stem category result',()=>{
 const stem={...source,role:'estimated_stem',stemRole:'bass'};
 const result={...job,source:{...job.source,sourceRole:'estimated_stem',sourceStemRole:'bass'}};
 assert.equal(selectionMatches(result,'song',stem,region),true);
 assert.equal(selectionMatches(result,'song',{...stem,stemRole:'other'},region),false);
 assert.equal(selectionMatches(result,'song',source,region),false);
});
test('only explicit pre-admission rejection codes can release a reconciled pending request',()=>{for(const code of ['body_too_large','invalid_waveform_request','waveform_source_changed','waveform_range_changed','waveform_source_too_large'])assert.equal(rejectedBeforeAdmission(code),true);for(const code of ['idempotency_conflict','waveform_store_busy','waveform_unavailable',undefined])assert.equal(rejectedBeforeAdmission(code),false);});

test('a verified download cannot complete after the selected source changes',async()=>{
  const {downloadVerifiedWav}=await import('../src/lib/workspace/verified-audio-download.js');
  const {webcrypto,createHash}=await import('node:crypto');const bytes=new TextEncoder().encode('offline WAV fixture bytes');
  await downloadVerifiedWav({id:'output',sha256:createHash('sha256').update(bytes).digest('hex'),byteCount:bytes.length,contentType:'audio/wav',contentUrl:'/control/v1/assets/output/content'},'source-reconstruction.wav',{
    fetcher:async()=>new Response(bytes,{headers:{'content-type':'audio/wav'}}),cryptoApi:webcrypto,isCurrent:()=>false,
    urlApi:{createObjectURL:()=>assert.fail('stale selection must not create download'),revokeObjectURL:()=>{}},
    documentApi:{createElement:()=>assert.fail('stale selection must not create link'),body:{appendChild:()=>assert.fail('stale selection must not download')}}
  });
});


test('API requests carry a bounded abort signal and never turn timeout into a second submission',async()=>{
  let count=0;await withFetch(async(url,init)=>{count++;assert.ok(init.signal instanceof AbortSignal);throw new DOMException('Timeout','TimeoutError');},async()=>{await assert.rejects(startWaveformJob('song',input,'key'),/Check saved reconstructions/);});assert.equal(count,1);
});
test('cross-tab admission is serialized under the canonical Song lock',async()=>{
  const locksSeen=[];let tail=Promise.resolve();const locks={request:(name,options,action)=>{locksSeen.push({name,options});const next=tail.then(action);tail=next.catch(()=>{});return next;}};
  let pending=null,posted=0;
  const admission=()=>withWaveformAdmissionLock('AB765142-41F6-42B6-8276-A2608F63011F',async()=>{if(pending)return;await new Promise(r=>setTimeout(r,5));pending='stable';posted++;},locks);
  await Promise.all([admission(),admission()]);assert.equal(posted,1);assert.ok(locksSeen.every(l=>l.name.endsWith('ab765142-41f6-42b6-8276-a2608f63011f')&&l.options.mode==='exclusive'));
});
test('missing cross-tab coordination fails closed before dispatch',async()=>{await assert.rejects(withWaveformAdmissionLock('song',async()=>assert.fail('must not dispatch'),{}),/no request was submitted/);});


test('human Song surface and legacy workbench both refresh the same Song recordings on completion',async()=>{
  const {readFile}=await import('node:fs/promises');
  const human=await readFile(new URL('../src/lib/workspace/HumanSongSurface.svelte',import.meta.url),'utf8');
  const workspace=await readFile(new URL('../src/lib/workspace/SongWorkspace.svelte',import.meta.url),'utf8');
  const workbenches=[];const visit=node=>{if(!node||typeof node!=='object')return;if(node.type==='InlineComponent'&&node.name==='DurableAudioWorkbench')workbenches.push(node);for(const value of Object.values(node))if(Array.isArray(value))value.forEach(visit);else if(value&&typeof value==='object')visit(value);};visit(parse(human).html);
  assert.equal(workbenches.length,1);assert.ok(workbenches[0].attributes.some(a=>a.name==='onReconstructionSaved'&&a.value?.[0]?.expression?.name==='onReconstructionSaved'));
  assert.equal((workspace.match(/onReconstructionSaved=\{handleReconstructionSaved\}/g)||[]).length,2);
  assert.match(workspace,/openedSong\?\.id\.toLowerCase\(\) !== ownerSongId\.toLowerCase\(\)/);
});
test('manual saved history refresh also reloads recordings and exposes guarded read failures',async()=>{
  const {readFile}=await import('node:fs/promises');
  const human=await readFile(new URL('../src/lib/workspace/HumanSongSurface.svelte',import.meta.url),'utf8');
  const workspace=await readFile(new URL('../src/lib/workspace/SongWorkspace.svelte',import.meta.url),'utf8');
  const handler=workspace.slice(workspace.indexOf('async function reloadCoproducerHistory()'),workspace.indexOf('function startConversationalSong()'));
  assert.match(handler,/loadCoproducerHistory\(ownerSong\.id\)/);
  assert.match(handler,/refreshDurableTakes\(\)/);
  assert.match(handler,/openedSong === ownerSong/);
  assert.match(handler,/takesReadState = 'error'; takesReadError = errorText\(cause\)/);
  assert.match(human,/onclick=\{onReloadHistory\} disabled=\{historyState==='loading' \|\| takesState==='loading'\}/);
});



test('known selected-stem pre-admission rejections permit correction, never generic uncertain conflicts',()=>{
  for(const code of ['waveform_source_role_changed','waveform_source_provenance_changed','waveform_source_provenance_ambiguous','waveform_source_provenance_bound','waveform_source_evidence_too_large']) assert.equal(rejectedBeforeAdmission(code),true);
  for(const code of ['conflict','worker_unavailable','lease_lost','unknown',undefined]) assert.equal(rejectedBeforeAdmission(code),false);
});


test('catalog refresh preserves named aliases or clears selection, never silently substitutes',()=>{
  const other={...source,role:'estimated_stem',stemRole:'other'}, guitar={...other,stemRole:'guitar'};
  const key=`estimated_stem:${source.asset.id}:guitar`;
  assert.equal(waveformCatalogSource([other,guitar],source.asset.id,key),guitar);
  assert.equal(waveformCatalogSource([other,source],source.asset.id,key),null);
  assert.equal(waveformCatalogSource([other,source],'missing',''),null);
  assert.equal(waveformCatalogSource([source],source.asset.id,''),source);
  assert.equal(waveformCatalogSource([source],'',''),source);
  assert.equal(selectionMatches(job,'song',{...source,role:'estimated_stem'},region),false);
});
