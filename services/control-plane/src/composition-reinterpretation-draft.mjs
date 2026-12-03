import { assertSemanticPrimarySelection } from './audio-plan-source-listening.mjs';
import { supersedeAppliedProduction } from './production-archive.mjs';
import { rebindSongRootDependencies } from './song-root-dependencies.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { validateReinterpretationAuthority } from './audio-plan-reinterpretation-authority.mjs';
import { validateDelegatedPlanningReceipt } from './composition-authority.mjs';
import { validateMusicalPlan, referenceSetHash } from './musical-plan.mjs';
import { assembleCompositionV3, validateCompositionUnitV3, validateCompositionV3, unitFromComposition } from './composition-v3.mjs';
import { validateUnitSourceLocks } from './composition-unit-source-locks.mjs';
import { selectConversationTranscription } from './conversation-source-context.mjs';

export const REINTERPRETATION_DRAFT_VERSION = 'source-derived-canonical-alternative-v1';
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = message => { throw new HttpError(409,'reinterpretation_draft_invalid',message); };
const keys = (value,allowed) => { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key=>!allowed.includes(key)) || allowed.some(key=>!Object.hasOwn(value,key))) fail('The alternative draft has missing or unknown fields.'); };
export function reinterpretationSourceBinding(transcription) {
  return {source:clone(transcription.source),referenceId:transcription.referenceId,referenceContentHash:transcription.referenceContentHash,currentAbcSha256:transcription.currentAbcSha256,recordHash:transcription.recordHash,selectionHash:transcription.selectionHash};
}
export function validateReinterpretationDraft(entry, {alternatives=[]}={}) {
  if (entry?.version==='source-derived-canonical-alternative-edit-v1') return validateEditedReinterpretationDraft(entry,alternatives);
  keys(entry,['version','state','id','runId','title','sourcePlanRevisionId','sourceDocumentSha256','draftAuthority','planningReceipt','sourceStep','sourceTranscription','sourceAudioContext','sourceReferences','admittedReferences','derivedReferenceReceipts','sourcePlanDocument','units','composition','coverage','authoringReceipts','materialSha256',...(entry.sourceStep?.operation?.semanticSourceUses?.length?['semanticSourceListening','sourceListeningSelection']:[])]);
  if (entry.version !== REINTERPRETATION_DRAFT_VERSION || entry.state !== 'alternative') fail('Only the versioned complete alternative is accepted here.');
  for (const key of ['id','runId','sourcePlanRevisionId']) requireUuid(entry[key],key);
  if (typeof entry.title !== 'string' || !entry.title.trim() || entry.title.length > 160) fail('Retain a bounded alternative title.');
  const authority = validateReinterpretationAuthority(entry.draftAuthority);
  if (!same(entry.id,authority.actionId) || !same(entry.runId,authority.actionId) || !same(entry.sourcePlanRevisionId,authority.baseRevisionId) || entry.sourceDocumentSha256 !== authority.baseDocumentSha256 || !Array.isArray(entry.sourceReferences) || entry.sourceReferences.length > 128 || referenceSetHash(entry.admittedReferences) !== authority.referenceSetSha256) fail('The alternative lost its exact source action, revision or reference set.');
  validateDelegatedPlanningReceipt(entry.planningReceipt);
  if(!entry.sourceStep||entry.sourceStep.id!==authority.parentAudioPlan.stepId||entry.sourceStep.operation?.kind!=='reinterpret_recording'||hash(entry.sourceStep)!==authority.parentAudioPlan.stepSha256)fail('The saved alternative lost its exact original step purpose, dependencies or operation scope.');
  if (!Array.isArray(entry.admittedReferences) || !Array.isArray(entry.derivedReferenceReceipts)) fail('Retain admitted and derived lyric references separately.');
  const expectedRefs=[...entry.admittedReferences,...entry.derivedReferenceReceipts.map(r=>({id:r.referenceId,contentHash:r.contentHash}))].sort((a,b)=>a.id.localeCompare(b.id));
  if (new Set(expectedRefs.map(r=>r.id)).size!==expectedRefs.length || stableJson(expectedRefs)!==stableJson(entry.sourceReferences.map(r=>({id:r.id,contentHash:r.contentHash})).sort((a,b)=>a.id.localeCompare(b.id)))) fail('The complete reference set changed.');
  for (const receipt of entry.derivedReferenceReceipts) {
    const reference=entry.sourceReferences.find(r=>same(r.id,receipt.referenceId));
    if (!reference || reference.provenance?.authoritySha256!==authority.authoritySha256 || !same(reference.provenance?.requestMessageId,authority.requestMessageId) || !same(receipt.sourceRequestMessageId,authority.requestMessageId) || reference.origin!==receipt.origin || (reference.provenance.planningReceipt?.responseSha256??null)!==receipt.planningResponseSha256 || reference.kind!=='lyrics') fail('A derived lyric source lost its original request binding.');
  }

  const source = entry.sourceTranscription?.source;
  const transcription = selectConversationTranscription({references:entry.sourceReferences,audioContext:entry.sourceAudioContext,sourceAssetId:source?.assetId,sourceRegionId:source?.regionId,contextReferenceId:entry.sourceTranscription?.referenceId});
  if (stableJson(transcription) !== stableJson(entry.sourceTranscription) || hash(reinterpretationSourceBinding(transcription)) !== authority.sourceSelectionSha256 || !same(entry.sourceAudioContext.songId,authority.songId)) fail('The selected original recording or corrected source interpretation changed.');
  if(entry.sourceStep.operation.semanticSourceUses?.length)assertSemanticPrimarySelection({step:entry.sourceStep,transcription,semanticSourceListening:entry.semanticSourceListening,sourceListeningSelection:entry.sourceListeningSelection,references:entry.sourceReferences});
  const expectedKeys=['schemaVersion','notes','sectionDefinitions','sectionInstances','musicalPlan'];
  keys(entry.sourcePlanDocument,expectedKeys);
  if (entry.sourcePlanDocument.schemaVersion !== 2 || entry.sourcePlanDocument.notes !== '' || entry.sourcePlanDocument.sectionDefinitions.length || entry.sourcePlanDocument.sectionInstances.length) fail('An alternative Plan cannot carry unrelated active Song state.');
  const plan = validateMusicalPlan(entry.sourcePlanDocument.musicalPlan,{references:entry.sourceReferences});
  if (!Array.isArray(entry.units) || entry.units.length !== plan.occurrences.length || entry.units.length > 128 || new Set(entry.units.map(unit=>unit.occurrenceId)).size !== entry.units.length) fail('Retain each complete alternative occurrence exactly once.');
  for (const [index,unit] of entry.units.entries()) {
    if (unit.occurrenceId !== plan.occurrences[index].id) fail('Alternative units must retain exact chronological order.');
    const checked = validateCompositionUnitV3(unit,{planDocument:entry.sourcePlanDocument,planRevisionId:authority.baseRevisionId,planSha256:hash(entry.sourcePlanDocument),runId:authority.actionId,occurrenceId:unit.occurrenceId});
    validateUnitSourceLocks(checked,plan,entry.sourceReferences,plan.occurrences[index]);
    if (stableJson(checked) !== stableJson(unit)) fail('Retain exact validated canonical units.');
  }
  const expected = assembleCompositionV3({planDocument:entry.sourcePlanDocument,planRevisionId:authority.baseRevisionId,planSha256:hash(entry.sourcePlanDocument),runId:authority.actionId,referenceSetSha256:authority.referenceSetSha256,units:entry.units,draftAuthority:authority,planningReceipt:entry.planningReceipt,title:entry.title,reviewState:entry.composition.reviewState});
  validateCompositionV3(entry.composition);
  if (stableJson(entry.composition) !== stableJson(expected)) fail('The alternative score differs from its full retained units.');
  const coverage = {complete:true,assembly:'all_required_units',authored:plan.occurrences.map(occurrence=>({occurrenceId:occurrence.id,partIds:[...new Set(entry.units.find(unit=>unit.occurrenceId===occurrence.id).events.map(event=>event.partId))].sort()})),missing:[]};
  if (stableJson(entry.coverage) !== stableJson(coverage)) fail('The alternative cannot hide missing written scope.');
  if (!Array.isArray(entry.authoringReceipts) || entry.authoringReceipts.length !== entry.units.length + 2 || new Set(entry.authoringReceipts.map(receipt=>receipt.stage)).size !== entry.authoringReceipts.length) fail('Retain planning, palette and each exact unit authoring receipt.');
  for (const receipt of entry.authoringReceipts) {
    keys(receipt,['stage','attemptId','requestSha256','responseSha256','completionSha256']); requireUuid(receipt.attemptId,'attemptId');
    if (typeof receipt.stage !== 'string' || !receipt.stage || receipt.stage.length > 256 || ['requestSha256','responseSha256','completionSha256'].some(key=>!/^[a-f0-9]{64}$/.test(receipt[key]??''))) fail('The exact completed authoring receipt is required.');
  }
  const {materialSha256,...body}=entry;
  if (materialSha256 !== hash(body)) fail('The alternative material bytes changed.');
  return clone(entry);
}
export function appendReinterpretationDraft(document,entry) {
  const prior=document.compositionDraftMaterial;
  entry=validateReinterpretationDraft(entry,{alternatives:prior?.alternatives??[]});
  if (prior && ![1,2].includes(prior.schemaVersion)) fail('Unknown retained draft storage.');
  const alternatives=prior?.alternatives??[], duplicate=alternatives.find(item=>same(item.id,entry.id));
  if (duplicate && stableJson(duplicate)!==stableJson(entry)) fail('This request already retained different alternative material.');
  if ((prior?.entries??[]).some(item=>same(item.id,entry.id))) fail('An alternative cannot reinterpret a legacy partial entry.');
  if (alternatives.length+(prior?.entries?.length??0)+(duplicate?0:1)>32) fail('Retained draft storage is full; no older music was removed.');
  const after={...clone(document),compositionDraftMaterial:{schemaVersion:2,entries:clone(prior?.entries??[]),alternatives:duplicate?clone(alternatives):[...clone(alternatives),entry]}};
  // The completed effects remain in the active score/arrangement. The applied
  // production receipt binds its immutable prior root, not this expanded one.
  // Reuse ordinary edit archival rather than rewriting historical receipt hashes.
  supersedeAppliedProduction(document,after,{baseRevisionId:entry.editSource?.baseRevisionId??entry.draftAuthority.baseRevisionId});
  if(document.rootDependencies)after.rootDependencies=rebindSongRootDependencies(document,after);
  return after;
}
export function assertAdditiveReinterpretationDraft(before,after,{draftId,materialSha256}) {
  const entry=after.compositionDraftMaterial?.alternatives?.find(item=>same(item.id,draftId));
  if (!entry || entry.materialSha256!==materialSha256) fail('The exact selected alternative is absent.');
  const expected=appendReinterpretationDraft(before,entry);
  // Parent execution progress is separately admitted by the Audio Plan writer.
  // Its derived root hash must still be exact; only that admitted member is copied.
  if(after.audioPlan!==undefined)expected.audioPlan=clone(after.audioPlan);else delete expected.audioPlan;
  if(before.rootDependencies)expected.rootDependencies=rebindSongRootDependencies(before,expected);
  const musical=value=>{const copy=clone(value);delete copy.audioPlan;return copy;};
  if (stableJson(musical(expected))!==stableJson(musical(after))) fail('Saving an alternative changed active music, recordings, protections, production or older drafts.');
  return entry;
}
export function selectReinterpretationDraft(document,{draftId,materialSha256}) {
  requireUuid(draftId,'draftId');
  const entry=document.compositionDraftMaterial?.schemaVersion===2&&document.compositionDraftMaterial.alternatives.find(item=>same(item.id,draftId));
  if (!entry || entry.materialSha256!==materialSha256) fail('Select the exact saved alternative and content hash.');
  validateReinterpretationDraft(entry,{alternatives:document.compositionDraftMaterial.alternatives});
  return {draft:clone(entry),draftId:entry.id,materialSha256:entry.materialSha256,document:{...clone(entry.sourcePlanDocument),composition:clone(entry.composition)},sourceTranscription:clone(entry.sourceTranscription),sourceReferences:clone(entry.sourceReferences),sourceBinding:{sourceRevisionId:entry.sourcePlanRevisionId,sourceDocumentSha256:entry.sourceDocumentSha256,authoritySha256:entry.draftAuthority.authoritySha256,sourceTranscriptionSha256:hash(entry.sourceTranscription)},draftAuthority:clone(entry.draftAuthority),planningReceipt:clone(entry.planningReceipt)};
}

