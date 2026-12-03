import test from 'node:test';
import assert from 'node:assert/strict';
import { reinterpretationFixture } from './reinterpretation-connected-fixture.mjs';
import { prepareAudioPlanReinterpretationMaterial } from '../src/audio-plan-reinterpretation-material.mjs';
import { compileAudioPlanReinterpretationPublication } from '../src/audio-plan-reinterpretation-publication.mjs';
import { selectReinterpretationDraft, assertAdditiveReinterpretationDraft } from '../src/composition-reinterpretation-draft.mjs';
import { assertDelegatedCompositionPublicationInTransaction } from '../src/delegated-composition-publication.mjs';
import { assertSongPlanProductionArchiveInTransaction } from '../src/song-plan-repository.mjs';
import { dispatchSongPlanRoute } from '../src/song-plan-api.mjs';
import { compileCoproducerProposal } from '../src/coproducer.mjs';
import { validateStoredCompositionProposal } from '../src/composition-proposal-integrity.mjs';
import { createProductionBinding, productionOwnerBriefHash, validateProductionDecision } from '../src/production-decision.mjs';
import { materializeProductionStageOperation, finalizeProductionStages, productionAdvisoryLines } from '../src/production-compiler.mjs';
import { operation } from './fixtures/production-fixture.mjs';
import { buildSongRootDependencies } from '../src/song-root-dependencies.mjs';
import { validateSongPlanDocument } from '../src/song-plan.mjs';
import { stableUuid as id, sha256Hex, stableJson } from '../src/domain.mjs';
const clone = structuredClone, hash = value => sha256Hex(stableJson(value));
async function fixture({ withAlternative = false, pending = false } = {}) {
  const f = reinterpretationFixture();
  const initial = withAlternative ? await prepareAudioPlanReinterpretationMaterial(f) : null;
  const document = clone(initial?.material.document ?? f.revision.document);
  document.rootDependencies = buildSongRootDependencies({ document, authorities: [{target:{kind:'part',id:'lead'},mode:'score_authoritative',bounds:null}],
    dependencies:[{id:'existing-graph',kind:'processing_graph',scope:{kind:'song',id:null},state:'pinned',identity:{id:'existing-graph',version:'1',sha256:'a'.repeat(64)},requires:[],reason:null}] });
  const source = {songId:f.parentAction.songId,baseRevisionId:f.revision.id,document,references:[]}, binding = createProductionBinding(source);
  const decision = {schemaVersion:1,binding,intent:{ownerBriefReference:productionOwnerBriefHash(document),requestedOutcome:'Raise the answer note.',hardRequirements:[],softGoals:[]},materials:[],relationships:[],alternatives:[],openIssues:[],
    operations:[operation('edit_composition',{compositionTargets:['answer:entry'],requiredCapabilities:['canonical_composition'],parameters:{schemaVersion:2,baseRevisionId:source.baseRevisionId,planHash:binding.planHash,compositionHash:binding.compositionHash,commands:[{type:'edit_rational_composition',occurrenceId:'answer',partId:'lead',allowedChanges:['pitch'],changes:[{eventId:'answer:entry',midi:49}]}]}})]};
  let currentDocument;
  if (pending) {
    currentDocument = {...clone(document),production:clone(decision)};
    currentDocument.rootDependencies = buildSongRootDependencies({document:currentDocument,authorities:document.rootDependencies.authorities,dependencies:document.rootDependencies.dependencies.filter(value=>!value.id.startsWith('required:'))});
  } else {
    const staged = materializeProductionStageOperation({source,decision,operationId:decision.operations[0].id,stagedDocument:document});
    currentDocument = clone(finalizeProductionStages({source,decision,stagedDocument:staged.afterDocument,graphHash:'b'.repeat(64),manifestHash:'c'.repeat(64),
      outputs:[{operationId:decision.operations[0].id,kind:'edit_composition',outputHash:hash(staged.afterDocument)}]}).afterDocument);
    validateProductionDecision(currentDocument.production,{document:currentDocument,songId:source.songId,references:[]});
  }
  const revision = {id:id(`accepted-production-${withAlternative}-${pending}`),revisionNumber:3,document:validateSongPlanDocument(currentDocument)};
  f.revision = revision;
  return {f,revision,songId:source.songId,planId:id('production-preservation-plan'),initial};
}
function assertPreserved(before,after,revisionId) {
  for (const key of ['composition','arrangement','musicalPlan','compositionConstraints','performance','protections']) assert.deepEqual(after[key],before[key],key);
  assert.equal(after.production,undefined);
  assert.deepEqual(after.productionArchive,{schemaVersion:1,sourceRevisionId:revisionId,productionHash:hash(before.production),applicationHash:hash(before.production.application)});
  assert.deepEqual(productionAdvisoryLines(before.production),[],'applied typed effects contain no pending sonic advisory input');
  assert.deepEqual(after.rootDependencies.authorities,before.rootDependencies.authorities);
  assert.deepEqual(after.rootDependencies.dependencies,before.rootDependencies.dependencies);
  const {planStructureHash:beforeStructure,productionHash:beforeProduction,...beforeContent}=before.rootDependencies.contentBindings;
  const {planStructureHash:afterStructure,productionHash:afterProduction,...afterContent}=after.rootDependencies.contentBindings;
  assert.deepEqual(afterContent,beforeContent);assert.notEqual(beforeStructure,afterStructure);assert.equal(afterProduction,null);assert.equal(beforeProduction,hash(before.production));
  validateSongPlanDocument(after);
  validateProductionDecision(before.production,{document:before});
}
function archiveSql(h) { return {UniqueIdentifier:'uuid',Int:'int',Request:class { values={}; input(name,_type,value){this.values[name]=value;return this;} async query(query){
  assert.match(query,/FROM dbo.PlanRevisions pr/);assert.equal(this.values.song,h.songId);assert.equal(this.values.plan,h.planId);assert.equal(this.values.archiveRevision,h.revision.id);
  return {recordset:[{SongId:h.songId,PlanId:h.planId,PlanRevisionId:h.revision.id,VersionNumber:h.revision.revisionNumber,DocumentJson:stableJson(h.revision.document)}]};
} } }; }
const archiveCheck=(h,document)=>assertSongPlanProductionArchiveInTransaction({tx:{},Sql:archiveSql(h),songId:h.songId,currentPlan:{songPlanId:h.planId,currentRevision:h.revision},document});

