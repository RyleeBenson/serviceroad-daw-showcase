import test from 'node:test';
import assert from 'node:assert/strict';
import { availableConversationIdeas } from '../src/coproducer-repository.mjs';
const sequenceId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const doc={sectionInstances:[{id:sequenceId}]};
const passage={id:'stable-passage',sequenceId,contentSha256:'a'.repeat(64),tracks:[{id:'picked',events:[{eventId:'stable-note',barOffset:0,start16th:0,duration16ths:2,kind:'note',midi:66}]}],harmony:[{symbol:'Emadd9',voicingMidi:[52,59,66,67]}]};
function row(id,status,time,p=passage){return {ProposalId:id,BasePlanRevisionId:'base-revision',Status:status,CreatedAt:time,OperationsJson:JSON.stringify([{type:'create_passage',sequenceId:p.sequenceId,passage:p}])};}
test('a current pending musical idea takes priority over newer stale ideas without becoming kept',()=>{
 const rows=[row('stale','stale','2026-09-27T01:00:00Z'),row('current','proposed','2026-09-26T23:00:00Z')];
 const ideas=availableConversationIdeas(rows,doc);assert.equal(ideas.length,1);assert.equal(ideas[0].proposalId,'current');assert.equal(ideas[0].status,'proposed');assert.equal(ideas[0].userAccepted,false);assert.deepEqual(ideas[0].passage,passage);assert.deepEqual(rows[0].Status,'stale');
});
test('stale ideas remain labeled unaccepted while dismissed and foreign material are excluded',()=>{
 const foreign={...passage,sequenceId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'};
 const ideas=availableConversationIdeas([row('dismissed','dismissed','2026-09-27T02:00:00Z'),row('foreign','proposed','2026-09-27T02:00:00Z',foreign),row('earlier','stale','2026-09-27T01:00:00Z')],doc);
 assert.equal(ideas.length,1);assert.equal(ideas[0].status,'stale');assert.equal(ideas[0].userAccepted,false);assert.equal(ideas[0].baseRevisionId,'base-revision');assert.equal(ideas[0].passage.tracks[0].events[0].eventId,'stable-note');
});
