import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { validateAudioPlan, validateAudioPlanAuthority } from './audio-plan-contract.mjs';
import { validatePerformanceAudioExtent } from './performance-audio-extent.mjs';
import { validateSourceUseObligations } from './source-use-obligations.mjs';
import { effectiveSourceUseObligations } from './source-intent-contract.mjs';

export const audioPlanHash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = message => { throw new HttpError(409, 'audio_plan_state_invalid', message); };
function object(value, keys, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) fail(`${name} has unsupported fields.`);
}
function digest(value, name) { if (!/^[a-f0-9]{64}$/.test(value ?? '')) fail(`${name} requires an exact SHA-256.`); }
function integer(value, name, min = 1, max = Number.MAX_SAFE_INTEGER) { if (!Number.isSafeInteger(value) || value < min || value > max) fail(`${name} requires a bounded integer.`); }

/** Public canonical identity only. The child's complete raw result stays in its
 * durable job. This digest is consistency evidence, never admission authority. */
export function bindAudioPlanOutput(value, { childActionId = value?.childActionId } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('A step needs its observed saved audio result.');
  if (value.sourceKind !== undefined && !['source', 'generated_audio', 'estimated_stem', 'arrangement_mix', 'performed_audio', 'duration_bounded_derivative'].includes(value.sourceKind)) fail('The saved output has an unsupported source category.');
  const result = { childActionId: requireUuid(childActionId, 'output.childActionId'),
    assetId: requireUuid(value.assetId, 'output.assetId'), sha256: value.sha256,
    takeIds: (value.takeIds ?? []).map(id => requireUuid(id, 'output.takeId')),
    sampleRateHz: value.sampleRateHz, channels: value.channels, decodedSampleCount: value.decodedSampleCount,
    byteCount: value.byteCount,
    sourceKind: value.sourceKind === 'estimated_stem' || value.estimated === true ? 'estimated_stem'
      : value.sourceKind === 'performed_audio' ? 'performed_audio' : value.sourceKind === 'source' ? 'source' : value.sourceKind === 'arrangement_mix' ? 'arrangement_mix' : 'generated_audio',
    resultSha256: value.resultSha256 ?? audioPlanHash(value) };
  if (value.region) result.region = structuredClone(value.region);
  if (value.render) result.render = structuredClone(value.render);
  if (value.performance) result.performance = structuredClone(value.performance);
  if (value.reinterpretation) result.reinterpretation = structuredClone(value.reinterpretation);
  if (value.sourceDevelopment) result.sourceDevelopment = structuredClone(value.sourceDevelopment);
  if (value.performanceScope) result.performanceScope = structuredClone(value.performanceScope);
  if (value.audioExtent !== undefined) result.audioExtent = structuredClone(value.audioExtent);
  if (value.sourceAssetId) result.sourceAssetId = requireUuid(value.sourceAssetId, 'output.sourceAssetId');
  if (value.separationJobId) result.separationJobId = requireUuid(value.separationJobId, 'output.separationJobId');
  if (value.durationBoundary) result.durationBoundarySha256 = audioPlanHash(value.durationBoundary);
  else if (value.durationBoundarySha256) result.durationBoundarySha256 = value.durationBoundarySha256;
  return validateAudioPlanOutput(result);
}

