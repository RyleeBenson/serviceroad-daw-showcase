import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { validateMusicalPlan } from './musical-plan.mjs';
import { selectConversationTranscription } from './conversation-source-context.mjs';
import { bindPlanningOwnerInput } from './musical-plan-owner-input.mjs';

const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = () => { throw new HttpError(409,'reinterpretation_preservation_recovery_changed','The retained original-recording preservation declaration or its source binding changed.'); };
export const SOURCE_PRESERVATION_RECOVERY_KIND = 'reinterpretation_source_preservation';

// A reviewed, one-completion semantic migration, not a general text classifier.
// This exact response explicitly preserves external original audio, disclaims
// exact notes/timing/placement, and nevertheless put that statement in the
// canonical exact-note-lock array. Unknown/conflicting declarations still fail
// ordinary validation. Never infer permission from arbitrary provider prose.
const KNOWN = Object.freeze({
  planId:'8edfe405-c9f1-54fc-8be0-272759ac8800',
  stepId:'garage_metal_ballad',
  stage:'reinterpret:garage_metal_ballad:4cff5dabd933f911:planning',
  completionSha256:'9dfae567424d5188182591b7a999868f7e80c0c634219f28cebc56930dd39603',
  referenceId:'bcc7c7ba-eea1-4831-b453-d766432b2f1f',
  assetId:'efb8a295-a14a-4a15-ad8a-4dcf8b77d51a',
  regionId:'64bb2d5c-e554-4e58-8002-d702d45e9a1c',
  sourceSha256:'aa061cae25572dfbfcd9a6a67bd25f03d1bd584daf88e9bb14b21a845968fc9a',
  role:"Musical seed only for this alternative: use the broad repeated, stepwise character tentatively suggested by the selected excerpt's unreviewed transcription, then compose a new riff and full form. No audio clip is placed and no exact source notes, timing, or isolated stem are claimed.",
  declaration:'Preserve the original selected eight-second recording unchanged. This alternative uses it only as an uncertain idea cue and does not replace or modify it.'
});
const expectedError = error => error?.status === 'blocked' && error.code === 'invalid_musical_plan'
  && error.message === 'Protected material needs an exact reviewed reference use.';
const originalMaterial = document => Object.fromEntries(['composition','arrangement','protections','compositionConstraints','musicalPlan','compositionDraftMaterial']
  .map(key => [key,document?.[key] ?? null]));

/** Pure lossless recategorization of one identified retained completion. Raw
 * provider bytes, reference snapshots and actual Song protections are untouched. */