function canonicalEditedUnits(composition,entry) {
  return composition.occurrences.map(occurrence=>validateCompositionUnitV3(unitFromComposition(composition,occurrence),{planDocument:entry.sourcePlanDocument,planRevisionId:entry.sourcePlanRevisionId,planSha256:hash(entry.sourcePlanDocument),runId:entry.runId,occurrenceId:occurrence.id}));
}

/** Owner edits create a sibling successor. Original composer receipts describe
 * original authoring only; editSource distinguishes the explicit editor save. */
export function createEditedReinterpretationDraft({document,draftId,materialSha256,baseRevisionId,baseCompositionSha256,composition}) {
  requireUuid(baseRevisionId,'baseRevisionId');
  const selected=selectReinterpretationDraft(document,{draftId,materialSha256}),base=selected.draft;
  if (hash(base.composition)!==baseCompositionSha256) fail('The selected alternative changed before editing.');
  validateCompositionV3(composition);
  const fixed=value=>{const result=clone(value);for(const key of ['voices','events','harmony','motifPlacements','transitions','grooveMap','ending','reviewState','rehearsal'])delete result[key];return result;};
  if (stableJson(fixed(composition))!==stableJson(fixed(base.composition))) fail('An alternative note edit cannot replace its source Plan, provenance, roster, clock or supplied lyrics.');
  if (hash(composition)===baseCompositionSha256) fail('The alternative edit does not change the saved score.');
  const editSource={draftId:base.id,materialSha256:base.materialSha256,baseCompositionSha256,submittedCompositionSha256:hash(composition),baseRevisionId:requireUuid(baseRevisionId,'baseRevisionId')};
  const units=canonicalEditedUnits(composition,base);
  const body={...clone(base),version:'source-derived-canonical-alternative-edit-v1',id:stableUuid(`reinterpretation-edit:v1:${editSource.baseRevisionId}:${base.id}:${base.materialSha256}:${editSource.submittedCompositionSha256}`),composition:clone(composition),units,coverage:{complete:true,assembly:'all_required_units',authored:units.map(unit=>({occurrenceId:unit.occurrenceId,partIds:[...new Set(unit.events.map(event=>event.partId))].sort()})),missing:[]},editSource};
  delete body.materialSha256;
  return validateEditedReinterpretationDraft({...body,materialSha256:hash(body)},document.compositionDraftMaterial.alternatives);
}
function validateEditedReinterpretationDraft(entry,alternatives) {
  const parent=alternatives.find(item=>same(item.id,entry.editSource?.draftId));
  if (!parent || same(parent.id,entry.id) || parent.materialSha256!==entry.editSource?.materialSha256) fail('The edited alternative requires its unchanged saved predecessor.');
  // Only predecessors may be resolved; a cycle or forward reference is invalid.
  const position=alternatives.indexOf(parent);
  validateReinterpretationDraft(parent,{alternatives:alternatives.slice(0,position)});
  keys(entry.editSource,['draftId','materialSha256','baseCompositionSha256','submittedCompositionSha256','baseRevisionId']);
  const proof=entry.editSource;requireUuid(proof.baseRevisionId,'edit revision');
  if (proof.baseCompositionSha256!==hash(parent.composition) || proof.submittedCompositionSha256!==hash(entry.composition) || entry.id!==stableUuid(`reinterpretation-edit:v1:${requireUuid(proof.baseRevisionId,'edit revision')}:${parent.id}:${parent.materialSha256}:${proof.submittedCompositionSha256}`)) fail('The edited alternative lost its exact editor/base binding.');
  const mutable=new Set(['version','id','units','coverage','composition','materialSha256','editSource']);
  const fixed=value=>Object.fromEntries(Object.entries(value).filter(([key])=>!mutable.has(key)));
  if(stableJson(fixed(entry))!==stableJson(fixed(parent)))fail('An edit cannot change original source or authoring evidence.');
  const fixedScore=value=>{const result=clone(value);for(const key of ['voices','events','harmony','motifPlacements','transitions','grooveMap','ending','reviewState','rehearsal'])delete result[key];return result;};
  if(stableJson(fixedScore(entry.composition))!==stableJson(fixedScore(parent.composition)))fail('An edit cannot replace the source Plan or exact supplied lyrics.');
  const units=canonicalEditedUnits(entry.composition,entry);
  if(stableJson(units)!==stableJson(entry.units))fail('Edited units differ from the complete actual edited score.');
  // Replay the same full canonical/source validators, without pretending that
  // the provider authored these later owner changes.
  const replay={...clone(entry),version:REINTERPRETATION_DRAFT_VERSION,id:entry.draftAuthority.actionId};
  delete replay.editSource;delete replay.materialSha256;replay.materialSha256=hash(replay);
  validateReinterpretationDraft(replay);
  const {materialSha256,...body}=entry;if(materialSha256!==hash(body))fail('The edited alternative changed after its saved receipt.');
  return clone(entry);
}

