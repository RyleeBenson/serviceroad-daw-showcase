import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,rename,rm,stat,utimes,writeFile} from 'node:fs/promises';
import os from 'node:os';
import {watch} from 'node:fs';
import {setImmediate} from 'node:timers/promises';
import path from 'node:path';
import {claimCatalogCase,invokeDurableCatalogReview,readCatalogReviewCompletion,validateCatalogReviewResponse} from '../src/phase-a-catalog-review-store.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';

const clone=value=>structuredClone(value);
const schema={type:'object',additionalProperties:false,required:['approved'],properties:{approved:{type:'boolean'}}};
const value={approved:true};

function request(input={caseId:'style-pop-1'}){
  return{instructions:'Assess the saved plan. Return JSON only.',input,schema,stream:true};
}

function providerPayload(request,stream=request.stream){
  return{
    model:'serviceroad-coproducer-luna',
    instructions:`${request.instructions}\nReturn one JSON object only.`,
    input:[{type:'message',role:'user',content:[{type:'input_text',text:`Return JSON for this musical task.\n${stableJson(request.input)}`}]}],
    reasoning:{effort:'max'},max_output_tokens:128000,store:false,stream,
    text:{format:{type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true}}
  };
}

function evidenceFor(request,value,{responseStream=request.stream,includeResponseStream=true,status='completed',httpStatus=200,input=request.input,streamForHash=request.stream}={}){
  return{
    requestSha256:sha256Hex(stableJson(providerPayload(request,streamForHash))),requestedModel:'gpt-6-luna',deployment:'serviceroad-coproducer-luna',reasoningEffort:'max',maxOutputTokens:128000,
    model:'serviceroad-coproducer-luna',resolvedModel:'gpt-6-luna',resolvedModelVersion:'2026-09-22',deploymentVerifiedAt:'2026-09-29T00:00:00.000Z',
    httpStatus,status,...(includeResponseStream?{responseStream}:{}),input,instructions:request.instructions,
    responseFormat:{type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true},
    output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(value)}]}]
  };
}

function pathsFor(folder,request){
  const identity=sha256Hex(stableJson(request));
  const directory=path.join(folder,'.phase-a-catalog-review-store',identity);
  return{identity,directory,started:path.join(directory,'attempt-1-started.json'),failed:path.join(directory,'attempt-1-failed.json'),completed:path.join(directory,'attempt-1-completed.json')};
}

async function withTempFolder(run){
  const folder=await mkdtemp(path.join(os.tmpdir(),'phase-a-catalog-review-store-'));
  try{return await run(folder);}
  finally{await rm(folder,{recursive:true,force:true});}
}

test('completed raw review response is atomically saved and replayed without another call',async()=>withTempFolder(async folder=>{
  const req=request();let calls=0;
  const first=await invokeDurableCatalogReview({folder,request:req,invoke:async sent=>{
    calls++;
    assert.deepEqual(sent,req);
    return{value,evidence:evidenceFor(req,value)};
  }});
  assert.deepEqual(first,{value,evidence:evidenceFor(req,value)});
  const files=pathsFor(folder,req),saved=JSON.parse(await readFile(files.completed,'utf8'));
  assert.equal(saved.requestSha256,files.identity);
  assert.deepEqual(saved.request,req);
  assert.deepEqual(saved.response,{value,evidence:evidenceFor(req,value)});
  assert.equal((await stat(files.completed)).mode&0o777,0o600);
  assert.equal((await stat(files.directory)).mode&0o777,0o700);
  const replay=await invokeDurableCatalogReview({folder,request:req,invoke:async()=>{
    calls++;
    throw new Error('completed receipt should replay');
  }});
  assert.deepEqual(replay,first);
  assert.equal(calls,1);
  const recovered=await readCatalogReviewCompletion({folder,providerRequestSha256:first.evidence.requestSha256});
  assert.deepEqual(recovered,first);
  assert.equal(await readCatalogReviewCompletion({folder,providerRequestSha256:'f'.repeat(64)}),null);
}));

test('saved completion can be recovered after its caller crashes before recording a result',async()=>withTempFolder(async folder=>{
  const req=request({caseId:'style-pop-crash-1'});let calls=0;
  await assert.rejects((async()=>{
    await invokeDurableCatalogReview({folder,request:req,invoke:async sent=>{
      calls++;
      return{value,evidence:evidenceFor(sent,value)};
    }});
    throw new Error('caller exited before writing its mapping record');
  })(),/caller exited/);
  const recovered=await readCatalogReviewCompletion({folder,providerRequestSha256:evidenceFor(req,value).requestSha256});
  assert.deepEqual(recovered,{value,evidence:evidenceFor(req,value)});
  assert.equal(calls,1);
}));

