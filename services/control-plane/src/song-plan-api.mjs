import { createEditedReinterpretationDraft, appendReinterpretationDraft } from './composition-reinterpretation-draft.mjs';
import { sha256Hex } from './domain.mjs';
import { createSongPlanPublication } from './song-plan-publication.mjs';
import {ownerInputEvidence,readOwnerInputVerification} from './owner-input-evidence.mjs';
import {songPerformanceSource} from './song-performance-source.mjs';
import { HttpError, requireUuid,stableJson } from './domain.mjs';
import { validatePlanRevisionInput,validateSongPlanDocument } from './song-plan.mjs';
import {bindEditedOwnerInput} from './musical-plan-owner-input.mjs';
import {compileSongEffectiveSchedule} from './song-effective-schedule.mjs';
import {rebindSongRootDependencies} from './song-root-dependencies.mjs';
import {supersedeAppliedProduction} from './production-archive.mjs';

const routePattern = /^\/v1\/songs\/([^/]+)\/plan(?:\/(revisions|performance-source|effective-schedule))?$/;

export async function dispatchSongPlanRoute({ method, pathname, body, query={} }, repository, {ownerEvidence=ownerInputEvidence}={}) {
  const editMatch=pathname.match(/^\/v1\/songs\/([^/]+)\/plan\/alternatives\/([^/]+)\/edits$/);
  if(editMatch){
    if(method!=='POST')return null;
    const songId=requireUuid(editMatch[1],'songId'),draftId=requireUuid(editMatch[2],'draftId'),hash=value=>sha256Hex(stableJson(value));
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['baseRevisionId','materialSha256','baseCompositionSha256','composition'].includes(key)))throw new HttpError(400,'invalid_alternative_edit','Use the exact selected alternative and edited score.');
    const baseRevisionId=requireUuid(body.baseRevisionId,'baseRevisionId');
    if(!await repository.getSong(songId))throw new HttpError(404,'not_found','Song was not found.');
    const current=await repository.getSongPlan(songId);
    if(!current?.currentRevision)throw new HttpError(409,'song_plan_not_created','Create the Song Plan before editing an alternative.');
    const editSource={draftId,materialSha256:body.materialSha256,baseCompositionSha256:body.baseCompositionSha256,submittedCompositionSha256:hash(body.composition),baseRevisionId};
    const recovered=current.currentRevision.document.compositionDraftMaterial?.alternatives?.find(entry=>stableJson(entry.editSource)===stableJson(editSource));
    if(recovered)return {status:200,body:{plan:current,alternative:{draftId:recovered.id,materialSha256:recovered.materialSha256},reused:true}};
    if(current.currentRevision.id.toLowerCase()!==baseRevisionId)throw new HttpError(409,'stale_plan_revision','The Song changed before the alternative edit was saved.');
    const entry=createEditedReinterpretationDraft({document:current.currentRevision.document,draftId,baseRevisionId,materialSha256:body.materialSha256,baseCompositionSha256:body.baseCompositionSha256,composition:body.composition});
    const document=validateSongPlanDocument(appendReinterpretationDraft(current.currentRevision.document,entry));
    const publication=createSongPlanPublication({songId,operationId:entry.id,baseRevisionId,candidateManifestHash:entry.materialSha256,purpose:'reinterpretation_owner_edit'});
    const saved=await repository.appendSongPlanRevision({songId,baseRevisionId,document,origin:'user_edit',summary:'Saved an edited source-derived alternative; active music unchanged',restoreFromRevisionId:null},{publication,delegatedCompositionCheckpoint:{kind:'reinterpretation_owner_edit',baseRevisionId,documentSha256:hash(document),alternativeDraftId:entry.id,alternativeMaterialSha256:entry.materialSha256,editSource:entry.editSource}});
    if(saved?.stale)throw new HttpError(409,'stale_plan_revision','The Song changed before the alternative edit was committed.');
    if(!saved||saved.missingPlan||saved.invalidPlanAsset||saved.invalidPlanContext)throw new HttpError(409,'reinterpretation_edit_unconfirmed','The exact alternative edit has no confirmed saved revision. Check the current Song before retrying.');
    const retained=saved.currentRevision?.document?.compositionDraftMaterial?.alternatives?.find(item=>item.id===entry.id);
    if(retained?.materialSha256!==entry.materialSha256)throw new HttpError(409,'reinterpretation_edit_unconfirmed','Read back the exact saved alternative before another edit.');
    return {status:201,body:{plan:saved,alternative:{draftId:entry.id,materialSha256:entry.materialSha256}}};
  }
  const match = pathname.match(routePattern);
  if (!match) return null;
  const withOwnerProof=async value=>value?{...value,ownerInputVerification:await readOwnerInputVerification(value.songId??match[1],value.currentRevision,ownerEvidence)}:value;
  const songId = requireUuid(match[1], 'songId');
  const revisionsPath = match[2]==='revisions';
  if(['performance-source','effective-schedule'].includes(match[2])){
    if(method!=='GET')return null;
    if(!await repository.getSong(songId))throw new HttpError(404,'not_found','Song was not found.');
    const plan=await repository.getSongPlan(songId);
    if(!plan?.currentRevision)throw new HttpError(409,'song_plan_not_created','Create the Song Plan before requesting performance input.');
    const expected=requireUuid(query.revisionId,'revisionId');
    if(expected.toLowerCase()!==plan.currentRevision.id.toLowerCase())throw new HttpError(409,'stale_plan_revision','The performance input revision changed.');
    if(match[2]==='effective-schedule')return {status:200,body:{effectiveSchedule:compileSongEffectiveSchedule({songId,revision:plan.currentRevision})}};
    return {status:200,body:{performanceSource:songPerformanceSource({songId,revision:plan.currentRevision})}};
  }
  const isSongMethod = (!revisionsPath && ['GET', 'POST'].includes(method)) || (revisionsPath && method === 'POST');
  if (!isSongMethod) return null;

  if (!await repository.getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
  if (!revisionsPath && method === 'GET') {
    return { status: 200, body: { plan: await withOwnerProof(await repository.getSongPlan(songId)) } };
  }
  if (!revisionsPath && method === 'POST') {
    if (body !== undefined && (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length)) {
      throw new HttpError(400, 'invalid_request', 'Creating a Song Plan accepts no content or an empty JSON object.');
    }
    const result = await repository.createSongPlan(songId);
    if (result?.conflict) throw new HttpError(409, 'song_plan_exists', 'A Song Plan already exists for this Song.');
    if (!result) throw new HttpError(404, 'not_found', 'Song was not found.');
    return { status: 201, body: { plan: await withOwnerProof(result) } };
  }

  // Client copies may contain stale or invented authorship. Only a historical
  // restore may retain them, under the repository's exact-document check.
  const submitted = structuredClone(body);
  const currentForEdit = submitted?.origin !== 'restore' && typeof repository.getSongPlan === 'function'
    ? await repository.getSongPlan(songId) : null;
  const retainedRoot = currentForEdit?.currentRevision?.document?.rootDependencies;
  const appliedBefore=currentForEdit?.currentRevision?.document?.production;
  const copiedApplied=appliedBefore?.application&&submitted?.document?.production
    &&stableJson(submitted.document.production)===stableJson(appliedBefore);
  // Temporarily set aside only a byte-identical stored receipt while validating
  // edited musical content. After owner canonicalization, explicitly archive
  // that receipt when appropriate and run the full document validator again.
  if(copiedApplied)delete submitted.document.production;
  // Existing dependency intent comes from the stored base. The owner-input
  // canonicalizer below can change actual content, so rebuild bindings only
  // after that step rather than validating a stale client-derived hash.
  if (retainedRoot && submitted?.document) delete submitted.document.rootDependencies;
  if (submitted?.origin !== 'restore' && submitted?.document?.musicalPlan) {
    delete submitted.document.musicalPlan.ownerInput;
    delete submitted.document.musicalPlan.plannerProposal;
  }
  const input = validatePlanRevisionInput(submitted);
  if ((retainedRoot||copiedApplied) && currentForEdit.currentRevision.id.toLowerCase() !== input.baseRevisionId) {
    throw new HttpError(409, 'stale_plan_revision', 'The Song changed before these dependency-bound edits were saved.', {baseRevisionId:input.baseRevisionId,currentRevision:currentForEdit.currentRevision});
  }
  if (input.origin !== 'restore' && input.document.musicalPlan) {
    const current = currentForEdit ?? await repository.getSongPlan(songId);
    if (!current?.currentRevision) throw new HttpError(409, 'song_plan_not_created', 'Create the Song Plan explicitly before adding a revision.');
    if (current.currentRevision.id.toLowerCase() !== input.baseRevisionId.toLowerCase()) {
      throw new HttpError(409, 'stale_plan_revision', 'The Song Plan changed after this edit was based on it.', {baseRevisionId:input.baseRevisionId, currentRevision:current.currentRevision});
    }
    const previous=structuredClone(current.currentRevision.document.musicalPlan);
    if(previous?.ownerInput&&!await ownerEvidence.isAttested(songId,previous.ownerInput))delete previous.ownerInput;
    input.document.musicalPlan = bindEditedOwnerInput(input.document.musicalPlan, previous,
      {songId, baseRevisionId:input.baseRevisionId, origin:input.origin});
    const issued=input.document.musicalPlan.ownerInput;
    if(issued&&issued.contentHash!==previous?.ownerInput?.contentHash)await ownerEvidence.attest(songId,issued);
  }
  if(copiedApplied){
    input.document.production=structuredClone(appliedBefore);
    if(retainedRoot)input.document.rootDependencies=structuredClone(retainedRoot);
    const before=currentForEdit.currentRevision.document,submittedArchive=input.document.productionArchive;
    supersedeAppliedProduction(before,input.document,{baseRevisionId:input.baseRevisionId});
    if(submittedArchive!==undefined&&stableJson(submittedArchive)!==stableJson(before.productionArchive??null)
      &&stableJson(submittedArchive)!==stableJson(input.document.productionArchive??null)){
      throw new HttpError(409,'production_archive_changed','A submitted archive cannot replace the exact stored production history.');
    }
  }
  if (retainedRoot) input.document.rootDependencies = rebindSongRootDependencies(currentForEdit.currentRevision.document, input.document);
  input.document=validateSongPlanDocument(input.document);
  const result = await repository.appendSongPlanRevision({ songId, ...input });
  if (result?.stale) {
    throw new HttpError(409, 'stale_plan_revision', 'The Song Plan changed after this edit was based on it.', {
      baseRevisionId: input.baseRevisionId,
      currentRevision: result.currentRevision
    });
  }
  if (result?.invalidPlanAsset) {
    const { assetId, reason } = result.invalidPlanAsset;
    if (result.invalidPlanAsset.kind === 'source_selection') {
      throw new HttpError(400, 'invalid_plan_source_selection', 'The selected original, its decoded frame identity, or its Song ownership no longer matches.', result.invalidPlanAsset);
    }
    if (result.invalidPlanAsset.kind === 'arrangement_asset') {
      const message = reason === 'decoded_sample_count_unavailable'
        ? 'The arrangement source has no exact decoded sample count yet; re-decode or choose another saved audio source.'
        : reason === 'source_range_out_of_bounds'
          ? 'The arrangement source range exceeds the exact decoded audio frames.'
          : 'The arrangement audio source, hash, frame format, or Song provenance no longer matches.';
      throw new HttpError(400, 'invalid_plan_arrangement_source', message, result.invalidPlanAsset);
    }
    if (result.invalidPlanAsset.kind === 'arrangement_grid') {
      throw new HttpError(400, 'invalid_plan_arrangement_reference', 'The arrangement grid must reference a composition revision from this Song.', result.invalidPlanAsset);
    }
    const message = reason === 'asset_not_found'
      ? 'The referenced ABC asset does not exist.'
      : reason === 'asset_not_linked_to_song'
        ? 'The referenced ABC asset must already be linked to this Song.'
        : 'The referenced asset must have a content type beginning with text/x-abc.';
    throw new HttpError(400, 'invalid_plan_abc_asset', message, { assetId, reason });
  }
  if (result?.invalidPlanContext) {
    throw new HttpError(400, 'invalid_plan_context_reference', 'A Preview direction must resolve to its declared source, and an Inspiration region must belong to this Song with the declared role.', result.invalidPlanContext);
  }
  if (result?.missingPlan || !result) {
    throw new HttpError(409, 'song_plan_not_created', 'Create the Song Plan explicitly before adding a revision.');
  }
  if (result.invalidRestore) throw new HttpError(400, 'invalid_restore_target', 'restoreFromRevisionId must identify an earlier revision in this Song Plan.');
  if (result.restoreDocumentMismatch) throw new HttpError(400, 'restore_document_mismatch', 'A restore revision document must exactly match its selected earlier revision.');
  return { status: 201, body: { plan: await withOwnerProof(result) } };
}