export function compileRetainedSourcePreservation({attempt,transcription,references}) {
  if (attempt?.completionSha256 !== KNOWN.completionSha256) return null;
  const completion=attempt.completion,evidence=completion?.evidence,input=attempt.request?.input;
  if(attempt.stage!==KNOWN.stage||attempt.status!=='completed'||!attempt.attemptId
    ||attempt.requestSha256!==hash(attempt.request)||hash(completion)!==KNOWN.completionSha256
    ||evidence?.status!=='completed'||evidence.outcome!=='completed'
    ||evidence.instructions!==attempt.request.instructions||hash(evidence.input)!==hash(input)
    ||hash(input?.musicalContext?.sourceTranscription)!==hash(transcription))fail();
  const responseText=(evidence.output??[]).flatMap(item=>item.content??[]).filter(item=>item.type==='output_text').map(item=>item.text).join('');
  try { if(hash(JSON.parse(responseText))!==hash(completion.value))fail(); } catch { fail(); }
  const source=transcription?.source,reference=references?.find(item=>item.id===KNOWN.referenceId);
  if(!reference||transcription.referenceId!==KNOWN.referenceId||reference.contentHash!==transcription.referenceContentHash
    ||reference.kind!=='audio'||reference.reviewState!=='needs_review'||transcription.reviewed!==false
    ||!same(source?.assetId,KNOWN.assetId)||!same(source?.regionId,KNOWN.regionId)
    ||source.sha256!==KNOWN.sourceSha256||source.startSample!==0||source.endSample!==384000||source.sampleRateHz!==48000
    ||input.currentStep?.id!==KNOWN.stepId||input.currentStep.operation?.kind!=='reinterpret_recording')fail();
  const proposal=completion.value,raw=proposal?.musicalPlan;
  const expectedUse={referenceId:KNOWN.referenceId,role:KNOWN.role,exact:false,placements:[]};
  const expectedLock={referenceId:KNOWN.referenceId,description:KNOWN.declaration};
  if(proposal.draftLyrics!==null||raw?.lyrics?.length!==0
    ||hash(raw.referenceUses)!==hash([expectedUse])||hash(raw.protectedMaterial)!==hash([expectedLock]))fail();
  const musicalPlan=clone(raw);
  musicalPlan.referenceUses[0].role=`${KNOWN.role}\nOriginal recording preservation: ${KNOWN.declaration}`;
  musicalPlan.protectedMaterial=[];
  // The canonical exact-note/reference validator is intentionally unchanged.
  const validated=validateMusicalPlan(musicalPlan,{references});
  if(hash(validated)!==hash(musicalPlan))fail();
  const timing=input.timingIntent,operation=input.currentStep.operation;
  if(timing?.maximumDurationSeconds!=null&&validated.durationSeconds>timing.maximumDurationSeconds
    ||timing?.requestedDurationSeconds!=null&&Math.abs(validated.durationSeconds-timing.requestedDurationSeconds)>Math.max(1,timing.requestedDurationSeconds*.02)
    ||operation.tempoBpm!=null&&validated.tempoMap[0].bpm!==operation.tempoBpm
    ||operation.instrumental&&(validated.lyrics.length||validated.parts.some(part=>part.kind==='vocal')))fail();
  const receipt={version:'retained-source-preservation-normalization-v1',attemptId:attempt.attemptId,stage:attempt.stage,
    requestSha256:attempt.requestSha256,completionSha256:attempt.completionSha256,
    providerResponseSha256:hash(proposal),originalPlanSha256:hash(raw),compiledPlanSha256:hash(musicalPlan),
    referenceId:KNOWN.referenceId,referenceContentHash:reference.contentHash,source:clone(source),
    sourceInterpretationSha256:hash(transcription),originalDeclaration:clone(expectedLock),
    originalReferenceUse:clone(expectedUse),compiledReferenceUse:clone(musicalPlan.referenceUses[0]),
    disposition:'external_original_preservation_not_exact_note_lock',exactSourceNotesClaimed:false,
    originalRecordingChanged:false};
  return {musicalPlan,receipt};
}

function retainedInputs(record,stepId) {
  const step=record.plan?.steps.find(item=>item.id===stepId),saved=record.steps?.[stepId],music=saved?.music;
  if(record.id!==KNOWN.planId||stepId!==KNOWN.stepId||step?.operation.kind!=='reinterpret_recording'
    ||!music?.sourceContext||!music.admissionReferences||!music.attempts?.[KNOWN.stage])fail();
  const transcription=music.sourceContext.transcription;
  const verified=selectConversationTranscription({references:music.admissionReferences,audioContext:music.sourceContext.audioContext,
    sourceAssetId:KNOWN.assetId,sourceRegionId:KNOWN.regionId,contextReferenceId:KNOWN.referenceId});
  if(hash(verified)!==hash(transcription))fail();
  const compiled=compileRetainedSourcePreservation({attempt:music.attempts[KNOWN.stage],transcription,references:music.admissionReferences});
  if(!compiled)fail();
  return {step,saved,music,compiled};
}