test('matching completion corruption is reported rather than skipped',async()=>withTempFolder(async folder=>{
  const req=request({caseId:'style-pop-tampered-1'});
  await invokeDurableCatalogReview({folder,request:req,invoke:async sent=>({value,evidence:evidenceFor(sent,value)})});
  const files=pathsFor(folder,req),record=JSON.parse(await readFile(files.completed,'utf8'));
  record.response.value={approved:false};
  await writeFile(files.completed,JSON.stringify(record),{mode:0o600});
  await assert.rejects(readCatalogReviewCompletion({folder,providerRequestSha256:record.response.evidence.requestSha256}),/differs from its retained provider output_text/);
  await writeFile(files.completed,'{broken json',{mode:0o600});
  await assert.rejects(readCatalogReviewCompletion({folder,providerRequestSha256:record.response.evidence.requestSha256}),/matching catalog review completion is malformed JSON/);
  await assert.rejects(readCatalogReviewCompletion({folder,providerRequestSha256:'not-a-hash'}),/lowercase SHA-256 hex string/);
}));

test('started marker blocks duplicate dispatch and failed evidence remains durable',async()=>withTempFolder(async folder=>{
  const req=request(),files=pathsFor(folder,req);let calls=0;
  const providerEvidence={outcome:'unknown',requestSha256:'b'.repeat(64),requestedModel:'gpt-6-luna',reasoningEffort:'max'};
  await assert.rejects(invokeDurableCatalogReview({folder,request:req,invoke:async()=>{
    calls++;
    const error=new Error('transport ended');error.code='composer_transport_failed';error.details={evidence:providerEvidence};throw error;
  }}),/transport ended/);
  assert.equal(calls,1);
  const failed=JSON.parse(await readFile(files.failed,'utf8'));
  assert.equal(failed.status,'failed');
  assert.deepEqual(failed.failure.evidence,providerEvidence);
  await assert.rejects(invokeDurableCatalogReview({folder,request:req,invoke:async()=>{
    calls++;
    throw new Error('must remain blocked');
  }}),/Explicit acknowledgement is required/);
  assert.equal(calls,1);

  const orphanRequest=request({caseId:'style-rock-1'}),orphan=pathsFor(folder,orphanRequest);
  await mkdir(orphan.directory,{recursive:true,mode:0o700});
  await writeFile(orphan.started,JSON.stringify({schemaVersion:1,requestSha256:orphan.identity,request:orphanRequest,status:'started'}),{mode:0o600});
  await assert.rejects(invokeDurableCatalogReview({folder,request:orphanRequest,invoke:async()=>{
    calls++;
    throw new Error('orphan started marker must block');
  }}),/Explicit acknowledgement is required/);
  assert.equal(calls,1);
}));

test('one explicit acknowledgement permits only one second attempt for the same request',async()=>withTempFolder(async folder=>{
  const req=request();let calls=0;
  await assert.rejects(invokeDurableCatalogReview({folder,request:req,invoke:async()=>{
    calls++;
    throw new Error('first outcome unknown');
  }}),/first outcome unknown/);
  await assert.rejects(invokeDurableCatalogReview({folder,request:req,acknowledgeUnknownOutcome:true,invoke:async()=>{
    calls++;
    throw new Error('second outcome unknown');
  }}),/second outcome unknown/);
  assert.equal(calls,2);
  const secondFailed=path.join(pathsFor(folder,req).directory,'attempt-2-failed.json');
  assert.match(await readFile(secondFailed,'utf8'),/second outcome unknown/);
  await assert.rejects(invokeDurableCatalogReview({folder,request:req,acknowledgeUnknownOutcome:true,invoke:async()=>{
    calls++;
    throw new Error('third call is forbidden');
  }}),/Both bounded catalog review attempts are already unresolved/);
  assert.equal(calls,2);
  assert.match(await readFile(secondFailed,'utf8'),/second outcome unknown/);
}));

test('changed request identity gets a separate first attempt',async()=>withTempFolder(async folder=>{
  const firstRequest=request({caseId:'style-pop-1'}),changedRequest=request({caseId:'style-jazz-1'});
  const firstPaths=pathsFor(folder,firstRequest),changedPaths=pathsFor(folder,changedRequest);
  assert.notEqual(firstPaths.identity,changedPaths.identity);
  await mkdir(firstPaths.directory,{recursive:true,mode:0o700});
  await writeFile(firstPaths.started,JSON.stringify({schemaVersion:1,requestSha256:firstPaths.identity,request:firstRequest,status:'started'}),{mode:0o600});
  let calls=0;
  const result=await invokeDurableCatalogReview({folder,request:changedRequest,invoke:async sent=>{
    calls++;
    return{value,evidence:evidenceFor(sent,value)};
  }});
  assert.deepEqual(result,{value,evidence:evidenceFor(changedRequest,value)});
  assert.equal(calls,1);
}));

