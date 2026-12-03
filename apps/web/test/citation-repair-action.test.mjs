import test from 'node:test';
import assert from 'node:assert/strict';
import {readCitationRepairStatus,repairSavedReviewCitations,reconcileSavedReviewCitations,hasCurrentReviewCitationRecovery} from '../src/lib/phase-a-api.ts';
const candidate={baseRevisionId:'revision',reviewId:'review',expectedStateSha256:'a'.repeat(64),sourceAttemptId:'source',failedRepairAttemptId:'failed'};
const reconciliation={...candidate,decisionId:'decision',recoveryAttemptId:'recovery',decisionSha256:'b'.repeat(64)};
const savedReason={code:'composition_citation_completion_saved',message:'A completed citation result is saved. Recover it without making another provider request.'};
test('citation status uses an uncached GET and repair sends exactly authenticated candidate pins plus the bounded reason',async()=>{
  const previous=globalThis.fetch,requests=[];globalThis.fetch=async(url,options)=>{requests.push({url,options});return Response.json({status:'eligible',candidate,reason:null});};
  try{
    const abort=new AbortController();const status=await readCitationRepairStatus('song /','run /',abort.signal);
    assert.deepEqual(status.candidate,candidate);assert.equal(requests[0].url,'/control/v1/songs/song%20%2F/composition-runs/run%20%2F/repair-citations');
    assert.equal(requests[0].options.method,undefined);assert.equal(requests[0].options.cache,'no-store');assert.equal(requests[0].options.signal,abort.signal);
    await repairSavedReviewCitations('song /','run /',{...candidate,untrustedExtra:'never forwarded'});
    const body=JSON.parse(requests[1].options.body);assert.deepEqual(Object.keys(body).sort(),[...Object.keys(candidate),'reason'].sort());
    for(const key of Object.keys(candidate))assert.equal(body[key],candidate[key]);assert.match(body.reason,/only.*citations.*once/);assert.equal(requests[1].options.method,'POST');
  }finally{globalThis.fetch=previous;}
});
test('saved-result reconciliation sends only eight server-derived pins without a reason or provider retry',async()=>{
  const previous=globalThis.fetch,requests=[];globalThis.fetch=async(url,options)=>{requests.push({url,options});return Response.json({status:'reconcilable',candidate:reconciliation,reason:savedReason});};
  try{
    const status=await readCitationRepairStatus('song /','run /');assert.deepEqual(status.candidate,reconciliation);assert.equal(requests.length,1);
    await reconcileSavedReviewCitations('song /','run /',{...status.candidate,reason:'never forward',retry:true});
    assert.equal(requests[1].url,'/control/v1/songs/song%20%2F/composition-runs/run%20%2F/reconcile-citations');
    assert.equal(requests[1].options.method,'POST');assert.deepEqual(JSON.parse(requests[1].options.body),reconciliation);
  }finally{globalThis.fetch=previous;}
});
test('reconcilable status requires all eight pins and valid optional explanation; invalid candidates never post',async()=>{
  const previous=globalThis.fetch;let calls=0,response;
  globalThis.fetch=async()=>{calls++;return Response.json(response);};
  try{
    for(const field of Object.keys(reconciliation)){
      const incomplete={...reconciliation};delete incomplete[field];
      response={status:'reconcilable',candidate:incomplete,reason:null};await assert.rejects(readCitationRepairStatus('song','run'),/incomplete/);
      const before=calls;assert.throws(()=>reconcileSavedReviewCitations('song','run',incomplete),/Check saved/);assert.equal(calls,before);
    }
    for(const invalid of [{...reconciliation,decisionSha256:'bad'},{...reconciliation,decisionId:' '},{...reconciliation,recoveryAttemptId:42}]){
      response={status:'reconcilable',candidate:invalid,reason:null};await assert.rejects(readCitationRepairStatus('song','run'),/incomplete/);
      const before=calls;assert.throws(()=>reconcileSavedReviewCitations('song','run',invalid),/Check saved/);assert.equal(calls,before);
    }
    for(const reason of [{message:'Missing reason code'},{code:'incomplete',message:''},{...savedReason,missingFields:[42]}]){
      response={status:'reconcilable',candidate:reconciliation,reason};await assert.rejects(readCitationRepairStatus('song','run'),/incomplete/);
    }
    response={status:'reconcilable',candidate:reconciliation,reason:null};assert.equal((await readCitationRepairStatus('song','run')).status,'reconcilable');
    for(const status of ['unavailable','used']){
      response={status,candidate:null,reason:{code:'saved_receipt_state',message:'No selectable completed receipt.'}};
      assert.equal((await readCitationRepairStatus('song','run')).status,status);
      response={...response,candidate:reconciliation};await assert.rejects(readCitationRepairStatus('song','run'),/incomplete/);
    }
  }finally{globalThis.fetch=previous;}
});
test('incomplete and contradictory eligibility fails closed; incomplete candidate never posts',async()=>{
  const previous=globalThis.fetch;let calls=0,response;
  globalThis.fetch=async()=>{calls++;return Response.json(response);};
  try{
    for(const value of [{},{status:'eligible',candidate:null,reason:null},{status:'eligible',candidate:{...candidate,sourceAttemptId:''},reason:null},{status:'used',candidate,reason:null},{status:'unavailable',candidate:null,reason:null}]){response=value;await assert.rejects(readCitationRepairStatus('song','run'),/incomplete/);}
    const before=calls;assert.throws(()=>repairSavedReviewCitations('song','run',{...candidate,expectedStateSha256:'bad'}),/Check saved/);assert.equal(calls,before);
  }finally{globalThis.fetch=previous;}
});
test('citation recovery display recognizes exact current legacy and V5 stages without granting repair authority',()=>{
 const score='a'.repeat(64),other='b'.repeat(64);
 const run=(stage,hash=score)=>({status:'review_required',state:{compositionSha256:hash,attempts:[{stage,status:'failed'}]}});
 for(const prefix of ['plan_conformance_citation_repair','plan_conformance_review_v5_citation_repair','plan_conformance_review_v5_citation_repair_v2']){
  assert.equal(hasCurrentReviewCitationRecovery(run(`${prefix}:${score}`)),true);
  assert.equal(hasCurrentReviewCitationRecovery(run(`${prefix}:${other}`)),false,'old score cannot expose current recovery');
  assert.equal(hasCurrentReviewCitationRecovery(run(`${prefix}:hash`)),false,'a label is not a content fingerprint');
  assert.equal(hasCurrentReviewCitationRecovery({...run(`${prefix}:${score}`),status:'completed'}),false,'completed work does not expose recovery');
 }
 assert.equal(hasCurrentReviewCitationRecovery(run(`plan_conformance_review_v5:${score}`)),false);
 assert.equal(hasCurrentReviewCitationRecovery({state:{attempts:[],citationRepairRecoveryMode:{id:'decision'}}}),true);
 // Eligibility here is display only; the authenticated candidate validation and
 // exact bounded POST-body assertions above remain mandatory for each action.
});