export function materializeReinterpretationDraft(before,entry) {
  const authority=entry.draftAuthority,document=appendReinterpretationDraft(before,entry);
  const materialBody={version:'audio-plan-reinterpretation-material-v1',document,documentSha256:hash(document),alternativeDraftId:entry.id,alternativeMaterialSha256:entry.materialSha256,sourceBinding:{authoritySha256:authority.authoritySha256,baseRevisionId:authority.baseRevisionId,baseDocumentSha256:authority.baseDocumentSha256,referenceSetSha256:authority.referenceSetSha256,derivedReferenceReceipts:clone(entry.derivedReferenceReceipts)}};
  const material={...materialBody,materialSha256:hash(materialBody)};
  const bindingBody={version:'audio-plan-reinterpretation-binding-v1',planId:authority.parentAudioPlan.planId,stepId:authority.parentAudioPlan.stepId,draftId:entry.id,alternativeMaterialSha256:entry.materialSha256,sourceRevisionId:authority.baseRevisionId,sourceDocumentSha256:authority.baseDocumentSha256,sourceTranscription:reinterpretationSourceBinding(entry.sourceTranscription),compositionSha256:hash(entry.composition),materialSha256:material.materialSha256};
  return {material,binding:{...bindingBody,bindingSha256:hash(bindingBody)}};
}