test('tampered completed receipt for another request is rejected without invoking',async()=>withTempFolder(async folder=>{
  const req=request(),otherRequest=request({caseId:'style-jazz-1'}),files=pathsFor(folder,req);
  await mkdir(files.directory,{recursive:true,mode:0o700});
  await writeFile(files.started,JSON.stringify({schemaVersion:1,requestSha256:files.identity,request:req,status:'started'}),{mode:0o600});
  await writeFile(files.completed,JSON.stringify({
    schemaVersion:1,requestSha256:files.identity,request:req,attempt:1,status:'completed',
    response:{value,evidence:evidenceFor(otherRequest,value)}
  }),{mode:0o600});
  let calls=0;
  await assert.rejects(invokeDurableCatalogReview({folder,request:req,invoke:async()=>{
    calls++;
    throw new Error('tampered completed receipt must not dispatch');
  }}),/does not match its saved input, instructions, schema, or stream mode/);
  assert.equal(calls,0);
}));

test('saved plan review receipts require exact provider request and accept historical nonstream proof only when requested',async()=>{
  const req=request(),receipt={value,evidence:evidenceFor(req,value)};
  assert.deepEqual(validateCatalogReviewResponse({request:req,response:receipt}),receipt);
  assert.throws(()=>validateCatalogReviewResponse({request:req,response:{...receipt,evidence:{...receipt.evidence,requestSha256:'f'.repeat(64)}}}),/request hash does not match/);
  const historical={value,evidence:evidenceFor(req,value,{includeResponseStream:false,streamForHash:false})};
  assert.throws(()=>validateCatalogReviewResponse({request:req,response:historical}),/input, instructions, schema, or stream mode/);
  assert.deepEqual(validateCatalogReviewResponse({request:req,response:historical,allowHistoricalResponseStream:true}),historical);
  const inconsistent={value,evidence:evidenceFor(req,value,{includeResponseStream:false,streamForHash:true})};
  assert.throws(()=>validateCatalogReviewResponse({request:req,response:inconsistent,allowHistoricalResponseStream:true}),/request hash does not match/);
  const malformed={value,evidence:{...historical.evidence,responseStream:'false'}};
  assert.throws(()=>validateCatalogReviewResponse({request:req,response:malformed,allowHistoricalResponseStream:true}),/malformed stream mode/);
});

test('a live started request cannot be duplicated even with explicit unknown-outcome acknowledgement',async()=>withTempFolder(async folder=>{
  const req=request({caseId:'style-live-1'}),files=pathsFor(folder,req);
  await mkdir(files.directory,{recursive:true,mode:0o700});
  await writeFile(files.started,JSON.stringify({schemaVersion:1,requestSha256:files.identity,request:req,status:'started',pid:process.pid}),{mode:0o600});
  let calls=0;
  await assert.rejects(invokeDurableCatalogReview({folder,request:req,acknowledgeUnknownOutcome:true,invoke:async()=>{
    calls++;
    return{value,evidence:evidenceFor(req,value)};
  }}),/process is still running/);
  assert.equal(calls,0);
}));

test('an acknowledged dead-process start can make exactly one recovery attempt',async()=>withTempFolder(async folder=>{
  const req=request({caseId:'style-interrupted-1'}),files=pathsFor(folder,req);
  await mkdir(files.directory,{recursive:true,mode:0o700});
  await writeFile(files.started,JSON.stringify({schemaVersion:1,requestSha256:files.identity,request:req,status:'started',pid:2147483647}),{mode:0o600});
  let calls=0;
  await assert.rejects(invokeDurableCatalogReview({folder,request:req,acknowledgeUnknownOutcome:true,invoke:async()=>{
    calls++;
    throw new Error('bounded recovery attempt');
  }}),/bounded recovery attempt/);
  assert.equal(calls,1);
  const secondFailed=path.join(files.directory,'attempt-2-failed.json');
  assert.match(await readFile(secondFailed,'utf8'),/bounded recovery attempt/);
}));