export function validateAudioPlanOutput(value) {
  object(value, ['childActionId', 'assetId', 'sha256', 'takeIds', 'sampleRateHz', 'channels', 'decodedSampleCount', 'byteCount',
    'sourceKind', 'resultSha256', 'region', 'render', 'performance', 'performanceScope', 'reinterpretation', 'sourceDevelopment', 'audioExtent', 'sourceAssetId', 'separationJobId', 'durationBoundarySha256'], 'Step output');
  for (const key of ['childActionId', 'assetId']) requireUuid(value[key], `output.${key}`);
  for (const key of ['sha256', 'resultSha256']) digest(value[key], `output.${key}`);
  integer(value.sampleRateHz, 'Output sample rate', 8000, 768000); integer(value.channels, 'Output channels', 1, 32);
  integer(value.decodedSampleCount, 'Output frame count'); integer(value.byteCount, 'Output byte count');
  if (!['source', 'generated_audio', 'estimated_stem', 'arrangement_mix', 'performed_audio'].includes(value.sourceKind)) fail('Retain the real source category.');
  if (!Array.isArray(value.takeIds) || value.takeIds.length > 32 || new Set(value.takeIds.map(id => requireUuid(id, 'output.takeId'))).size !== value.takeIds.length) fail('Output Take identities must be unique and bounded.');
  if (value.sourceKind === 'generated_audio' && !value.takeIds.length) fail('Generated audio needs its exact saved Take.');
  if (value.sourceDevelopment !== undefined) {
    const proof=value.sourceDevelopment;
    object(proof,['version','nativeWireSha256','sourceUseDispatchSha256','obligationsSha256','stepSha256','nativeReceiptSha256','receiptAssetId','generationId','nativeExecutionVerified','qualification','musicalAcceptance','originalsUnchanged','separateRecording'],'Source-developed output lineage');
    if(value.sourceKind!=='generated_audio'||value.reinterpretation!==undefined||proof.version!=='source-development-output-lineage-v1'||proof.nativeExecutionVerified!==true||proof.qualification!=='experimental_unqualified'||proof.musicalAcceptance!==false||proof.originalsUnchanged!==true||proof.separateRecording!==true)fail('Retain actual source-development execution separately from musical acceptance.');
    for(const key of ['nativeWireSha256','sourceUseDispatchSha256','obligationsSha256','stepSha256','nativeReceiptSha256'])digest(proof[key],`sourceDevelopment.${key}`);
    for(const key of ['receiptAssetId','generationId'])requireUuid(proof[key],`sourceDevelopment.${key}`);
  }
  if (value.reinterpretation !== undefined) {
    const proof=value.reinterpretation;
    object(proof,['version','draftId','materialSha256','source','referenceId','sourceTranscriptionSha256','currentAbcSha256','sourceRevisionId','sourceDocumentSha256','generationViewSha256','compositionSha256','generationAbcSha256','generationRequestSha256','generationId','waveformConsumed','sourceConsumedBy','sourceTiming','exactPerformanceEnforced','maximumDurationSeconds','outputDerivation'],'Source-derived generation');
    if(value.sourceKind!=='generated_audio'||proof.version!=='source-derived-generation-v1'||proof.waveformConsumed!==false||proof.sourceConsumedBy!=='transcription'||proof.sourceTiming!=='estimated_symbolic_evidence'||proof.exactPerformanceEnforced!==false)fail('Retain the actual source-derived generation controls.');
    if(proof.maximumDurationSeconds!==null&&(!Number.isFinite(proof.maximumDurationSeconds)||proof.maximumDurationSeconds<=0||proof.maximumDurationSeconds>7200))fail('Retain the explicit owner maximum separately from the authored extent.');
    if(proof.outputDerivation!==undefined){object(proof.outputDerivation,['generationId','boundaryRequestSha256'],'Bounded derivative lineage');requireUuid(proof.outputDerivation.generationId,'Bounded generation');digest(proof.outputDerivation.boundaryRequestSha256,'Boundary request');if(value.durationBoundarySha256!==proof.outputDerivation.boundaryRequestSha256)fail('Retain the exact bounded output receipt.');}
    for(const key of ['draftId','referenceId','sourceRevisionId','generationId'])requireUuid(proof[key],`reinterpretation.${key}`);
    for(const key of ['materialSha256','sourceTranscriptionSha256','currentAbcSha256','sourceDocumentSha256','generationViewSha256','compositionSha256','generationAbcSha256','generationRequestSha256'])digest(proof[key],`reinterpretation.${key}`);
    object(proof.source,['assetId','sha256','regionId','startSample','endSample','sampleRateHz'],'Original source range');
    requireUuid(proof.source.assetId,'reinterpretation.source.assetId');if(proof.source.regionId!==null)requireUuid(proof.source.regionId,'reinterpretation.source.regionId');digest(proof.source.sha256,'Original source hash');
    integer(proof.source.startSample,'Original source start',0);integer(proof.source.endSample,'Original source end');integer(proof.source.sampleRateHz,'Original source rate',8000,768000);
    if(proof.source.endSample<=proof.source.startSample)fail('Retain a nonempty original source range.');
  }
  if (value.sourceKind === 'arrangement_mix') {
    object(value.render, ['id', 'planRevisionId', 'arrangementId', 'arrangementSha256'], 'Arrangement render');
    for (const key of ['id', 'planRevisionId', 'arrangementId']) requireUuid(value.render[key], `render.${key}`);
    digest(value.render.arrangementSha256, 'Rendered arrangement hash');
    if (value.takeIds.length) fail('An arrangement render must not fabricate a generated Take.');
  } else if (value.render !== undefined) fail('Only an actual arrangement mix can carry a render identity.');
  if (value.sourceKind === 'performed_audio') {
    object(value.performance, ['id', 'planRevisionId', 'compositionSha256', 'partId', 'profileId', 'profileSha256', 'sampleManifestSha256', 'commandsSha256', 'artifactKey', 'scoreSourceKind', 'scoreSourceSha256', 'scopedMaterialSha256'], 'Part performance');
    for (const key of ['id', 'planRevisionId']) requireUuid(value.performance[key], `performance.${key}`);
    for (const key of ['profileSha256', 'sampleManifestSha256', 'commandsSha256', 'artifactKey']) digest(value.performance[key], `performance.${key}`);
    if(value.performance.compositionSha256===null){if(value.performance.scoreSourceKind!=='scoped_material')fail('A partial performance must identify its scoped material.');digest(value.performance.scoreSourceSha256,'Scoped score hash');digest(value.performance.scopedMaterialSha256,'Scoped material hash');if(value.performance.scoreSourceSha256!==value.performance.scopedMaterialSha256)fail('The scoped score identity changed.');}
    else {digest(value.performance.compositionSha256,'Composition hash');if(value.performance.scopedMaterialSha256!==undefined||value.performance.scoreSourceSha256!==undefined)fail('A complete performance cannot carry scoped material identity.');if(value.performance.scoreSourceKind!==undefined&&value.performance.scoreSourceKind!=='composition')fail('Retain the actual complete composition source.');}
    for (const key of ['partId', 'profileId']) if (typeof value.performance[key] !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(value.performance[key])) fail('Performance must retain its exact canonical part and qualified sound profile.');
    const scope=value.performanceScope;
    object(scope,['version','partId','occurrenceId','startBeat','durationBeats','startFrame','endFrame','sampleRateHz','scopeEventsSha256','scopeVoicesSha256','scopeLyricsSha256','scopeSha256'],'Performance audition scope');
    if(scope.version!=='part-occurrence-performance-scope-v1'||scope.partId!==value.performance.partId||typeof scope.occurrenceId!=='string'||!scope.occurrenceId||scope.occurrenceId.length>192)fail('Retain the exact performed occurrence identity.');
    integer(scope.startFrame,'Performance start',0);integer(scope.endFrame,'Performance end');
    if(scope.startFrame>=scope.endFrame||scope.endFrame>value.decodedSampleCount||scope.sampleRateHz!==value.sampleRateHz)fail('The performed audition scope must fit the actual decoded recording.');
    for(const key of ['scopeEventsSha256','scopeVoicesSha256','scopeLyricsSha256','scopeSha256'])digest(scope[key],key);
    const {scopeSha256,...scopeBody}=scope;if(audioPlanHash(scopeBody)!==scopeSha256)fail('The performed audition scope changed.');
    if (value.audioExtent !== undefined) {
      // This public receipt binds the score boundary separately from PCM. The
      // saved performer/source definition is rechecked at publication/reuse.
      validatePerformanceAudioExtent({ audioExtent: value.audioExtent, endingPolicy: value.audioExtent?.endingPolicy,
        sourceRoot: { songEndFrame: scope.endFrame, performanceScope: scope }, performanceScope: scope,
        profileId: value.performance.profileId, profileSha256: value.performance.profileSha256,
        definitionSha256: value.audioExtent?.definitionSha256, sampleCount: value.decodedSampleCount });
    }
    if (value.takeIds.length) fail('A performed part must not fabricate a generated Take.');
  } else if (value.performance !== undefined || value.performanceScope !== undefined || value.audioExtent !== undefined) fail('Only performed audio can carry a performance receipt.');
  for (const key of ['sourceAssetId', 'separationJobId']) if (value[key] !== undefined) requireUuid(value[key], `output.${key}`);
  if (value.durationBoundarySha256 !== undefined) digest(value.durationBoundarySha256, 'Duration boundary hash');
  if (value.region !== undefined) {
    object(value.region, ['id', 'startSample', 'endSample', 'sampleRateHz'], 'Selected output region');
    requireUuid(value.region.id, 'output.region.id'); integer(value.region.startSample, 'Region start', 0);
    integer(value.region.endSample, 'Region end');
    if (value.region.startSample >= value.region.endSample || value.region.endSample > value.decodedSampleCount || value.region.sampleRateHz !== value.sampleRateHz) fail('The exact selected interval must fit the decoded source.');
  }
  return structuredClone(value);
}

