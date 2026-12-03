import { constants } from 'node:fs';
import { open, mkdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import {EXACT_PERFORMANCE_ENDING,PRESERVE_SOURCE_RELEASE_ENDING,derivePerformanceAudioExtent,validatePerformanceAudioExtent,validatePreparedPerformanceAudioExtent} from './performance-audio-extent.mjs';
import { performanceProfileIdentity } from './performance-catalog.mjs';
import { SOURCE_SAMPLE_PROFILE_PREFIX, sourceSampleProfileAssetId, validateSourceSampleDefinition, validateSourceSampleReviewAuthority, validateSourceSampleMapping } from './source-sample-profile.mjs';
import { readSourceSampleDefinition, materializeSourceSampleProfile } from './source-sample-profile-service.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const fail = (code, message) => { throw new HttpError(409, code, message); };
export const SOURCE_PROFILE_BINDING_VERSION = 'source-sample-performance-binding-v1';
export const isSourceSampleProfile = id => typeof id === 'string' && id.startsWith(SOURCE_SAMPLE_PROFILE_PREFIX);

/** Explicit preview authority or a current canonical scoped choice is mandatory.
 * Ordinary catalog resolution cannot turn a review profile into an automatic pass. */
export async function verifySourceSampleReviewAccess({ songId, definition, reviewAuthority = null, selectedReview = null, endingPolicy = EXACT_PERFORMANCE_ENDING, signal }, dependencies = {}) {
  if (!definition.review) {
    if (reviewAuthority || selectedReview) fail('source_review_scope_changed', 'Review authority cannot reinterpret a legacy source profile.');
    return null;
  }
  if (reviewAuthority && selectedReview) fail('source_review_scope_changed', 'Choose one exact preview or selected-source authority.');
  if (reviewAuthority) {
    const authority = validateSourceSampleReviewAuthority(reviewAuthority);
    if (stableJson(authority) !== stableJson(definition.review.authority)) fail('source_review_scope_changed', 'The listening preview has different source authority.');
    return { kind: 'preview_only', previewId: authority.previewId, authoritySha256: authority.authoritySha256 };
  }
  if (!selectedReview || Object.keys(selectedReview).some(key => !['bindingId', 'selectionSha256', 'stepId'].includes(key))
      || !digest(selectedReview.selectionSha256) || typeof selectedReview.stepId !== 'string')
    fail('source_review_choice_required', 'Preview this saved sound in the part, then explicitly choose it before using it in further parts.');
  const bindingId = requireUuid(selectedReview.bindingId, 'selectedReview.bindingId');
  const getPlan = dependencies.getSongPlan ?? (await import('./song-plan-repository.mjs')).getSongPlan;
  signal?.throwIfAborted();
  const document = (await getPlan(songId))?.currentRevision?.document;
  const binding = document?.planAudio?.materialBindings?.find(item => same(item.id, bindingId));
  const grant = binding?.reviewSelection, state = document?.audioPlan?.stepStates?.find(item => item.stepId === selectedReview.stepId);
  const receipt = state?.sourceReviewSelection, step = document?.audioPlan?.plan?.steps?.find(item => item.id === selectedReview.stepId);
  if (!grant || !receipt || !same(receipt.bindingId, bindingId) || grant.selectionSha256 !== selectedReview.selectionSha256
      || receipt.selectionSha256 !== grant.selectionSha256 || !grant.scopeStepIds?.includes(selectedReview.stepId)
      || stableJson(grant.scopeStepIds) !== stableJson(receipt.scopeStepIds)
      || grant.previewAuthoritySha256 !== definition.review.authority.authoritySha256
      || receipt.previewAuthoritySha256 !== grant.previewAuthoritySha256
      || binding.sourceProfile?.definitionSha256 !== definition.definitionSha256
      || receipt.definitionSha256 !== definition.definitionSha256 || receipt.profileId !== binding.sourceProfile.profileId
      || !same(grant.sourceAssetId, definition.source.assetId) || grant.sourceSha256 !== definition.source.sha256
      || hash(binding.sourceProfile.source) !== hash(definition.source) || hash(receipt.source) !== hash(definition.source)
      || hash(validateSourceSampleMapping(step?.operation?.sampleIntent)) !== hash(definition.mapping))
    fail('source_review_choice_changed', 'The current Song does not grant this exact reviewed source and mapping to the requested part.');
  if(endingPolicy===PRESERVE_SOURCE_RELEASE_ENDING){
    if(binding.output?.audioExtent?.endingPolicy!==PRESERVE_SOURCE_RELEASE_ENDING)fail('performance_ending_authority_required','The chosen source grant does not authorize preserving a release.');
    validatePerformanceAudioExtent({audioExtent:binding.output.audioExtent,endingPolicy,
      sourceRoot:{songEndFrame:binding.output.performanceScope?.endFrame,performanceScope:binding.output.performanceScope},performanceScope:binding.output.performanceScope,
      profileId:binding.performance?.binding?.profileId,profileSha256:binding.performance?.binding?.profileSha256,definitionSha256:definition.definitionSha256,sampleCount:binding.output.decodedSampleCount});
  }
  return { kind: 'selected_source', bindingId, selectionSha256: grant.selectionSha256,
    stepId: selectedReview.stepId, authoritySha256: grant.previewAuthoritySha256 };
}

async function fileBytes(file, maximum) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) fail('source_performer_runtime_unqualified', 'Source performers need server-owned absolute runtime paths.');
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > maximum) fail('source_performer_runtime_unqualified', 'A source-performer runtime file exceeds its bound.');
    const bytes = await handle.readFile();
    if (bytes.length !== stat.size) fail('source_performer_runtime_unqualified', 'A source-performer runtime file changed while it was read.');
    return bytes;
  } finally { await handle.close(); }
}