test('case lease is exclusive, releases only its own UUID, and reclaims a dead PID',async()=>withTempFolder(async folder=>{
  const caseFolder=path.join(folder,'case-a');
  const claims=await Promise.allSettled([claimCatalogCase(caseFolder),claimCatalogCase(caseFolder)]);
  const granted=claims.filter(result=>result.status==='fulfilled');
  const refused=claims.filter(result=>result.status==='rejected');
  assert.equal(granted.length,1);
  assert.equal(refused.length,1);
  assert.ok(['catalog_case_already_claimed','catalog_case_reclaim_in_progress','catalog_case_reconciliation_required'].includes(refused[0].reason.code));
  const first=granted[0].value;
  const lock=path.join(caseFolder,'.phase-a-catalog-case-lease');
  assert.equal((await stat(caseFolder)).mode&0o777,0o700);
  assert.equal((await stat(lock)).mode&0o777,0o700);
  const ownerFile=path.join(lock,'owner.json'),owner=JSON.parse(await readFile(ownerFile,'utf8'));
  assert.equal((await stat(ownerFile)).mode&0o777,0o600);
  await writeFile(ownerFile,JSON.stringify({...owner,leaseId:'00000000-0000-4000-8000-000000000000'}),{mode:0o600});
  assert.equal(await first.release(),false);
  assert.equal((await stat(lock)).isDirectory(),true);
  await writeFile(ownerFile,JSON.stringify(owner),{mode:0o600});
  assert.equal(await first.release(),true);

  const staleFolder=path.join(folder,'case-stale'),staleLock=path.join(staleFolder,'.phase-a-catalog-case-lease');
  await mkdir(staleLock,{recursive:true,mode:0o700});
  await writeFile(path.join(staleLock,'owner.json'),JSON.stringify({schemaVersion:1,pid:2147483647,leaseId:'dead-owner',createdAt:'2026-01-01T00:00:00.000Z'}),{mode:0o600});
  const staleRecovery=`${staleLock}.recovery`;
  await mkdir(staleRecovery,{mode:0o700});
  await writeFile(path.join(staleRecovery,'owner.json'),JSON.stringify({identity:'dead-reclaimer',pid:2147483647,createdAt:Date.now()}),{mode:0o600});
  await assert.rejects(claimCatalogCase(staleFolder),error=>error.code==='catalog_case_reconciliation_required');
  assert.equal(JSON.parse(await readFile(path.join(staleRecovery,'owner.json'),'utf8')).identity,'dead-reclaimer');
  // Test fixture models explicit reconciliation after all case workers stop.
  await rm(staleRecovery,{recursive:true});
  const recovered=await claimCatalogCase(staleFolder);
  assert.notEqual(recovered.leaseId,'dead-owner');
  await assert.rejects(readFile(path.join(staleLock,'.recovery','owner.json'),'utf8'),error=>error.code==='ENOENT');
  assert.equal(await recovered.release(),true);

  const activeFolder=path.join(folder,'case-active-recovery'),activeLock=path.join(activeFolder,'.phase-a-catalog-case-lease');
  await mkdir(activeLock,{recursive:true,mode:0o700});
  await writeFile(path.join(activeLock,'owner.json'),JSON.stringify({schemaVersion:1,pid:2147483647,leaseId:'dead-owner-2',createdAt:'2026-01-01T00:00:00.000Z'}),{mode:0o600});
  const activeRecovery=`${activeLock}.recovery`;
  await mkdir(activeRecovery,{mode:0o700});
  await writeFile(path.join(activeRecovery,'owner.json'),JSON.stringify({identity:'live-reclaimer',pid:process.pid,createdAt:Date.now()}),{mode:0o600});
  await assert.rejects(claimCatalogCase(activeFolder),/Another worker is reclaiming/);
  assert.equal((await readFile(path.join(activeRecovery,'owner.json'),'utf8')).includes('live-reclaimer'),true);

  const staleOwnerlessFolder=path.join(folder,'case-stale-ownerless'),staleOwnerless=path.join(staleOwnerlessFolder,'.phase-a-catalog-case-lease');
  await mkdir(staleOwnerless,{recursive:true,mode:0o700});
  await utimes(staleOwnerless,new Date('2026-01-01T00:00:00.000Z'),new Date('2026-01-01T00:00:00.000Z'));
  await assert.rejects(claimCatalogCase(staleOwnerlessFolder),error=>error.code==='catalog_case_reconciliation_required');
  assert.deepEqual(await readdir(staleOwnerless),[]);

  const staleMalformedFolder=path.join(folder,'case-stale-malformed'),staleMalformed=path.join(staleMalformedFolder,'.phase-a-catalog-case-lease');
  await mkdir(staleMalformed,{recursive:true,mode:0o700});
  await writeFile(path.join(staleMalformed,'owner.json'),'{broken json',{mode:0o600});
  await utimes(staleMalformed,new Date('2026-01-01T00:00:00.000Z'),new Date('2026-01-01T00:00:00.000Z'));
  await assert.rejects(claimCatalogCase(staleMalformedFolder),error=>error.code==='catalog_case_reconciliation_required');
  assert.equal(await readFile(path.join(staleMalformed,'owner.json'),'utf8'),'{broken json');

  const youngFolder=path.join(folder,'case-young-ownerless'),youngLock=path.join(youngFolder,'.phase-a-catalog-case-lease');
  await mkdir(youngLock,{recursive:true,mode:0o700});
  await assert.rejects(claimCatalogCase(youngFolder),error=>error.code==='catalog_case_reconciliation_required');
  assert.equal((await stat(youngLock)).isDirectory(),true);

  const youngMalformedFolder=path.join(folder,'case-young-malformed'),youngMalformed=path.join(youngMalformedFolder,'.phase-a-catalog-case-lease');
  await mkdir(youngMalformed,{recursive:true,mode:0o700});
  await writeFile(path.join(youngMalformed,'owner.json'),'{broken json',{mode:0o600});
  await assert.rejects(claimCatalogCase(youngMalformedFolder),error=>error.code==='catalog_case_reconciliation_required');
  assert.equal((await stat(youngMalformed)).isDirectory(),true);
}));