/** An explicit owner choice changes only future performer sound bindings.
 * The generated candidate and original descriptor remain separate identities;
 * this receipt is consistency evidence, not authority to publish itself. */
export function validateAudioPlanSoundSelection(value) {
  object(value, ['version', 'planId', 'parentActionId', 'songId', 'authoritySha256', 'baseRevisionId',
    'sourceDocumentSha256', 'originalSoundSource', 'scopeStepIds', 'candidateId', 'candidateGenerationId',
    'candidateOutput', 'candidateSource', 'authorization', 'selectionSha256'], 'Sound source selection');
  if (value.version !== 'audio-plan-sound-source-selection-v1') fail('Use the versioned exact sound source choice.');
  for (const key of ['planId', 'parentActionId', 'songId', 'baseRevisionId', 'candidateId', 'candidateGenerationId']) requireUuid(value[key], `soundSelection.${key}`);
  for (const key of ['authoritySha256', 'sourceDocumentSha256', 'selectionSha256']) digest(value[key], `soundSelection.${key}`);
  if (!same(value.planId, value.parentActionId)) fail('A sound choice must retain its exact parent Plan identity.');
  const descriptor = value.originalSoundSource;
  object(descriptor, ['kind', 'assetId', 'regionId', 'stepId'], 'Original sound descriptor');
  if (descriptor.kind === 'saved_audio') {
    requireUuid(descriptor.assetId, 'originalSoundSource.assetId');
    if (descriptor.regionId !== null) requireUuid(descriptor.regionId, 'originalSoundSource.regionId');
    if (descriptor.stepId !== null) fail('Retain the exact original saved sound descriptor.');
  } else if (descriptor.kind !== 'step_output' || descriptor.assetId !== null || descriptor.regionId !== null
    || typeof descriptor.stepId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(descriptor.stepId)) fail('Retain the exact original predecessor sound descriptor.');
  if (!Array.isArray(value.scopeStepIds) || !value.scopeStepIds.length || value.scopeStepIds.length > 128
    || new Set(value.scopeStepIds).size !== value.scopeStepIds.length
    || value.scopeStepIds.some(id => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(id))) fail('Select a bounded explicit set of dependent step identities.');
  const output = validateAudioPlanOutput(value.candidateOutput), source = value.candidateSource;
  if (output.sourceKind !== 'generated_audio'
    || !same(output.childActionId, stableUuid(`conversation-audio-action:${requireUuid(value.candidateId, 'candidateId')}`))
    || !same(value.candidateGenerationId, stableUuid(`conversation-audio-generation:${requireUuid(output.childActionId, 'childActionId')}`))) fail('The sound candidate must retain its exact generated child and generation identities.');
  object(source, ['assetId', 'sha256', 'sampleRateHz', 'sampleCount', 'startSample', 'endSample', 'takeId', 'regionId', 'sourceKind'], 'Candidate sound source');
  requireUuid(source.assetId, 'candidateSource.assetId'); requireUuid(source.takeId, 'candidateSource.takeId');
  if (source.regionId !== null) requireUuid(source.regionId, 'candidateSource.regionId');
  if (source.sourceKind !== 'generated_audio' || !same(source.assetId, output.assetId) || source.sha256 !== output.sha256
    || source.sampleRateHz !== output.sampleRateHz || source.sampleCount !== output.decodedSampleCount
    || source.startSample !== (output.region?.startSample ?? 0) || source.endSample !== (output.region?.endSample ?? output.decodedSampleCount)
    || (source.regionId ?? null)?.toLowerCase() !== (output.region?.id ?? null)?.toLowerCase()
    || !output.takeIds.some(id => same(id, source.takeId))) fail('The candidate source must be the exact saved generated output and selected interval.');
  const authorization = value.authorization;
  object(authorization, ['parentActionId', 'planSha256', 'failedStepId', 'rejectionSha256', 'candidateId', 'candidateGenerationId',
    'baseRevisionId', 'sourceDocumentSha256', 'originalSoundSource', 'scopeStepIds', 'candidateOutputSha256',
    'candidateSourceSha256', 'ownerKey', 'noticeId'], 'Sound source authorization');
  for (const key of ['parentActionId', 'candidateId', 'candidateGenerationId', 'baseRevisionId', 'noticeId']) requireUuid(authorization[key], `soundAuthorization.${key}`);
  for (const key of ['planSha256', 'rejectionSha256', 'sourceDocumentSha256', 'candidateOutputSha256', 'candidateSourceSha256']) digest(authorization[key], `soundAuthorization.${key}`);
  if (['parentActionId', 'candidateId', 'candidateGenerationId', 'baseRevisionId'].some(key => !same(authorization[key], value[key]))
    || authorization.sourceDocumentSha256 !== value.sourceDocumentSha256
    || audioPlanHash(authorization.originalSoundSource) !== audioPlanHash(descriptor)
    || audioPlanHash(authorization.scopeStepIds) !== audioPlanHash(value.scopeStepIds)
    || !value.scopeStepIds.includes(authorization.failedStepId)
    || authorization.candidateOutputSha256 !== audioPlanHash(output) || authorization.candidateSourceSha256 !== audioPlanHash(source)
    || typeof authorization.ownerKey !== 'string' || !authorization.ownerKey.trim() || authorization.ownerKey.length > 1024
    || /[\u0000-\u001f\u007f]/.test(authorization.ownerKey)) fail('The owner choice must bind this exact candidate, original sound and selected scope.');
  const { noticeId, ...tuple } = authorization;
  if (!same(noticeId, stableUuid(`audio-plan-sound-selection-authority:${audioPlanHash(tuple)}`))) fail('The sound choice needs its exact retained owner notice identity.');
  const { selectionSha256, ...body } = value;
  if (selectionSha256 !== audioPlanHash(body)) fail('The immutable sound selection receipt changed.');
  return structuredClone(value);
}