export const SOURCE_RESOURCE_LIMITS=Object.freeze({memoryBytes:536870912,cpuSeconds:120,maxOutputSeconds:300,maxIsolatedLanes:2});
/** Packaging pins identity only. Actual source-backed audition receipts are
 * retained separately; loading configuration never grants qualification. */
export async function readSourceSampleRuntime(catalog) {
 const runtime=catalog?.sourceSampleRuntime;
 if(!runtime||runtime.schemaVersion!==1||runtime.engineId!=='sfizz'||runtime.engineVersion!=='1.2.3'
  ||!path.isAbsolute(runtime.assetRoot??'')||!path.isAbsolute(catalog.pythonPath??''))fail('source_performer_runtime_unqualified','A pinned source-sample performer runtime has not been configured.');
 const identity=runtime.runtimeIdentity;
 if(!identity||['librarySha256','adapterSha256','compilerSha256'].some(key=>!digest(identity[key])))fail('source_performer_runtime_unqualified','The source-performer runtime identities are incomplete.');
 const [libraryBytes,adapter,compiler]=await Promise.all([fileBytes(runtime.libraryPath,64*1024*1024),fileBytes(fileURLToPath(new URL('../tools/sfizz-render.py',import.meta.url)),1024*1024),fileBytes(fileURLToPath(new URL('./part-performance-commands.mjs',import.meta.url)),1024*1024)]);
 if(sha256Hex(libraryBytes)!==identity.librarySha256||sha256Hex(adapter)!==identity.adapterSha256||sha256Hex(compiler)!==identity.compilerSha256)fail('source_performer_runtime_changed','The source-performer runtime differs from its exact installed pins.');
 return {...structuredClone(runtime),pythonPath:catalog.pythonPath,libraryBytes};
}