test('initial alternative and parent checkpoint archive exact applied ancestor and rebind dependencies without changing music',async()=>{
  const h=await fixture(),before=hash(h.revision.document),prepared=await prepareAudioPlanReinterpretationMaterial(h.f);
  assertPreserved(h.revision.document,prepared.material.document,h.revision.id);
  assert.equal(hash(h.revision.document),before);await archiveCheck(h,prepared.material.document);
  const transition={actionId:h.f.parentAction.id,authoritySha256:h.f.admission.authority.authoritySha256,publishedRevisionId:h.revision.id,publishedDocumentSha256:before};
  const published=compileAudioPlanReinterpretationPublication({action:h.f.parentAction,admission:h.f.admission,plan:h.revision.document.audioPlan.plan,expectedRevision:h.revision,previousTransition:transition,stepId:'develop',prepared});
  assertPreserved(h.revision.document,published.document,h.revision.id);
  assertAdditiveReinterpretationDraft(h.revision.document,published.document,published.reinterpretationResult);
  await archiveCheck(h,published.document);
  assert.ok(published.document.audioPlan.stepStates[0].reinterpretationResult);
});

test('manual successor uses shared archival and private publication validation; lost acknowledgement recovers one append',async()=>{
  const h=await fixture({withAlternative:true}),selection={draftId:h.initial.material.alternativeDraftId,materialSha256:h.initial.material.alternativeMaterialSha256};
  const selected=selectReinterpretationDraft(h.revision.document,selection),composition=clone(selected.document.composition);composition.events[0].midi++;
  let current={songId:h.songId,songPlanId:h.planId,currentRevision:clone(h.revision)},writes=0;
  const repo={getSong:async()=>({id:h.songId}),getSongPlan:async()=>clone(current),appendSongPlanRevision:async(input,options)=>{
    await assertDelegatedCompositionPublicationInTransaction({tx:{},Sql:{},songId:h.songId,currentPlan:current,document:input.document,checkpoint:options.delegatedCompositionCheckpoint});
    assertPreserved(h.revision.document,input.document,h.revision.id);await archiveCheck(h,input.document);
    writes++;current={...current,currentRevision:{id:id('manual-production-edit'),document:input.document}};return clone(current);
  }};
  const request={method:'POST',pathname:`/v1/songs/${h.songId}/plan/alternatives/${selection.draftId}/edits`,body:{baseRevisionId:h.revision.id,materialSha256:selection.materialSha256,baseCompositionSha256:hash(selected.document.composition),composition}};
  assert.equal((await dispatchSongPlanRoute(request,repo)).status,201);assert.equal((await dispatchSongPlanRoute(request,repo)).body.reused,true);assert.equal(writes,1);
});

test('chat Apply replay uses the same archive and cannot rewrite accepted receipt or pinned dependencies',async()=>{
  const h=await fixture({withAlternative:true}),selection={draftId:h.initial.material.alternativeDraftId,materialSha256:h.initial.material.alternativeMaterialSha256};
  const compiled=compileCoproducerProposal({document:h.revision.document,baseRevisionId:h.revision.id,alternativeEditSelection:selection,context:{kind:'song',id:h.songId,rationalSelection:{occurrenceId:'idea',partId:'lead'}},
    response:{summary:'Raise the alternative note',rationale:'Keep the active Song.',assumptions:[],questions:[],warnings:[],operations:[{type:'edit_rational_composition',occurrenceId:'idea',partId:'lead',changes:[{eventId:'idea:entry',midi:65}]}]}});
  validateStoredCompositionProposal({...compiled,baseRevisionId:h.revision.id});assertPreserved(h.revision.document,compiled.afterDocument,h.revision.id);await archiveCheck(h,compiled.afterDocument);
  for(const change of [document=>document.productionArchive.productionHash='f'.repeat(64),document=>document.rootDependencies.dependencies.find(value=>value.id==='existing-graph').identity.sha256='f'.repeat(64)]){
    const changed=clone(compiled);change(changed.afterDocument);assert.throws(()=>validateStoredCompositionProposal({...changed,baseRevisionId:h.revision.id}));
  }
});

test('a pending unapplied production decision is retained unchanged by initial alternative append',async()=>{
  const h=await fixture({pending:true}),prepared=await prepareAudioPlanReinterpretationMaterial(h.f);
  assert.deepEqual(prepared.material.document.production,h.revision.document.production);
  assert.equal(prepared.material.document.productionArchive,undefined);
  assert.deepEqual(prepared.material.document.rootDependencies.dependencies,h.revision.document.rootDependencies.dependencies);
  validateSongPlanDocument(prepared.material.document);
});
