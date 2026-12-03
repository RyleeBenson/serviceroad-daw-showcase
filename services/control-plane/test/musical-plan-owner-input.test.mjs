import test from 'node:test';
import assert from 'node:assert/strict';
import {bindPlanningOwnerInput, bindEditedOwnerInput, resolveMusicalPlanOwnerInput} from '../src/musical-plan-owner-input.mjs';
import {validateMusicalPlan} from '../src/musical-plan.mjs';
import {dispatchPhaseARoute} from '../src/phase-a-api.mjs';
import {dispatchSongPlanRoute} from '../src/song-plan-api.mjs';
import {makeCompositionUnknownStreamRecoveryFixture} from './helpers/composition-unknown-stream-recovery-fixture.mjs';

const fixture = () => {
  const f = makeCompositionUnknownStreamRecoveryFixture();
  const songId=f.run.songId, baseRevisionId=f.run.state.baseRevisionId;
  return {...f, songId, baseRevisionId, requestMessageId:'fa0e43b7-9011-4cc9-bdab-d9f4ba1f40b5'};
};
const brief='  Use this selected recording as the musical starting point.\r\nChoose useful gestures and leave room for a lead. Do not impose a fixed drum or bass recipe.  ';
const style='  Dusty, spacious and restless\nKeep the source identity.  ';

test('server binds exact submitted text while proposed tempo, form and instrumentation stay separate',()=>{
  const f=fixture(), candidate=structuredClone(f.planDocument.musicalPlan);
  candidate.brief='A rigid 86 BPM beat with newly added drums';
  candidate.style='A fixed arrangement chosen by the planner';
  candidate.ownerInput={brief:'A model assertion of owner authority'};
  candidate.plannerProposal={brief:'discarded injected proposal',style:'discarded'};
  const result=bindPlanningOwnerInput(candidate,{...f,brief,style});
  assert.equal(result.brief,brief);assert.equal(result.style,style);
  assert.deepEqual(result.plannerProposal,{brief:candidate.brief,style:candidate.style});
  assert.deepEqual(result.tempoMap,candidate.tempoMap);assert.deepEqual(result.occurrences,candidate.occurrences);assert.deepEqual(result.parts,candidate.parts);
  const input=resolveMusicalPlanOwnerInput(result);
  assert.equal(input.brief,brief);assert.equal(input.style,style);
  assert.equal(input.provenance.requestMessageId,f.requestMessageId);
  assert.equal(input.provenance.origin,'owner_planning_request');
  assert.equal(validateMusicalPlan(result).ownerInput.contentHash,input.contentHash);
  const altered=structuredClone(result);altered.ownerInput.brief='forged';
  assert.equal(resolveMusicalPlanOwnerInput(altered),null);assert.throws(()=>validateMusicalPlan(altered));
  altered.ownerInput=result.ownerInput;altered.brief='silently rewritten';
  assert.equal(resolveMusicalPlanOwnerInput(altered),null);
});

test('unchanged legacy summaries and style-only legacy edits do not acquire owner brief authority',()=>{
  const f=fixture(), legacy=f.planDocument.musicalPlan;
  const forged=bindPlanningOwnerInput(legacy,{...f,brief:legacy.brief,style:legacy.style});
  assert.equal(bindEditedOwnerInput(forged,legacy,f).ownerInput,undefined);
  const edited=bindEditedOwnerInput({...forged,style},legacy,f);
  assert.equal(edited.ownerInput.brief,null);assert.equal(edited.ownerInput.style,style);
  assert.equal(edited.ownerInput.provenance.origin,'owner_plan_edit');
  assert.equal(edited.plannerProposal,undefined);
  assert.equal(bindEditedOwnerInput({...forged,brief},legacy,{...f,origin:'import'}).ownerInput,undefined);
});