test('delayed creator cannot overwrite or delete a newer lease after forced directory replacement',async()=>withTempFolder(async folder=>{
  const caseFolder=path.join(folder,'case-delayed-creator'),lock=path.join(caseFolder,'.phase-a-catalog-case-lease');
  let reachedPublishCheck,continuePublish;
  const atPublishCheck=new Promise(resolve=>{reachedPublishCheck=resolve;});
  const publishGate=new Promise(resolve=>{continuePublish=resolve;});
  let delayedLease;
  const delayed=claimCatalogCase(caseFolder,{hooks:{afterLeasePrePublishCheck:async({lease})=>{
    delayedLease=lease;
    reachedPublishCheck();
    await publishGate;
  }}});
  await atPublishCheck;
  await utimes(lock,new Date('2026-01-01T00:00:00.000Z'),new Date('2026-01-01T00:00:00.000Z'));
  await assert.rejects(claimCatalogCase(caseFolder),error=>error.code==='catalog_case_reconciliation_required');
  // Force external replacement only to test stale-creator defenses. Normal
  // claims must leave this unpublished directory alone, regardless of age.
  await rm(lock,{recursive:true});
  const newer=await claimCatalogCase(caseFolder);
  const ownerFile=path.join(lock,'owner.json');
  const newerOwnerRaw=await readFile(ownerFile,'utf8'),newerOwner=JSON.parse(newerOwnerRaw),newerDirectoryStat=await stat(lock);
  assert.equal(newerOwner.leaseId,newer.leaseId);
  await writeFile(path.join(lock,`.owner-${delayedLease.leaseId}.tmp`),JSON.stringify(delayedLease),{flag:'wx',mode:0o600});
  continuePublish();
  await assert.rejects(delayed,error=>error.code==='catalog_case_lease_changed');
  assert.equal(await readFile(ownerFile,'utf8'),newerOwnerRaw);
  const finalDirectoryStat=await stat(lock);
  assert.equal(finalDirectoryStat.dev,newerDirectoryStat.dev);
  assert.equal(finalDirectoryStat.ino,newerDirectoryStat.ino);
  assert.deepEqual(JSON.parse(await readFile(ownerFile,'utf8')),newerOwner);
  assert.equal(await newer.release(),true);
}));

test('stale and young malformed sibling recovery owners require reconciliation without mutation',async()=>withTempFolder(async folder=>{
  const staleFolder=path.join(folder,'case-stale-malformed-recovery'),staleLock=path.join(staleFolder,'.phase-a-catalog-case-lease');
  await mkdir(staleLock,{recursive:true,mode:0o700});
  await writeFile(path.join(staleLock,'owner.json'),JSON.stringify({schemaVersion:1,pid:2147483647,leaseId:'stale-main-owner'}),{mode:0o600});
  const staleRecovery=`${staleLock}.recovery`;
  await mkdir(staleRecovery,{mode:0o700});
  await writeFile(path.join(staleRecovery,'owner.json'),'{malformed sibling owner',{mode:0o600});
  await utimes(staleRecovery,new Date('2026-01-01T00:00:00.000Z'),new Date('2026-01-01T00:00:00.000Z'));
  await assert.rejects(claimCatalogCase(staleFolder),error=>error.code==='catalog_case_reconciliation_required');
  assert.equal(await readFile(path.join(staleRecovery,'owner.json'),'utf8'),'{malformed sibling owner');

  const youngFolder=path.join(folder,'case-young-malformed-recovery'),youngLock=path.join(youngFolder,'.phase-a-catalog-case-lease');
  await mkdir(youngLock,{recursive:true,mode:0o700});
  await writeFile(path.join(youngLock,'owner.json'),JSON.stringify({schemaVersion:1,pid:2147483647,leaseId:'stale-main-owner-2'}),{mode:0o600});
  const youngRecovery=`${youngLock}.recovery`,malformed='{malformed sibling owner';
  await mkdir(youngRecovery,{mode:0o700});
  await writeFile(path.join(youngRecovery,'owner.json'),malformed,{mode:0o600});
  await assert.rejects(claimCatalogCase(youngFolder),error=>error.code==='catalog_case_reconciliation_required');
  assert.equal(await readFile(path.join(youngRecovery,'owner.json'),'utf8'),malformed);
  assert.equal((await stat(youngRecovery)).isDirectory(),true);
}));

