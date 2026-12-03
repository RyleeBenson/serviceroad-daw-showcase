import { assertReinterpretationAuthoritySource } from './audio-plan-reinterpretation-authority.mjs';
import { assertAdditiveReinterpretationDraft, materializeReinterpretationDraft, createEditedReinterpretationDraft, appendReinterpretationDraft } from './composition-reinterpretation-draft.mjs';
import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { validateDelegatedCompositionAuthority, isScoreOnlyCompositionAuthority } from './composition-authority.mjs';
import { assertAudioPlanCompositionAuthoritySource } from './audio-plan-composition-authority.mjs';
import { compileScopedCompositionPlan } from './composition-scoped-plan.mjs';
import { validateUnitSourceLocks } from './composition-unit-source-locks.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = message => { throw new HttpError(409, 'delegated_composition_publication_invalid', message); };
function proofs(document) {
  const entries = [];
  const composition = document?.composition;
  if (composition?.provenance?.draftAuthority) entries.push({ key: 'composition', authority: composition.provenance.draftAuthority,
    identity: hash({ sourcePlanRevisionId: composition.sourcePlanRevisionId, sourceIntegrity: composition.sourceIntegrity, provenance: composition.provenance }) });
  for (const entry of document?.compositionDraftMaterial?.entries ?? []) entries.push({ key: `material:${entry.id}`, authority: entry.draftAuthority, identity: entry.materialSha256 });
  for (const entry of document?.compositionDraftMaterial?.alternatives ?? []) entries.push({key:`alternative:${entry.id}`,authority:entry.draftAuthority,identity:entry.materialSha256,alternative:entry});
  return entries;
}

/** The private append option is supplied only by the checkpoint writer. Ordinary
 * client saves may preserve/edit an existing score, never mint draft authority.
 * Exact historical restore is separately verified by the ordinary writer. */