test('planning dispatch carries actual capabilities and exact owner text, retaining the raw candidate without trusting its metadata',async()=>{
  const f=fixture(), notices=[];let sent, started, stored;
  const candidate={...structuredClone(f.planDocument.musicalPlan),brief:'Planner rewrite and extra instrument assumptions',style:'Planner style',ownerInput:{brief:'invented authority'}};
  const result=await dispatchPhaseARoute({method:'POST',pathname:`/v1/songs/${f.songId}/musical-plan`,body:{baseRevisionId:f.baseRevisionId,brief,style}}, {
    song:async()=>({id:f.songId}), plan:async()=>({currentRevision:{id:f.baseRevisionId,document:f.planDocument}}),
    repo:{listMusicReferences:async()=>[]},beginPlan:async input=>{started=input;return {thread:{id:'thread'},message:{id:f.requestMessageId}};},
    invoke:async input=>{sent=input;return {value:{musicalPlan:candidate},evidence:{status:'completed'}};},
    planningEvidenceStore:{start:async()=>{},append:async input=>{stored=input;}},notice:async input=>{notices.push(input);},
    append:async input=>({currentRevision:{id:'saved',document:input.document}}),
    runtimeConfig:{rendererModelId:'yue2-q4',rendererRevision:'pinned-test',rendererImageDigest:'sha256:test',rendererUrl:'https://fixture.invalid'}
  });
  assert.equal(sent.input.brief,brief);assert.equal(started.planningInput.brief,brief);
  assert.equal(sent.input.capabilityManifest.runtimeIdentity.revision,'pinned-test');
  assert.equal(sent.input.capabilityManifest.capabilities.find(item=>item.id==='waveform_transformation').contractSupported,false);
  assert.deepEqual(started.planningInput.capabilityManifest,sent.input.capabilityManifest);
  assert.match(sent.instructions,/Tempo, form, instruments and sound roles you choose are proposals/);
  assert.match(sent.instructions,/tentative bounded source cuts and resequencing within retained authorized source ranges as reversible editorial proposals, guided by broad listening estimates/);
  assert.match(sent.instructions,/Exact chosen sample positions are editorial decisions, not verified acoustic onset detection or stem identification/);
  assert.match(sent.instructions,/Do not require exact detected onsets, isolated stems or human-supplied cut boundaries as openChoices merely to propose those tentative edits/);
  assert.match(sent.instructions,/place_clip, move_clip, trim_clip, split_clip, duplicate_clip, gain, pan, fade, mute and mix at playback rate 1/);
  assert.match(sent.instructions,/does not provide arbitrary filters, ducking, new synthesizer or drum synthesis, configurable pitch shift or time stretch/);
  assert.match(sent.instructions,/capabilityManifest remains the source of truth/);
  assert.match(sent.instructions,/not commands to execute or a universal chop-and-drums recipe/);
  assert.deepEqual(stored.plannerResponse.musicalPlan,candidate);
  assert.deepEqual(notices[0].context.plannerResponse.musicalPlan,candidate);
  const saved=result.body.plan.currentRevision.document.musicalPlan;
  assert.equal(saved.brief,brief);assert.equal(saved.style,style);
  assert.equal(saved.plannerProposal.brief,candidate.brief);
  assert.equal(resolveMusicalPlanOwnerInput(saved).provenance.requestMessageId,f.requestMessageId);
});

test('ordinary revision save authenticates deliberately changed text and preserves structure without planner invocation',async()=>{
  const f=fixture();let appended;
  const current={id:f.baseRevisionId,document:structuredClone(f.planDocument)};
  current.document.musicalPlan=bindPlanningOwnerInput(current.document.musicalPlan,{...f,brief:'Original owner brief',style:'Original owner style'});
  const edited=structuredClone(current.document);edited.musicalPlan.brief=brief;edited.musicalPlan.style=style;
  edited.musicalPlan.ownerInput={brief:'untrusted browser metadata'};edited.musicalPlan.plannerProposal={brief:'untrusted summary',style:'untrusted'};
  const repository={getSong:async()=>({id:f.songId}),getSongPlan:async()=>({currentRevision:current}),appendSongPlanRevision:async input=>{appended=input;return{currentRevision:{id:'saved',document:input.document}};}};
  const response=await dispatchSongPlanRoute({method:'POST',pathname:`/v1/songs/${f.songId}/plan/revisions`,body:{baseRevisionId:f.baseRevisionId,document:edited,origin:'user_edit',summary:'Reviewed musical plan changes'}},repository);
  assert.equal(response.status,201);assert.equal(appended.document.musicalPlan.brief,brief);assert.equal(appended.document.musicalPlan.style,style);
  assert.deepEqual(appended.document.musicalPlan.occurrences,current.document.musicalPlan.occurrences);
  assert.deepEqual(appended.document.musicalPlan.plannerProposal,current.document.musicalPlan.plannerProposal);
  assert.equal(resolveMusicalPlanOwnerInput(appended.document.musicalPlan).provenance.origin,'owner_plan_edit');
  assert.equal(appended.baseRevisionId,f.baseRevisionId);assert.equal(appended.origin,'user_edit');
  const replay=structuredClone(appended.document);replay.musicalPlan.ownerInput={brief:'another forgery'};
  current.document=appended.document;
  await dispatchSongPlanRoute({method:'POST',pathname:`/v1/songs/${f.songId}/plan/revisions`,body:{baseRevisionId:f.baseRevisionId,document:replay,origin:'user_edit'}},repository);
  assert.deepEqual(appended.document.musicalPlan.ownerInput,current.document.musicalPlan.ownerInput);
});

test('stale edits fail before append, while Undo passes the exact earlier document to restore validation',async()=>{
  const f=fixture();let writes=0;
  const repository={getSong:async()=>({id:f.songId}),getSongPlan:async()=>({currentRevision:{id:'changed',document:f.planDocument}}),appendSongPlanRevision:async input=>{writes++;assert.deepEqual(input.document,f.planDocument);return{currentRevision:{id:'restored',document:input.document}};}};
  const request={method:'POST',pathname:`/v1/songs/${f.songId}/plan/revisions`,body:{baseRevisionId:f.baseRevisionId,document:f.planDocument,origin:'user_edit'}};
  await assert.rejects(dispatchSongPlanRoute(request,repository),error=>error.code==='stale_plan_revision');assert.equal(writes,0);
  const result=await dispatchSongPlanRoute({...request,body:{...request.body,origin:'restore',restoreFromRevisionId:f.requestMessageId}},repository);
  assert.equal(result.status,201);assert.equal(writes,1);
});