export async function materializeRuntimeLibrary(runtime) {
  await mkdir(runtime.assetRoot, { recursive: true, mode: 0o700 });
  const root = await realpath(runtime.assetRoot);
  if (root !== path.resolve(runtime.assetRoot)) fail('source_performer_runtime_path', 'The source-performer root must not traverse a symbolic link.');
  const file = path.join(root, `libsfizz-${runtime.runtimeIdentity.librarySha256}.so`);
  try { await writeFile(file, runtime.libraryBytes, { flag: 'wx', mode: 0o500 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (sha256Hex(await fileBytes(file, 64 * 1024 * 1024)) !== runtime.runtimeIdentity.librarySha256) fail('source_performer_runtime_changed', 'The retained source-performer library changed.');
  return file;
}

/** A profile ID can resolve only through this authenticated Song's immutable
 * source Assets. Clients cannot supply a path, SFZ program or claimed pass. */
export async function resolveSourceSamplePerformanceProfile({ songId, profileId, profileSha256 = null, catalog, expectedSnapshot = null, renderSampleRateHz, reviewAuthority = null, selectedReview = null, endingPolicy = EXACT_PERFORMANCE_ENDING, signal }, dependencies = {}) {
  songId = requireUuid(songId, 'songId');
  if (!isSourceSampleProfile(profileId)) fail('source_performer_profile_required', 'Choose a saved source-sample profile.');
  profileId=SOURCE_SAMPLE_PROFILE_PREFIX+sourceSampleProfileAssetId(profileId);
  signal?.throwIfAborted();
  const read = dependencies.readSourceSampleDefinition ?? readSourceSampleDefinition;
  const retained = await read({ songId, profileId,
    ...(expectedSnapshot ? { definitionSha256: expectedSnapshot.definitionSha256, ownerKeySha256: expectedSnapshot.ownerKeySha256 } : {}) }, dependencies);
  const definition = validateSourceSampleDefinition(retained.definition);
  if (!same(definition.songId, songId)) fail('source_performer_scope_changed', 'This sound belongs to another Song.');
  const sourceReviewAccess = await verifySourceSampleReviewAccess({ songId, definition, reviewAuthority, selectedReview, endingPolicy, signal }, dependencies);
  const runtime = await (dependencies.readSourceSampleRuntime ?? readSourceSampleRuntime)(catalog);
  const {readSourceSoundQualification}=await import('./source-sample-qualification.mjs');
  const qualification=await (dependencies.readSourceSoundQualification??readSourceSoundQualification)({songId,profileId,definition,runtime,renderSampleRateHz:renderSampleRateHz??expectedSnapshot?.renderSampleRateHz,signal},dependencies);
  runtime.qualificationSha256=qualification.sha256;runtime.receipt=qualification.receipt;
  signal?.throwIfAborted();
  const libraryPath = await materializeRuntimeLibrary(runtime);
  const materialized = await (dependencies.materializeSourceSampleProfile ?? materializeSourceSampleProfile)({
    songId, ownerKeySha256: definition.ownerKeySha256, profileId, definitionSha256: definition.definitionSha256, assetRoot: runtime.assetRoot, signal
  }, dependencies);
  if (stableJson(materialized.definition) !== stableJson(definition)
    || materialized.sampleManifestSha256 !== hash(definition.sampleManifest) || materialized.instrumentSha256 !== sha256Hex(definition.sfz)) fail('source_performer_material_changed', 'The executable source profile differs from its immutable definition.');
  for (const field of ['instrumentPath', 'sampleRoot', 'sampleManifestPath']) {
    const relative = path.relative(runtime.assetRoot, materialized[field] ?? '');
    if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) fail('source_performer_runtime_path', 'Source-profile files must remain inside their server-owned root.');
  }
  const sourceProfile = { version: SOURCE_PROFILE_BINDING_VERSION, songId, profileId, definitionSha256: definition.definitionSha256,
    ownerKeySha256: definition.ownerKeySha256, source: structuredClone(definition.source), sample: structuredClone(definition.sample),
    sourceProfileAssetId: requireUuid(retained.sourceProfileAssetId,'sourceProfileAssetId'), sourceProfileReceiptSha256: hash(definition),
    analysisAsset: structuredClone(definition.analysisAsset), constraints: structuredClone(definition.constraints),
    runtimeQualificationSha256: runtime.qualificationSha256, qualificationAssetId: requireUuid(qualification.assetId,'qualificationAssetId'), resourceLimits: SOURCE_RESOURCE_LIMITS,
    renderSampleRateHz: runtime.receipt.identity.renderSampleRateHz, sampleRatePolicy: runtime.receipt.identity.sampleRatePolicy,
    ...(definition.review ? { review: structuredClone(definition.review) } : {}) };
  if (expectedSnapshot && stableJson(sourceProfile) !== stableJson(expectedSnapshot)) fail('source_performer_profile_changed', 'The queued sound, source lineage or measured runtime changed. The original request will not be substituted.');
  const c = definition.constraints;
  const profile = { id: profileId, name: definition.review ? 'Saved sound for listening review' : c.kind === 'one_shot' ? 'Saved source hit' : 'Saved source instrument', engineId: 'sfizz', engineVersion: runtime.engineVersion,
    runtime: { libraryPath, librarySha256: runtime.runtimeIdentity.librarySha256, instrumentPath: materialized.instrumentPath,
      instrumentSha256: materialized.instrumentSha256, sampleRoot: materialized.sampleRoot, sampleManifestPath: materialized.sampleManifestPath,
      assetRoot: runtime.assetRoot, pythonPath: runtime.pythonPath },
    runtimeIdentity: { ...runtime.runtimeIdentity, instrumentSha256: materialized.instrumentSha256, sourceRuntimeQualificationSha256: runtime.qualificationSha256 },
    sampleManifestSha256: materialized.sampleManifestSha256, sampleRates: [runtime.receipt.identity.renderSampleRateHz], parameterSchema: {}, inputMidiOffset: 0,
    soundingMidiRange: c.kind === 'pitched' ? [Math.min(...c.supportedMidiNotes), Math.max(...c.supportedMidiNotes)] : null,
    ...(c.kind === 'one_shot' ? { percussionMap: c.percussionMap, percussionMidiMap: c.percussionMidiMap, percussionReleasePolicy: 'one_shot' } : {}),
    sourceProfileAssetId: requireUuid(retained.sourceProfileAssetId,'sourceProfileAssetId'), sourceProfileReceiptSha256: hash(definition),
    resourceLimits: SOURCE_RESOURCE_LIMITS,
    available: true, ownerReview: 'unreviewed', sourceSampleDefinitionSha256: definition.definitionSha256, sourceProfile,
    sourceSampleDefinition: definition, ...(sourceReviewAccess ? { sourceReviewAccess } : {}) };
  profile.profileSha256 = performanceProfileIdentity(profile);
  profile.qualification = { state: definition.review ? 'review_audition_admitted' : 'source_admitted', kind: definition.review ? 'owned_source_review_v1' : 'owned_source_sample_v1', profileSha256: profile.profileSha256,
    sampleManifestSha256: profile.sampleManifestSha256, engineVersion: profile.engineVersion, maxIsolatedLanes: runtime.receipt.maxIsolatedLanes,
    sourceDefinitionSha256: definition.definitionSha256, runtimeQualificationSha256: runtime.qualificationSha256,
    scope: definition.review ? (c.kind === 'one_shot' ? 'Exact source bytes and full captured hit playback on the native engine. The recorded ending, source isolation, acoustic alignment and artist acceptance remain unverified.' : 'Exact source bytes and native execution only. Pitch mapping is an unconfirmed hypothesis; this listening preview does not verify stability, isolation, acoustic alignment or artist acceptance.') : 'Verified owned source and bounded mapping on a measured engine. Source isolation, acoustic attack alignment and musical quality remain unreviewed.' };
  if (profileSha256 !== null && profile.profileSha256 !== profileSha256) fail('source_performer_profile_changed', 'The saved source instrument identity changed. No different sound was selected.');
  return profile;
}

/** Rehydrate the same content-addressed bytes after worker restart. Only a
 * queued job executes; finished/failed receipt recovery never calls this. */
export async function resolveQueuedSourceSamplePerformance({ claim, catalog, signal }, dependencies = {}) {
  if (hash(claim.job) !== claim.manifest.jobSha256 || stableJson(claim.job.sourceRoot) !== stableJson(claim.manifest.sourceRoot)) fail('performance_manifest_mismatch', 'The queued performance no longer matches its durable input.');
  const outputEndFrame=validatePreparedPerformanceAudioExtent(claim);
  const scope=claim.manifest.performanceScope,rootScope=claim.job.sourceRoot.performanceScope;
  if(scope!==undefined||rootScope!==undefined){
    const {scopeSha256,...unsigned}=scope??{},schedule=claim.job.schedule;
    const {commandsSha256,...unsignedSchedule}=schedule;
    if(scope?.version!=='part-occurrence-performance-scope-v1'||scopeSha256!==hash(unsigned)||stableJson(scope)!==stableJson(rootScope)
      ||scope.partId!==claim.manifest.partId||scope.partId!==schedule.partId||scope.sampleRateHz!==schedule.sampleRateHz
      ||!Number.isSafeInteger(scope.startFrame)||scope.startFrame<0||!Number.isSafeInteger(scope.endFrame)||scope.endFrame<=scope.startFrame
      ||scope.endFrame!==claim.job.sourceRoot.songEndFrame||outputEndFrame!==schedule.outputFrames
      ||['scopeEventsSha256','scopeVoicesSha256','scopeLyricsSha256'].some(key=>!digest(scope[key]))
      ||commandsSha256!==hash(unsignedSchedule)||commandsSha256!==claim.manifest.commandsSha256
      ||!Array.isArray(schedule.lanes)||schedule.lanes.some(lane=>!Array.isArray(lane.events)||lane.events.some(event=>!Number.isSafeInteger(event.frame)||event.frame<scope.startFrame||event.frame>scope.endFrame))
      ||(claim.manifest.sourceTiming&&claim.manifest.sourceTiming.occurrenceId!==scope.occurrenceId))fail('performance_scope_changed','The queued performance differs from its exact saved part occurrence.');
  }
  const expectedSnapshot = claim.manifest.sourceSampleProfile;
  if (!expectedSnapshot || expectedSnapshot.version !== SOURCE_PROFILE_BINDING_VERSION || expectedSnapshot.profileId !== claim.manifest.profileId
    || !same(expectedSnapshot.songId, claim.manifest.sourceRoot.songId)) fail('source_performer_scope_changed', 'The queued source instrument is missing its exact Song-bound snapshot.');
  if (expectedSnapshot.review) {
    const preview = claim.manifest.reviewPreview, selected = claim.manifest.selectedSourceReview;
    if (Boolean(preview) === Boolean(selected)) fail('source_review_scope_changed', 'A queued reviewed source requires one exact preview or chosen-source grant.');
    if (preview && (preview.profileId !== claim.manifest.profileId || preview.definitionSha256 !== expectedSnapshot.definitionSha256
        || stableJson(validateSourceSampleReviewAuthority(preview.authority)) !== stableJson(expectedSnapshot.review.authority)))
      fail('source_review_scope_changed', 'The queued preview differs from its retained source hypothesis and request.');
    if (preview) requireUuid(preview.materialBindingId, 'reviewPreview.materialBindingId');
  } else if (claim.manifest.reviewPreview || claim.manifest.selectedSourceReview)
    fail('source_review_scope_changed', 'A queued review cannot substitute a legacy profile.');
  const profile = await resolveSourceSamplePerformanceProfile({ songId: claim.manifest.sourceRoot.songId, profileId: claim.manifest.profileId,
    profileSha256: claim.manifest.profileSha256, expectedSnapshot, renderSampleRateHz:claim.job.schedule.sampleRateHz, catalog, signal, endingPolicy:claim.manifest.endingPolicy,
    ...(claim.manifest.reviewPreview ? { reviewAuthority: claim.manifest.reviewPreview.authority } : {}),
    ...(claim.manifest.selectedSourceReview ? { selectedReview: claim.manifest.selectedSourceReview } : {}) }, dependencies);
  const derivedExtent=derivePerformanceAudioExtent({endingPolicy:claim.manifest.endingPolicy,sourceRoot:claim.manifest.sourceRoot,performanceScope:claim.manifest.performanceScope,schedule:claim.job.schedule,profile});
  if(stableJson(derivedExtent)!==stableJson(claim.manifest.audioExtent??null))fail('performance_audio_extent_changed','The queued release no longer matches the minimum exact source extent.');
  for (const key of ['libraryPath', 'librarySha256', 'instrumentPath', 'instrumentSha256', 'sampleRoot', 'sampleManifestPath']) {
    if (claim.job[key] !== profile.runtime[key]) fail('source_performer_runtime_changed', 'The queued executable source profile changed.');
  }
  if(stableJson(claim.job.sourceResourceLimits)!==stableJson(SOURCE_RESOURCE_LIMITS))fail('source_performer_resource_changed','Queued source resource bounds changed.');
  if (claim.job.sampleManifestSha256 !== profile.sampleManifestSha256 || stableJson(claim.manifest.runtimeIdentity) !== stableJson(profile.runtimeIdentity)) fail('source_performer_runtime_changed', 'The queued source profile or runtime identity changed.');
  return { profile, runtime: { pythonPath: profile.runtime.pythonPath, assetRoot: profile.runtime.assetRoot } };
}