/** Read-only eligibility. This never calls a provider or adopts a checkpoint. */
export function inspectSourcePreservationRecovery(record) {
  if(!expectedError(record.error)||record.phase!=='generating_step'||record.activeStepId!==KNOWN.stepId
    ||record.pendingPublication||record.pendingKeep||record.musicalRecoveries?.some(item=>item.proof?.kind===SOURCE_PRESERVATION_RECOVERY_KIND))return null;
  try{
    const {step,saved,music,compiled}=retainedInputs(record,record.activeStepId);
    if(music.stage!=='writing_reinterpretation'||music.sourcePreparation?.status!=='ready'||music.preparedMaterial
      ||music.pendingPublication||saved.reinterpretationResult||saved.action||saved.output
      ||Object.keys(music.attempts).length!==1)return null;
    const revision=record.checkpoint?.plan?.currentRevision??record.immutable.baseRevision;
    const sourceDocument=record.immutable.baseRevision.document;
    if(hash(originalMaterial(revision.document))!==hash(originalMaterial(sourceDocument)))return null;
    return {version:'audio-plan-source-preservation-recovery-v1',kind:SOURCE_PRESERVATION_RECOVERY_KIND,
      recordSha256:hash(record),planId:record.id,planSha256:record.planSha256,actionSha256:record.actionSha256,
      stepId:step.id,stepSha256:hash(step),baseRevisionId:revision.id,sourceDocumentSha256:hash(revision.document),
      originalMaterialSha256:hash(originalMaterial(sourceDocument)),sourceContextSha256:hash(music.sourceContext),
      admissionReferencesSha256:hash(music.admissionReferences),attemptSha256:hash(music.attempts[KNOWN.stage]),
      receipt:compiled.receipt,receiptSha256:hash(compiled.receipt),providerDispatchAllowed:false,
      completedPlanningWillNotRepeat:true,sourceInterpretationWillNotRepeat:true};
  }catch{return null;}
}

/** Validate the receipt again on every later store read, without assuming the
 * parent is still blocked or its checkpoint has not advanced after publication. */
export function assertSourcePreservationRecovery(record,entry) {
  const proof=entry?.proof;
  if(proof?.kind!==SOURCE_PRESERVATION_RECOVERY_KIND)return;
  const {sha256,...body}=entry;
  const {step,music,compiled}=retainedInputs(record,proof.stepId);
  if(sha256!==hash(body)||entry.authorization!=='explicit_continue'||!expectedError(entry.priorError)
    ||proof.version!=='audio-plan-source-preservation-recovery-v1'||proof.planId!==record.id
    ||proof.planSha256!==record.planSha256||proof.actionSha256!==record.actionSha256||proof.stepSha256!==hash(step)
    ||proof.originalMaterialSha256!==hash(originalMaterial(record.immutable.baseRevision.document))
    ||proof.sourceContextSha256!==hash(music.sourceContext)||proof.admissionReferencesSha256!==hash(music.admissionReferences)
    ||proof.attemptSha256!==hash(music.attempts[KNOWN.stage])||proof.receiptSha256!==hash(compiled.receipt)
    ||hash(proof.receipt)!==proof.receiptSha256||proof.providerDispatchAllowed!==false
    ||proof.completedPlanningWillNotRepeat!==true||proof.sourceInterpretationWillNotRepeat!==true)fail();
  if(music.preparedMaterial){
    const prepared=music.preparedMaterial,authority=prepared.admission?.authority;
    const draft=prepared.material?.document?.compositionDraftMaterial?.alternatives?.find(item=>same(item.id,prepared.material.alternativeDraftId));
    const expected=bindPlanningOwnerInput(compiled.musicalPlan,{brief:authority?.timingIntent?.ownerText,
      style:step.operation.style,songId:record.songId,baseRevisionId:authority?.baseRevisionId,requestMessageId:authority?.requestMessageId});
    if(hash(prepared.sourcePreservationNormalization)!==proof.receiptSha256
      ||hash(draft?.sourcePlanDocument?.musicalPlan)!==hash(expected)
      ||!same(authority?.baseRevisionId,proof.baseRevisionId)||authority?.baseDocumentSha256!==proof.sourceDocumentSha256
      ||hash(originalMaterial(prepared.admission.sourceDocument))!==proof.originalMaterialSha256)fail();
  }
}