export async function assertDelegatedCompositionPublicationInTransaction({ tx, Sql, songId, currentPlan, document, checkpoint = null, verifiedRestore = false }) {
  if (verifiedRestore) return;
  const beforeDocument=currentPlan.currentRevision.document;
  for(const prior of beforeDocument.compositionDraftMaterial?.alternatives??[]){
    const retained=document.compositionDraftMaterial?.alternatives?.find(entry=>same(entry.id,prior.id));
    if(!retained||stableJson(retained)!==stableJson(prior))fail('Retain every saved alternative unchanged; edits append a successor.');
  }
  if(checkpoint?.kind==='reinterpretation_owner_edit'){
    if(checkpoint.documentSha256!==hash(document)||!same(checkpoint.baseRevisionId,currentPlan.currentRevision.id))fail('The alternative edit no longer targets its exact current Song.');
    const edited=document.compositionDraftMaterial?.alternatives?.find(entry=>same(entry.id,checkpoint.alternativeDraftId));
    if(!edited||edited.materialSha256!==checkpoint.alternativeMaterialSha256||stableJson(edited.editSource)!==stableJson(checkpoint.editSource))fail('The exact editor save receipt is missing.');
    const source=edited.editSource;
    const expected=createEditedReinterpretationDraft({document:beforeDocument,draftId:source.draftId,materialSha256:source.materialSha256,baseRevisionId:currentPlan.currentRevision.id,baseCompositionSha256:source.baseCompositionSha256,composition:edited.composition});
    if(stableJson(expected)!==stableJson(edited)||stableJson(appendReinterpretationDraft(beforeDocument,expected))!==stableJson(document))fail('The editor save changed something beyond its exact new alternative.');
    return;
  }
  const before = proofs(currentPlan.currentRevision.document);
  let changed = proofs(document).filter(entry => !before.some(prior => prior.key === entry.key && prior.identity === entry.identity));
  if (!changed.length) return;
  const sourceComposition = currentPlan.currentRevision.document.composition;
  const derivation = document.composition?.provenance?.sourceDerivation;
  if (changed.some(entry => entry.key === 'composition') && sourceComposition?.provenance?.draftAuthority && derivation
      && stableJson(sourceComposition.provenance.draftAuthority) === stableJson(document.composition.provenance.draftAuthority)) {
    if (!same(derivation.baseRevisionId, currentPlan.currentRevision.id)
        || derivation.sourceCompositionSha256 !== hash(sourceComposition)) fail('The structural derivation no longer identifies the exact current score.');
    const rows = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).query(`
      SELECT r.ReferenceId,r.ContentHash,r.SnapshotJson FROM dbo.MusicReferenceSnapshots r WITH(UPDLOCK,HOLDLOCK)
      WHERE r.SongId=@song AND NOT EXISTS(SELECT 1 FROM dbo.MusicReferenceSnapshots n WITH(UPDLOCK,HOLDLOCK)
        WHERE n.SongId=r.SongId AND n.SupersedesReferenceId=r.ReferenceId);`);
    const references = rows.recordset.map(row => ({ ...JSON.parse(row.SnapshotJson), id: row.ReferenceId.toLowerCase(), contentHash: row.ContentHash }));
    // Replaying the existing typed edit proves the derivation. Its hash alone
    // cannot grant authority or convert this original draft into a reviewed Plan.
    const { compileRationalStructureEdit } = await import('./rational-composition-structure.mjs');
    const replay = compileRationalStructureEdit({ document: currentPlan.currentRevision.document,
      command: derivation.command, baseRevisionId: currentPlan.currentRevision.id, references });
    if (stableJson(replay.afterDocument.composition) !== stableJson(document.composition)
      || stableJson(replay.afterDocument.musicalPlan) !== stableJson(document.musicalPlan)) fail('The structural result differs from replay of its exact saved source and typed command.');
    changed = changed.filter(entry => entry.key !== 'composition');
    if (!changed.length) return;
  }
  if (!checkpoint || checkpoint.documentSha256 !== hash(document)
      || !/^[a-f0-9]{64}$/.test(checkpoint.materialSha256 ?? '')) fail('New delegated provenance requires its exact server-owned material checkpoint.');
  if (!Array.isArray(checkpoint.admittedReferences) || !Array.isArray(checkpoint.derivedReferenceReceipts)) fail('Retain original and derived reference sets separately at publication.');
  const identity = reference => ({ id: reference.id, contentHash: reference.contentHash });
  const sort = list => [...list].sort((a, b) => a.id.localeCompare(b.id));
  const original = sort(checkpoint.admittedReferences.map(identity));
  const derived = checkpoint.derivedReferenceReceipts.map(receipt => ({ id: receipt.referenceId, contentHash: receipt.contentHash }));
  const expected = sort([...original, ...derived]);
  if (new Set(expected.map(reference => reference.id)).size !== expected.length) fail('Reference bindings must not duplicate an immutable source identity.');
  const referenceRows = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).query(`
    SELECT r.ReferenceId,r.ContentHash,r.SnapshotJson FROM dbo.MusicReferenceSnapshots r WITH(UPDLOCK,HOLDLOCK)
    WHERE r.SongId=@song AND NOT EXISTS(SELECT 1 FROM dbo.MusicReferenceSnapshots n WITH(UPDLOCK,HOLDLOCK)
      WHERE n.SongId=r.SongId AND n.SupersedesReferenceId=r.ReferenceId);`);
  const references = referenceRows.recordset.map(row => ({ ...JSON.parse(row.SnapshotJson), id: row.ReferenceId.toLowerCase(), contentHash: row.ContentHash }));
  if (stableJson(sort(references.map(identity))) !== stableJson(expected)) fail('The active source references changed during composition; retained draft material cannot silently rebind them.');
  for (const entry of changed) {
    const authority = validateDelegatedCompositionAuthority(entry.authority);
    if (!same(authority.songId, songId) || authority.authoritySha256 !== checkpoint.authoritySha256
        || !same(authority.baseRevisionId, currentPlan.currentRevision.id)
        || authority.baseDocumentSha256 !== hash(currentPlan.currentRevision.document)
        || authority.referenceSetSha256 !== hash(original)) fail('The checkpoint source differs from the original admitted Song revision.');
    if (authority.kind === 'audio_plan_reinterpretation_draft') {
      const draft=entry.alternative;
      if(!draft||draft.version!=='source-derived-canonical-alternative-v1'||!same(checkpoint.alternativeDraftId,draft.id)||checkpoint.alternativeMaterialSha256!==draft.materialSha256)fail('A new alternative needs its exact server-owned material receipt.');
      if(stableJson(sort(draft.sourceReferences))!==stableJson(sort(references)))fail('The saved alternative reference snapshots differ from the actual locked source records.');
      assertReinterpretationAuthoritySource(authority,{songId,revision:currentPlan.currentRevision});
      assertAdditiveReinterpretationDraft(beforeDocument,document,{draftId:draft.id,materialSha256:draft.materialSha256});
      const expected=materializeReinterpretationDraft(beforeDocument,draft),result=document.audioPlan?.stepStates?.find(item=>item.stepId===authority.parentAudioPlan.stepId)?.reinterpretationResult;
      if(checkpoint.materialSha256!==expected.material.materialSha256||!result||!same(result.draftId,draft.id)||result.materialSha256!==draft.materialSha256||result.bindingSha256!==expected.binding.bindingSha256)fail('The parent checkpoint must bind its exact editable alternative atomically.');
    }
    if (authority.kind === 'audio_plan_step_draft') {
      assertAudioPlanCompositionAuthoritySource(authority, { songId, revision: currentPlan.currentRevision });
      const step = document.audioPlan?.stepStates.find(item => item.stepId === authority.parentAudioPlan.stepId);
      const binding = document.planAudio?.materialBindings?.find(item => same(item.id, step?.materialResult?.bindingId));
      if (!step?.materialResult || !binding || !same(document.audioPlan.planId, authority.parentAudioPlan.planId)
        || binding.bindingSha256 !== step.materialResult.bindingSha256 || binding.material.materialSha256 !== checkpoint.materialSha256
        || step.materialResult.materialSha256 !== checkpoint.materialSha256) fail('Audio Plan music must publish its parent checkpoint and persistent part/source relationship atomically.');
    }
    const originalBaseRevisionId = authority.parentAudioPlan?.originalBaseRevisionId ?? authority.baseRevisionId;
    const result = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId)
      .input('message', Sql.UniqueIdentifier, authority.requestMessageId)
      .query('SELECT MessageId,ThreadId,Role,Kind,Content,ContextJson FROM dbo.CoproducerMessages WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND MessageId=@message;');
    const row = result.recordset[0], context = row?.ContextJson ? JSON.parse(row.ContextJson) : null;
    if (!row || row.Role !== 'user' || row.Kind !== 'request' || !same(row.ThreadId, authority.threadId)
        || context?.conversationMode !== true || (isScoreOnlyCompositionAuthority(authority)
          ? context.compositionExecution !== 'score_only' || context.audioExecution !== false
          : context.audioExecution !== true)
        || !same(context.baseRevisionId, originalBaseRevisionId) || context.requestKey !== authority.requestKey
        || context.requestSha256 !== authority.requestSha256
        || hash({ content: row.Content, context }) !== authority.requestContentSha256
        || row.Content !== authority.timingIntent.ownerText) fail('The delegated checkpoint has no matching persisted same-Song owner request.');
    for (const receipt of checkpoint.derivedReferenceReceipts) {
      const reference = references.find(item => same(item.id, receipt.referenceId));
      if (!reference || reference.provenance?.authoritySha256 !== authority.authoritySha256
        || !same(reference.provenance?.requestMessageId, authority.requestMessageId)
        || reference.origin !== receipt.origin
        || (reference.provenance.planningReceipt?.responseSha256 ?? null) !== receipt.planningResponseSha256) fail('A derived lyric source lacks its exact admitted request and retained planning receipt.');
    }
    if (entry.key === 'composition' && ['append_occurrence', 'add_occurrence_parts'].includes(authority.scope.kind)) {
      // Repeat preservation against the actual locked source; a portable proof
      // or the private material hash alone cannot authorize rewriting old music.
      const { assertRetainedCompositionExtension } = await import('./composition-retained-extension.mjs');
      assertRetainedCompositionExtension({ sourceDocument: currentPlan.currentRevision.document,
        planDocument: document.composition.provenance.sourcePlanDocument, composition: document.composition,
        extensionProof: document.composition.provenance.extensionProof });
    }
  }
  for (const entry of document.compositionDraftMaterial?.entries ?? []) {
    if (!changed.some(item => item.key === `material:${entry.id}`)) continue;
    const source = entry.draftAuthority.scope.kind === 'occurrence_parts'
      ? compileScopedCompositionPlan({ planDocument: entry.sourcePlanDocument, scope: entry.draftAuthority.scope }).planDocument
      : entry.sourcePlanDocument;
    for (const unit of entry.units) validateUnitSourceLocks(unit, source.musicalPlan, references,
      source.musicalPlan.occurrences.find(occurrence => occurrence.id === unit.occurrenceId));
  }
}
