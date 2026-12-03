import test from 'node:test';
import assert from 'node:assert/strict';
import { canKeepSuggestion, canDismissSuggestion } from '../src/lib/workspace/suggestion-policy.ts';
const valid = () => ({proposal:{songId:'song',baseRevisionId:'revision',status:'proposed',operations:[{}]},songId:'song',revisionId:'revision',recordsReady:true,operationsSafe:true,originalMatchesCurrent:true,busy:false,unsavedEdits:false});
test('explicit Keep is available after validation without a listening ledger',()=>assert.equal(canKeepSuggestion(valid()),true));
test('stale, wrong-owner and unreconciled proposal references cannot Keep',()=>{
  for(const change of [{songId:'other'},{revisionId:'newer'},{recordsReady:false},{originalMatchesCurrent:false}]) assert.equal(canKeepSuggestion({...valid(),...change}),false);
});
test('unsafe, busy, unsaved and resolved proposals cannot Keep',()=>{
  for(const change of [{operationsSafe:false},{busy:true},{unsavedEdits:true}]) assert.equal(canKeepSuggestion({...valid(),...change}),false);
  for(const status of ['applied','dismissed','stale']) {const input=valid();input.proposal.status=status;assert.equal(canKeepSuggestion(input),false);}
  const input=valid();input.proposal.operations=[];assert.equal(canKeepSuggestion(input),false);
});

test('Dismiss requires freshly read owned proposed history',()=>{
  const input={proposal:{songId:'song',status:'proposed'},songId:'SONG',historyReady:true,busy:false};
  assert.equal(canDismissSuggestion(input),true);
  for(const change of [{historyReady:false},{busy:true},{songId:'other'},{songId:null}]) assert.equal(canDismissSuggestion({...input,...change}),false);
  for(const status of ['stale','applied','dismissed']) assert.equal(canDismissSuggestion({...input,proposal:{...input.proposal,status}}),false);
});