test('a delayed sibling recovery creator cannot replace or remove a newer recovery owner',async()=>withTempFolder(async folder=>{
  const caseFolder=path.join(folder,'case-delayed-recovery-creator'),lock=path.join(caseFolder,'.phase-a-catalog-case-lease');
  await mkdir(lock,{recursive:true,mode:0o700});
  await writeFile(path.join(lock,'owner.json'),JSON.stringify({schemaVersion:1,pid:2147483647,leaseId:'stale-main-owner'}),{mode:0o600});
  const recovery=`${lock}.recovery`;
  let firstDirectoryCreated,continueFirst,replacementPublished,continueReplacement;
  const atFirstDirectoryCreated=new Promise(resolve=>{firstDirectoryCreated=resolve;});
  const firstGate=new Promise(resolve=>{continueFirst=resolve;});
  const atReplacementPublished=new Promise(resolve=>{replacementPublished=resolve;});
  const replacementGate=new Promise(resolve=>{continueReplacement=resolve;});
  let firstIdentity,replacementIdentity,firstDirectory;
  const delayed=claimCatalogCase(caseFolder,{hooks:{afterRecoveryDirectoryCreated:async({identity,originalDirectory})=>{
    firstIdentity=identity;
    firstDirectory=originalDirectory;
    firstDirectoryCreated();
    await firstGate;
  }}});
  await atFirstDirectoryCreated;
  await utimes(recovery,new Date('2026-01-01T00:00:00.000Z'),new Date('2026-01-01T00:00:00.000Z'));
  await assert.rejects(claimCatalogCase(caseFolder),error=>error.code==='catalog_case_reconciliation_required');
  // Simulate an external path replacement to test defense after ownership loss.
  await rm(recovery,{recursive:true});
  const replacementPromise=claimCatalogCase(caseFolder,{hooks:{afterRecoveryOwnerPublished:async({identity})=>{
    replacementIdentity=identity;
    replacementPublished();
    await replacementGate;
  }}});
  await atReplacementPublished;
  const ownerFile=path.join(recovery,'owner.json');
  const replacementOwnerRaw=await readFile(ownerFile,'utf8'),replacementOwner=JSON.parse(replacementOwnerRaw);
  const replacementDirectoryStat=await stat(recovery);
  assert.equal(replacementOwner.identity,replacementIdentity);
  assert.notEqual(replacementIdentity,firstIdentity);
  // Holding the original directory open prevents inode reuse even when the
  // filesystem would immediately recycle the deleted directory's inode.
  assert.notDeepEqual([replacementDirectoryStat.dev,replacementDirectoryStat.ino],[firstDirectory.dev,firstDirectory.ino]);
  const directoryEvents=[];
  const watcher=watch(caseFolder,(eventType,filename)=>directoryEvents.push({eventType,filename:String(filename)}));
  try{
    continueFirst();
    await assert.rejects(delayed,error=>error.code==='catalog_case_recovery_changed');
    await setImmediate();
    assert.deepEqual(directoryEvents,[],'stale creator must never temporarily move the newer recovery directory');
    assert.equal((await readdir(recovery)).includes(`${firstIdentity}.tmp`),false,'stale creator must not write into the replacement directory');
  }finally{watcher.close();}
  assert.equal(await readFile(ownerFile,'utf8'),replacementOwnerRaw);
  const directoryAfterDelayedCreator=await stat(recovery);
  assert.equal(directoryAfterDelayedCreator.dev,replacementDirectoryStat.dev);
  assert.equal(directoryAfterDelayedCreator.ino,replacementDirectoryStat.ino);
  assert.deepEqual(JSON.parse(await readFile(ownerFile,'utf8')),replacementOwner);

  continueReplacement();
  const replacement=await replacementPromise;
  const mainOwner=JSON.parse(await readFile(path.join(lock,'owner.json'),'utf8'));
  assert.equal(mainOwner.leaseId,replacement.leaseId);
  assert.equal(await replacement.release(),true);
}));


test('a delayed lease directory creator cannot write into or remove its replacement',async()=>withTempFolder(async folder=>{
  const caseFolder=path.join(folder,'case-delayed-lease-directory'),lock=path.join(caseFolder,'.phase-a-catalog-case-lease');
  let reached,proceed,firstLease,firstDirectory;
  const atDirectory=new Promise(resolve=>{reached=resolve;}),gate=new Promise(resolve=>{proceed=resolve;});
  const delayed=claimCatalogCase(caseFolder,{hooks:{afterLeaseDirectoryCreated:async({lease,originalDirectory})=>{
    firstLease=lease;firstDirectory=originalDirectory;reached();await gate;
  }}});
  await atDirectory;
  await utimes(lock,new Date('2026-01-01'),new Date('2026-01-01'));
  await assert.rejects(claimCatalogCase(caseFolder),error=>error.code==='catalog_case_reconciliation_required');
  await rm(lock,{recursive:true});
  const replacement=await claimCatalogCase(caseFolder),replacementDirectory=await stat(lock);
  const ownerRaw=await readFile(path.join(lock,'owner.json'),'utf8'),events=[];
  assert.notDeepEqual([replacementDirectory.dev,replacementDirectory.ino],[firstDirectory.dev,firstDirectory.ino]);
  const watcher=watch(caseFolder,(eventType,filename)=>events.push({eventType,filename:String(filename)}));
  try{
    proceed();
    await assert.rejects(delayed,error=>error.code==='catalog_case_lease_changed');
    await setImmediate();
    assert.deepEqual(events,[]);
    assert.equal(await readFile(path.join(lock,'owner.json'),'utf8'),ownerRaw);
    assert.equal((await readdir(lock)).includes(`.owner-${firstLease.leaseId}.tmp`),false);
  }finally{watcher.close();}
  assert.equal(await replacement.release(),true);
}));

