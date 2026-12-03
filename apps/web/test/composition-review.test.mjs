import test from 'node:test';
import assert from 'node:assert/strict';
import {selectCompositionReview} from '../src/lib/composition-review.ts';
const revision='8b4bf62f-9aa9-4d1c-b5dc-4d0f3b91697b',proposalId='11bd38c2-e715-4477-a33e-89364cc70726';
const run={status:'completed',proposalId,state:{baseRevisionId:revision}};
const proposal={id:proposalId.toUpperCase(),baseRevisionId:revision.toUpperCase(),status:'proposed'};
test('a completed composition proposal is found across SQL/API UUID casing',()=>{const result=selectCompositionReview([run],[proposal],revision);assert.equal(result.pending,proposal);assert.equal(result.needsRefresh,false);});
test('a completion observed before its proposal is read keeps polling for the review',()=>{assert.deepEqual(selectCompositionReview([run],[],revision),{pending:null,needsRefresh:true});});
test('dismissed and already applied suggestions do not keep polling or become pending',()=>{for(const status of ['dismissed','applied'])assert.deepEqual(selectCompositionReview([run],[{...proposal,status}],revision),{pending:null,needsRefresh:false});});
test('an older completed run cannot keep the current Plan polling for an absent review',()=>{assert.equal(selectCompositionReview([run],[],proposalId).needsRefresh,false);});
test('a current scoped rational edit is reviewable without a composition run and stale suggestions stay excluded',()=>{
 const edit={...proposal,operations:[{type:'edit_rational_composition'}]};
 assert.equal(selectCompositionReview([],[edit],revision).pending,edit);
 assert.equal(selectCompositionReview([],[{...edit,baseRevisionId:proposalId}],revision).pending,null);
 for(const status of ['applied','dismissed','stale'])assert.equal(selectCompositionReview([],[{...edit,status}],revision).pending,null);
});