export function createPlanAudioState({ action, admission, plan, sourceUseResolution=null }) {
  const authority = validateAudioPlanAuthority(admission.authority);
  plan = validateAudioPlan(plan, { admission, sourceDocument: admission.sourceDocument, sourceUseResolution });
  if (!same(action.id, authority.actionId) || !same(action.songId, authority.songId)) fail('The Plan must belong to the admitted action.');
  return validatePlanAudioSteps({ schemaVersion: 1, planId: requireUuid(action.id, 'planId'), authority: structuredClone(authority),
    ...(admission.sourceSelection?.sourceUseObligations?{sourceUseSelection:structuredClone(admission.sourceSelection)}:{}),
    ...(sourceUseResolution?{sourceUseResolution:structuredClone(sourceUseResolution)}:{}),
    planSha256: audioPlanHash(plan), plan, stepStates: plan.steps.map(step => ({ stepId: step.id, status: 'planned', output: null, selection: null, acceptance: null })) });
}

export function validatePlanAudioSteps(value) {
  object(value, ['schemaVersion', 'planId', 'authority', 'planSha256', 'plan', 'stepStates', 'sourceUseSelection', 'sourceUseResolution'], 'Audio Plan');
  if (value.schemaVersion !== 1) fail('Audio Plan state requires schemaVersion 1.');
  requireUuid(value.planId, 'audioPlan.planId'); const authority = validateAudioPlanAuthority(value.authority);
  if(value.sourceUseSelection!==undefined){
    const obligations=validateSourceUseObligations(value.sourceUseSelection.sourceUseObligations);
    if(audioPlanHash(value.sourceUseSelection)!==authority.sourceContextSha256||obligations.requestSha256!==authority.requestSha256)
      fail('The Plan source-use obligation no longer belongs to its original owner request.');
    effectiveSourceUseObligations({base:obligations,resolution:value.sourceUseResolution,ownerText:authority.requestText});
  }
  if (!same(value.planId, authority.actionId)) fail('The Plan identity differs from its owner request.');
  const plan = validateAudioPlan(value.plan);
  if (audioPlanHash(plan) !== value.planSha256) fail('The retained typed Plan changed.');
  if (!Array.isArray(value.stepStates) || value.stepStates.length !== plan.steps.length) fail('Every planned step needs one exact state.');
  for (const [index, state] of value.stepStates.entries()) {
    const step = plan.steps[index];
    object(state, ['stepId', 'status', 'output', 'selection', 'acceptance', 'arrangementResult', 'materialResult', 'reinterpretationResult', 'soundSourceSelection', 'soundSourceSelectionHistory', 'sourceReviewSelection'], 'Step state');
    if (state.stepId !== step.id || !['planned', 'draft_saved', 'kept'].includes(state.status)) fail('Step states must retain their exact planned order and identities.');
    if (state.sourceReviewSelection !== undefined) {
      const choice = state.sourceReviewSelection;
      object(choice, ['bindingId', 'selectionSha256', 'source', 'previewAuthoritySha256', 'profileId', 'definitionSha256', 'scopeStepIds', 'originStepId'], 'Source review selection');
      requireUuid(choice.bindingId, 'sourceReviewSelection.bindingId');
      for (const key of ['selectionSha256', 'previewAuthoritySha256', 'definitionSha256']) digest(choice[key], `sourceReviewSelection.${key}`);
      const source = choice.source;
      object(source, ['assetId', 'regionId', 'takeId', 'performanceJobId', 'sha256', 'byteCount', 'sampleCount', 'sampleRateHz', 'channels', 'startSample', 'endSample', 'sourceKind'], 'Selected review source');
      requireUuid(source.assetId, 'sourceReviewSelection.source.assetId');
      for (const key of ['regionId', 'takeId', 'performanceJobId']) if (source[key] !== null) requireUuid(source[key], `sourceReviewSelection.source.${key}`);
      digest(source.sha256, 'Selected source hash');
      for (const key of ['sampleCount', 'byteCount']) integer(source[key], `Selected source ${key}`);
      integer(source.sampleRateHz, 'Selected source sample rate', 8000, 192000); integer(source.channels, 'Selected source channels', 1, 2);
      integer(source.startSample, 'Selected source start', 0); integer(source.endSample, 'Selected source end');
      if (source.endSample <= source.startSample || source.endSample > source.sampleCount
        || !['source', 'generated_audio', 'estimated_stem', 'performed_audio', 'arrangement_mix', 'duration_bounded_derivative'].includes(source.sourceKind)
        || source.sourceKind === 'generated_audio' && !source.takeId || source.sourceKind === 'performed_audio' && !source.performanceJobId
        || typeof choice.profileId !== 'string' || !/^source\.sample\.[0-9a-f-]{36}$/i.test(choice.profileId)
        || step.operation.kind !== 'perform_composed_part' || !Array.isArray(choice.scopeStepIds) || !choice.scopeStepIds.length
        || choice.scopeStepIds.length > 32 || new Set(choice.scopeStepIds).size !== choice.scopeStepIds.length
        || !choice.scopeStepIds.includes(step.id) || !choice.scopeStepIds.includes(choice.originStepId)
        || audioPlanHash(choice.scopeStepIds) !== audioPlanHash(plan.steps.filter(item => choice.scopeStepIds.includes(item.id)).map(item => item.id))) fail('The selected source review scope changed.');
      const origin = value.stepStates.find(item => item.stepId === choice.originStepId);
      const originIntent = plan.steps.find(item => item.id === choice.originStepId);
      if (!origin?.selection || !origin.output || !same(origin.materialResult?.bindingId, choice.bindingId)
        || origin.materialResult.profileId !== choice.profileId || audioPlanHash(originIntent?.operation.soundSource) !== audioPlanHash(step.operation.soundSource)) fail('A review source grant requires its explicitly selected original preview.');
      for (const id of choice.scopeStepIds) if (audioPlanHash(value.stepStates.find(item => item.stepId === id)?.sourceReviewSelection ?? null) !== audioPlanHash(choice))
        fail('Every selected step must retain the exact same source review grant.');
    }
    const soundHistory = state.soundSourceSelectionHistory ?? [];
    if (state.soundSourceSelectionHistory !== undefined && (!Array.isArray(soundHistory) || !soundHistory.length
      || soundHistory.length > 128 || state.soundSourceSelection === undefined)) fail('Retain a bounded append-only history alongside the current sound choice.');
    const soundChoices = [...soundHistory, ...(state.soundSourceSelection !== undefined ? [state.soundSourceSelection] : [])];
    if (new Set(soundChoices.map(choice => choice?.selectionSha256)).size !== soundChoices.length) fail('Each historical or current sound choice must have its own immutable receipt.');
    for (const receipt of soundChoices) {
      const choice = validateAudioPlanSoundSelection(receipt);
      if (step.operation.kind !== 'perform_composed_part' || !same(choice.planId, value.planId)
        || !same(choice.songId, authority.songId) || choice.authoritySha256 !== authority.authoritySha256
        || choice.authorization.planSha256 !== value.planSha256
        || audioPlanHash(choice.originalSoundSource) !== audioPlanHash(step.operation.soundSource)
        || !choice.scopeStepIds.includes(step.id)
        || audioPlanHash(choice.scopeStepIds) !== audioPlanHash(plan.steps.filter(item => choice.scopeStepIds.includes(item.id)).map(item => item.id))) fail('The sound choice must retain the exact original Plan and selected dependent scope.');
      for (const id of choice.scopeStepIds) {
        const target = value.stepStates.find(item => item.stepId === id), intent = plan.steps.find(item => item.id === id);
        const retainedChoices = [...(Array.isArray(target?.soundSourceSelectionHistory) ? target.soundSourceSelectionHistory : []), target?.soundSourceSelection];
        if (intent?.operation.kind !== 'perform_composed_part'
          || audioPlanHash(intent.operation.soundSource) !== audioPlanHash(choice.originalSoundSource)
          || !retainedChoices.some(retained => audioPlanHash(retained ?? null) === audioPlanHash(choice))) fail('Every selected dependent step must retain the same immutable sound choice in its current binding or history.');
      }
    }
    if (state.reinterpretationResult !== undefined) {
      if (step.operation.kind !== 'reinterpret_recording') fail('Only source-derived generation can carry an alternative draft result.');
      const material = state.reinterpretationResult;
      object(material, ['draftId','materialSha256','bindingSha256'], 'Reinterpretation result');
      requireUuid(material.draftId, 'reinterpretationResult.draftId');
      digest(material.materialSha256, 'reinterpretationResult.materialSha256');
      digest(material.bindingSha256, 'reinterpretationResult.bindingSha256');
    }
    if (state.materialResult !== undefined) {
      if (step.operation.kind !== 'perform_composed_part') fail('Only a composed performance can carry its published musical material.');
      const material = state.materialResult;
      object(material, ['bindingId','bindingSha256','materialSha256','compositionSha256','partId','occurrenceIds','contextSha256','profileId','profileSha256','sampleManifestSha256'], 'Musical material result');
      requireUuid(material.bindingId, 'material.bindingId');
      if (material.compositionSha256 !== null) digest(material.compositionSha256, 'material.compositionSha256');
      for (const key of ['bindingSha256','materialSha256','contextSha256','profileSha256','sampleManifestSha256']) digest(material[key], `material.${key}`);
      for (const key of ['partId','profileId']) if (typeof material[key] !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(material[key])) fail('Retain exact authored part and source performer identities.');
      if (!Array.isArray(material.occurrenceIds) || !material.occurrenceIds.length || material.occurrenceIds.length > 128 || new Set(material.occurrenceIds).size !== material.occurrenceIds.length || material.occurrenceIds.some(id => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(id))) fail('Retain the exact authored musical scope.');
      if (state.output && (state.output.performance?.partId !== material.partId || material.compositionSha256 !== null && state.output.performance?.compositionSha256 !== material.compositionSha256 || state.output.performance?.profileSha256 !== material.profileSha256 || state.output.performance?.sampleManifestSha256 !== material.sampleManifestSha256)) fail('The performed result differs from its published musical material.');
    }
    if (state.status === 'planned') {
      if (state.output !== null || state.selection !== null || state.acceptance !== null || state.arrangementResult !== undefined) fail('A planned step cannot claim saved material.');
      continue;
    }
    if (state.output !== null) {
      validateAudioPlanOutput(state.output);
      if(step.operation.kind==='source_developed_recording'&&(!state.output.sourceDevelopment||state.output.sourceDevelopment.stepSha256!==audioPlanHash(step)||state.output.sourceDevelopment.obligationsSha256!==step.operation.sourceUseObligationsSha256))fail('The source-developed output must retain its exact native receipt, operation and independent source obligations.');
      if(step.operation.kind==='reinterpret_recording' && (!state.reinterpretationResult || !same(state.output.reinterpretation?.draftId,state.reinterpretationResult.draftId) || state.output.reinterpretation?.materialSha256!==state.reinterpretationResult.materialSha256)) fail('The generated derivative must retain its exact saved alternative.');
      if (step.operation.kind === 'render_arrangement' ? state.output.sourceKind !== 'arrangement_mix'
          : step.operation.kind === 'perform_composed_part' ? state.output.sourceKind !== 'performed_audio' : !['generated_audio', 'estimated_stem'].includes(state.output.sourceKind)) fail('Retain the actual generated, estimated or rendered category of this step.');
      if (['arrange_recording', 'blocked'].includes(step.operation.kind)) fail('This operation cannot claim an audio-producing output.');
    }
    if (state.arrangementResult !== undefined) {
      if (step.operation.kind !== 'arrange_recording' || state.output !== null) fail('Only an arrangement command can carry its document result.');
      object(state.arrangementResult, ['operationsSha256', 'arrangementSha256', 'outputBinding'], 'Arrangement result');
      digest(state.arrangementResult.operationsSha256, 'Arrangement command hash'); digest(state.arrangementResult.arrangementSha256, 'Arrangement hash');
      const binding = state.arrangementResult.outputBinding;
      object(binding, ['clipIds', 'clipId', 'editorialRange', 'measuredAlignment'], 'Arrangement output binding');
      if (!Array.isArray(binding.clipIds) || !binding.clipIds.length || binding.clipIds.length > 2
          || new Set(binding.clipIds.map(id => requireUuid(id, 'arrangement.clipId'))).size !== binding.clipIds.length
          || binding.clipId !== (binding.clipIds.length === 1 ? binding.clipIds[0] : null)
          || binding.editorialRange !== true || binding.measuredAlignment !== false) fail('Arrangement output must identify the exact edited clips without a measured alignment claim.');
    }
    if (!state.output && !state.arrangementResult) fail('A completed step needs real saved audio or a published arrangement.');
    if (state.selection !== null) {
      object(state.selection, ['selectedBy', 'requestMessageId'], 'Draft selection');
      if (!state.output || !['delegated_request', 'owner_choice'].includes(state.selection.selectedBy)) fail('Selection must identify actual saved audio and its decision source.');
      requireUuid(state.selection.requestMessageId, 'selection.requestMessageId');
      if (state.selection.selectedBy === 'delegated_request' && (authority.executionPolicy !== 'delegated' || !same(state.selection.requestMessageId, authority.requestMessageId))) fail('Delegated selection must bind the original request.');
    }
    if (state.status === 'kept') {
      const acceptance = state.acceptance;
      object(acceptance, ['kind', 'publicationId', 'revisionId', 'clipId', 'actionId', 'originalChildActionId', 'assetId', 'sha256', 'noticeId', 'arrangementSha256', 'placementSha256'], 'Keep receipt');
      if (!['placed_audio', 'arrangement_mix', 'protected_performance'].includes(acceptance.kind)) fail('Keep needs its exact placement or mix acceptance.');
      for (const key of ['actionId', 'originalChildActionId', 'assetId', 'noticeId']) requireUuid(acceptance[key], `acceptance.${key}`);
      if (acceptance.kind === 'placed_audio') for (const key of ['publicationId', 'revisionId', 'clipId']) requireUuid(acceptance[key], `acceptance.${key}`);
      else if(acceptance.kind==='protected_performance'){
        for(const key of ['revisionId','clipId'])requireUuid(acceptance[key],`acceptance.${key}`);
        digest(acceptance.placementSha256,'Protected performance placement hash');
        if(state.output?.sourceKind!=='performed_audio'||!state.selection)fail('Keep protects the exact previously selected performed clip.');
      } else {
        digest(acceptance.arrangementSha256, 'Accepted arrangement hash');
        if (state.output?.sourceKind !== 'arrangement_mix' || state.output.render.arrangementSha256 !== acceptance.arrangementSha256) fail('Mix acceptance needs this actual saved arrangement render.');
      }
      digest(state.acceptance.sha256, 'Kept audio hash');
      if (!state.output || !same(state.acceptance.assetId, state.output.assetId) || state.acceptance.sha256 !== state.output.sha256
          || !same(state.acceptance.originalChildActionId, state.output.childActionId)) fail('Keep must identify this exact saved child output.');
    } else if (state.acceptance !== null) fail('A draft output is not an owner acceptance.');
    for (const dependency of step.dependsOn) {
      const prior = value.stepStates.find(item => item.stepId === dependency);
      if (!prior || prior.status === 'planned') fail('A completed step cannot skip an unfinished dependency.');
    }
    if (step.source.kind === 'step_output') {
      const source = value.stepStates.find(item => item.stepId === step.source.stepId);
      if (!source?.output || !source.selection) fail('A dependent step needs its exact selected saved predecessor output.');
    }
  }
  return structuredClone(value);
}