test('failed recovery cleanup never renames a directory and retains a published live owner',async()=>withTempFolder(async folder=>{
  for(const published of [false,true]){
    const caseFolder=path.join(folder,published?'published-failure':'ownerless-failure');
    const lock=path.join(caseFolder,'.phase-a-catalog-case-lease'),recovery=`${lock}.recovery`;
    await mkdir(lock,{recursive:true});
    await writeFile(path.join(lock,'owner.json'),JSON.stringify({schemaVersion:1,pid:2147483647,leaseId:'dead-main'}));
    let events=[],watcher;
    const fail=async()=>{
      watcher=watch(caseFolder,(eventType,filename)=>events.push({eventType,filename:String(filename)}));
      throw new Error('injected recovery creation failure');
    };
    try{
      await assert.rejects(claimCatalogCase(caseFolder,{hooks:published?{afterRecoveryOwnerPublished:fail}:{afterRecoveryOwnerTempFlushed:fail}}),/injected recovery creation failure/);
      await setImmediate();
      assert.deepEqual(events,[]);
    }finally{watcher?.close();}
    assert.equal((await stat(recovery)).isDirectory(),true);
    assert.deepEqual((await readdir(recovery)).filter(name=>name.endsWith('.tmp')),[]);
    await assert.rejects(claimCatalogCase(caseFolder),error=>error.code===(published?'catalog_case_reclaim_in_progress':'catalog_case_reconciliation_required'));
    await utimes(recovery,new Date('2026-01-01'),new Date('2026-01-01'));
    if(published){
      const ownerFile=path.join(recovery,'owner.json'),owner=JSON.parse(await readFile(ownerFile,'utf8'));
      assert.equal(owner.pid,process.pid);
      await assert.rejects(claimCatalogCase(caseFolder),error=>error.code==='catalog_case_reclaim_in_progress');
      // Model process exit: an old mtime alone never revokes a live owner.
      await writeFile(ownerFile,JSON.stringify({...owner,pid:2147483647}));
    }else{
      await assert.rejects(readFile(path.join(recovery,'owner.json')),error=>error.code==='ENOENT');
    }
    await assert.rejects(claimCatalogCase(caseFolder),error=>error.code==='catalog_case_reconciliation_required');
    assert.equal((await stat(recovery)).isDirectory(),true);
    // Explicit reconciliation is a fixture action, never automatic takeover.
    await rm(recovery,{recursive:true});
    const recovered=await claimCatalogCase(caseFolder);
    assert.equal(await recovered.release(),true);
  }
}));

test('failed recovery creator preserves a foreign owner in the same directory',async()=>withTempFolder(async folder=>{
  const caseFolder=path.join(folder,'case-foreign-owner'),lock=path.join(caseFolder,'.phase-a-catalog-case-lease');
  const recovery=`${lock}.recovery`,ownerFile=path.join(recovery,'owner.json');
  await mkdir(lock,{recursive:true});
  await writeFile(path.join(lock,'owner.json'),JSON.stringify({schemaVersion:1,pid:2147483647,leaseId:'dead-main'}));
  const foreignRaw=JSON.stringify({identity:'foreign-recovery-owner',pid:process.pid,createdAt:Date.now()});
  let watcher,directoryBefore;const events=[];
  try{
    await assert.rejects(claimCatalogCase(caseFolder,{hooks:{afterRecoveryOwnerPublished:async()=>{
      const foreignTemporary=path.join(recovery,'foreign-owner.tmp');
      await writeFile(foreignTemporary,foreignRaw);
      await rename(foreignTemporary,ownerFile);
      directoryBefore=await stat(recovery);
      watcher=watch(caseFolder,(eventType,filename)=>events.push({eventType,filename:String(filename)}));
      throw new Error('lost ownership during publication');
    }}}),/lost ownership during publication/);
    await setImmediate();
    assert.deepEqual(events,[]);
    assert.equal(await readFile(ownerFile,'utf8'),foreignRaw);
    const directoryAfter=await stat(recovery);
    assert.deepEqual([directoryAfter.dev,directoryAfter.ino],[directoryBefore.dev,directoryBefore.ino]);
    assert.deepEqual(await readdir(recovery),['owner.json']);
    await assert.rejects(claimCatalogCase(caseFolder),error=>error.code==='catalog_case_reclaim_in_progress');
  }finally{watcher?.close();}
}));

test('a delayed recovery creator cannot adopt a replacement that has not published its owner',async()=>withTempFolder(async folder=>{
  const caseFolder=path.join(folder,'case-unpublished-replacement'),lock=path.join(caseFolder,'.phase-a-catalog-case-lease');
  const recovery=`${lock}.recovery`;
  await mkdir(lock,{recursive:true});
  await writeFile(path.join(lock,'owner.json'),JSON.stringify({schemaVersion:1,pid:2147483647,leaseId:'dead-main'}));
  let firstReached,firstContinue,replacementReached,replacementContinue,firstDirectory;
  const firstReady=new Promise(resolve=>{firstReached=resolve;}),firstGate=new Promise(resolve=>{firstContinue=resolve;});
  const replacementReady=new Promise(resolve=>{replacementReached=resolve;}),replacementGate=new Promise(resolve=>{replacementContinue=resolve;});
  const delayed=claimCatalogCase(caseFolder,{hooks:{afterRecoveryDirectoryCreated:async({originalDirectory})=>{
    firstDirectory=originalDirectory;firstReached();await firstGate;
  }}});
  await firstReady;
  await utimes(recovery,new Date('2026-01-01'),new Date('2026-01-01'));
  await assert.rejects(claimCatalogCase(caseFolder),error=>error.code==='catalog_case_reconciliation_required');
  // Simulate an external path replacement to test defense after ownership loss.
  await rm(recovery,{recursive:true});
  const replacementPromise=claimCatalogCase(caseFolder,{hooks:{afterRecoveryDirectoryCreated:async()=>{
    replacementReached();await replacementGate;
  }}});
  await replacementReady;
  const replacementDirectory=await stat(recovery),events=[];
  assert.notDeepEqual([replacementDirectory.dev,replacementDirectory.ino],[firstDirectory.dev,firstDirectory.ino]);
  assert.deepEqual(await readdir(recovery),[]);
  const watcher=watch(caseFolder,(eventType,filename)=>events.push({eventType,filename:String(filename)}));
  try{
    firstContinue();
    await assert.rejects(delayed,error=>error.code==='catalog_case_recovery_changed');
    await setImmediate();
    assert.deepEqual(events,[],'stale creator must not claim or remove an unpublished replacement');
    assert.deepEqual(await readdir(recovery),[]);
    const after=await stat(recovery);
    assert.deepEqual([after.dev,after.ino],[replacementDirectory.dev,replacementDirectory.ino]);
  }finally{watcher.close();replacementContinue();}
  const replacement=await replacementPromise;
  assert.equal(await replacement.release(),true);
}));

test('age never authorizes takeover of a paused unpublished lease or recovery creator',async()=>withTempFolder(async folder=>{
  for(const recoveryCreator of [false,true]){
    const caseFolder=path.join(folder,recoveryCreator?'paused-recovery':'paused-lease');
    const lock=path.join(caseFolder,'.phase-a-catalog-case-lease'),directory=recoveryCreator?`${lock}.recovery`:lock;
    if(recoveryCreator){
      await mkdir(lock,{recursive:true});
      await writeFile(path.join(lock,'owner.json'),JSON.stringify({schemaVersion:1,pid:2147483647,leaseId:'dead-main'}));
    }
    let reached,resume;
    const ready=new Promise(resolve=>{reached=resolve;}),gate=new Promise(resolve=>{resume=resolve;});
    const hook=recoveryCreator?'afterRecoveryDirectoryCreated':'afterLeaseDirectoryCreated';
    const originalPromise=claimCatalogCase(caseFolder,{hooks:{[hook]:async()=>{reached();await gate;}}});
    await ready;
    await utimes(directory,new Date('2026-01-01'),new Date('2026-01-01'));
    const before=await stat(directory),events=[];
    const watcher=watch(caseFolder,(eventType,filename)=>events.push({eventType,filename:String(filename)}));
    try{
      await assert.rejects(claimCatalogCase(caseFolder),error=>{
        assert.equal(error.code,'catalog_case_reconciliation_required');
        assert.match(error.message,/stop all workers.*reconcile/);
        return true;
      });
      await setImmediate();
      // ensurePrivateDirectory chmods the case folder itself on each call;
      // only lease/recovery child-path events indicate lock mutation here.
      assert.deepEqual(events.filter(event=>event.filename.startsWith('.phase-a-catalog-case-lease')),[]);
      assert.deepEqual(await readdir(directory),[]);
      const after=await stat(directory);
      assert.deepEqual([after.dev,after.ino],[before.dev,before.ino]);
    }finally{watcher.close();resume();}
    const original=await originalPromise;
    assert.equal(await original.release(),true);
  }
}));
