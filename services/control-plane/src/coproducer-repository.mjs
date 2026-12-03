import { alternativeConversationContext } from './reinterpretation-conversation-edit.mjs';
import { bindPlanAuditionScope } from './plan-audition-state.mjs';
import {loadPerformanceCatalog} from './performance-catalog.mjs';
import {validateStoredPerformerAssignments} from './performer-assignment.mjs';
import {assertSongRevisionPreservation} from './song-revision-guards.mjs';
import {rebindSongRootDependencies} from './song-root-dependencies.mjs';
import {supersedeAppliedProduction} from './production-archive.mjs';
import {chooseRationalAlternative} from './rational-composition-alternatives.mjs';
import {rationalCompositionContext} from './rational-composition-proposal.mjs';
import { createHash } from 'node:crypto';
import { withDb, sql } from './sql.mjs';
import { exactDecodedAudioSampleCount } from './repository.mjs';
import { HttpError, newId, requireUuid, stableJson, stableUuid } from './domain.mjs';
import { validateSongPlanAssetsInTransaction, validateSongPlanContextReferencesInTransaction, assertSongPlanProductionArchiveInTransaction } from './song-plan-repository.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { buildCompositionContext, constrainCompositionContextForRequest, markCompositionEditApplied, requestsCompositionPitchEdit } from './composition-score.mjs';
import { isBoundedCompositionOperation, normalizeCompositionSelection, resolveCompositionSelection } from './composition-edit-operations.mjs';
import { markConnectedSongEditApplied } from './connected-song-composition-edits.mjs';
import { validateConversationProposalIntegrity } from './conversation-proposal-integrity.mjs';
import { validateStoredCompositionProposal } from './composition-proposal-integrity.mjs';
import { attestReviewedCompositionInTransaction, completeCompositionRunWithProposalInTransaction } from './phase-a-repository.mjs';

const parseJson = (value, fallback = null) => value == null ? fallback : JSON.parse(value);
const requestsCompositionRhythmEdit = message => typeof message === 'string'
  && /\b(?:change|move|shift|tighten|loosen|alter|revise)\b[\s\S]{0,96}\b(?:rhythm|timing|onset|duration|notes?|phrases?)\b/i.test(message);

function revision(row) {
  return row ? {
    id: row.CurrentRevisionId || row.PlanRevisionId,
    songPlanId: row.PlanId,
    revisionNumber: Number(row.VersionNumber),
    parentRevisionId: row.ParentRevisionId,
    schemaVersion: Number(row.SchemaVersion),
    document: JSON.parse(row.DocumentJson),
    origin: row.Origin,
    summary: row.Summary,
    createdAt: row.RevisionCreatedAt || row.CreatedAt
  } : null;
}

function threadRow(row) {
  return row ? { id: row.ThreadId, songId: row.SongId, createdAt: row.CreatedAt, updatedAt: row.UpdatedAt } : null;
}

function messageRow(row) {
  return row ? {
    id: row.MessageId,
    threadId: row.ThreadId,
    role: row.Role,
    kind: row.Kind,
    content: row.Content,
    context: parseJson(row.ContextJson),
    proposalId: row.ProposalId,
    createdAt: row.CreatedAt
  } : null;
}

function proposalRow(row) {
  return row ? {
    id: row.ProposalId,
    threadId: row.ThreadId,
    songId: row.SongId,
    baseRevisionId: row.BasePlanRevisionId,
    baseRevisionNumber: Number(row.BaseRevisionNumber),
    status: row.Status,
    // Applied is the legacy persistence status. Connected AI music remains
    // explicitly unaccepted in its canonical artifact after draft autosave.
    saveDisposition: row.Status === 'applied' && parseJson(row.OperationsJson, []).some(op => op.type === 'develop_connected_song') ? 'working_draft' : null,
    summary: row.Summary,
    rationale: row.Rationale,
    assumptions: JSON.parse(row.AssumptionsJson),
    questions: JSON.parse(row.QuestionsJson),
    warnings: JSON.parse(row.WarningsJson),
    operations: JSON.parse(row.OperationsJson),
    providerUsage: parseJson(row.ProviderUsageJson),
    providerDeployment: row.ProviderDeployment,
    beforeDocument: JSON.parse(row.BeforeDocumentJson),
    afterDocument: JSON.parse(row.AfterDocumentJson),
    appliedRevisionId: row.AppliedPlanRevisionId,
    appliedRevisionNumber: row.AppliedRevisionNumber == null ? null : Number(row.AppliedRevisionNumber),
    createdAt: row.CreatedAt,
    updatedAt: row.UpdatedAt
  } : null;
}

const threadColumns = 'ThreadId,SongId,CreatedAt,UpdatedAt';
const proposalColumns = `p.ProposalId,p.ThreadId,p.SongId,p.BasePlanRevisionId,p.BaseRevisionNumber,p.Status,
  p.Summary,p.Rationale,p.AssumptionsJson,p.QuestionsJson,p.WarningsJson,p.OperationsJson,
  p.BeforeDocumentJson,p.AfterDocumentJson,p.ProviderUsageJson,p.ProviderDeployment,p.AppliedPlanRevisionId,a.VersionNumber AS AppliedRevisionNumber,
  p.CreatedAt,p.UpdatedAt`;

function currentPlanQuery(withLock = false) {
  return `SELECT p.PlanId,p.SongId,p.CreatedAt AS PlanCreatedAt,p.UpdatedAt AS PlanUpdatedAt,s.Name AS SongName,s.Description AS SongDescription,
    c.PlanRevisionId AS CurrentRevisionId,c.VersionNumber,c.ParentRevisionId,c.SchemaVersion,c.DocumentJson,
    c.Origin,c.Summary,c.CreatedAt AS RevisionCreatedAt
  FROM dbo.SongPlans p ${withLock ? 'WITH (UPDLOCK,HOLDLOCK)' : ''}
  JOIN dbo.Songs s ON s.SongId=p.SongId
  JOIN dbo.PlanRevisions c ON c.PlanId=p.PlanId AND c.PlanRevisionId=p.CurrentRevisionId
  WHERE p.SongId=@song;`;
}

function toThread(row) {
  return { id: row.ThreadId, songId: row.SongId, createdAt: row.CreatedAt, updatedAt: row.UpdatedAt };
}

function previewCandidateContext(row) {
  const saved = parseJson(row.CandidateJson, {});
  return {
    ...(saved.compositionSha256 ? { label: saved.label, compositionSha256: saved.compositionSha256, effectiveMusicalConditioningSha256: saved.effectiveMusicalConditioningSha256, submittedAbcSha256: saved.submittedAbcSha256 } : {}),
    id: row.CandidateId,
    previewSetId: row.PreviewSetId,
    slot: row.Slot,
    generationId: row.GenerationId,
    status: row.JobStatus === 'outcome_unknown' ? 'outcome_unknown' : row.GenerationStatus || 'missing_generation',
    audioDurationMs: row.AudioDurationMs == null ? null : Number(row.AudioDurationMs)
  };
}

function sourcePlanMetadata(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.sectionDefinitions) || !Array.isArray(snapshot.sectionInstances)) return null;
  const sensitiveKey = key => {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    return (normalized.startsWith('lyric') && normalized !== 'lyricsstate')
      || normalized === 'abc' || normalized.startsWith('abc') || normalized.includes('notation')
      || normalized.includes('prompt') || normalized.includes('compiledrequest')
      || normalized.includes('generationrequest')
      || ['audiobytes', 'wavbytes', 'waveformbytes', 'pcmdata', 'waveform'].includes(normalized);
  };
  const redact = value => {
    if (Array.isArray(value)) return value.map(redact);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !sensitiveKey(key))
      .map(([key, item]) => [key, redact(item)]));
  };
  return redact(snapshot);
}

async function insertMessage(tx, { songId, threadId, role, kind, content, context = null, proposalId = null, createdAt = new Date(), id = newId() }, Sql = sql) {
  await new Sql.Request(tx)
    .input('id', Sql.UniqueIdentifier, id)
    .input('song', Sql.UniqueIdentifier, songId)
    .input('thread', Sql.UniqueIdentifier, threadId)
    .input('proposal', Sql.UniqueIdentifier, proposalId)
    .input('role', Sql.VarChar(16), role)
    .input('kind', Sql.VarChar(20), kind)
    .input('content', Sql.NVarChar(Sql.MAX), content)
    .input('context', Sql.NVarChar(Sql.MAX), context ? stableJson(context) : null)
    .input('created', Sql.DateTime2(3), createdAt)
    .query(`INSERT dbo.CoproducerMessages(MessageId,SongId,ThreadId,ProposalId,Role,Kind,Content,ContextJson,CreatedAt)
            VALUES(@id,@song,@thread,@proposal,@role,@kind,@content,@context,@created);`);
  return { id, threadId, role, kind, content, context, proposalId, createdAt };
}

async function updateThreadTime(tx, threadId, updatedAt, Sql = sql) {
  await new Sql.Request(tx)
    .input('thread', Sql.UniqueIdentifier, threadId)
    .input('updated', Sql.DateTime2(3), updatedAt)
    .query('UPDATE dbo.CoproducerThreads SET UpdatedAt=@updated WHERE ThreadId=@thread;');
}

export async function resolveCoproducerContext(tx, { songId, baseRevisionId, context, document, message, RequestClass = sql.Request }) {
  if (!context) return null;
  if (context.kind === 'song') {
    if (context.id !== songId.toLowerCase()) return false;
    return { kind: 'song', id: songId, basePlanRevisionId: baseRevisionId, ...(context.rationalSelection ? {rationalSelection:context.rationalSelection, rationalContext:rationalCompositionContext(document,context.rationalSelection)} : {}) };
  }
  if (context.kind === 'plan_revision') {
    if (context.id !== baseRevisionId.toLowerCase()) return false;
    return { kind: 'plan_revision', id: baseRevisionId };
  }
  if (context.kind === 'section_definition') {
    const item = document.sectionDefinitions.find(entry => entry.id.toLowerCase() === context.id);
    return item ? { kind: 'section_definition', id: item.id, section: item } : false;
  }
  if (context.kind === 'section_instance') {
    const item = document.sectionInstances.find(entry => entry.id.toLowerCase() === context.id);
    if (!item) return false;
    if (context.compositionSelection !== undefined) {
      const requestedSelection = normalizeCompositionSelection(context.compositionSelection, item.id);
      const { selection, compositionContext } = resolveCompositionSelection(document, baseRevisionId, requestedSelection);
      return {
        kind: 'section_instance',
        id: item.id,
        section: item,
        basePlanRevisionId: baseRevisionId,
        compositionSelection: selection,
        compositionContext
      };
    }
    let compositionContext = null;
    try {
      compositionContext = buildCompositionContext(document, baseRevisionId, item.id);
    } catch {
      // Keep ordinary section proposals available when this composition uses an unsupported symbolic format.
    }
    if (compositionContext) compositionContext = constrainCompositionContextForRequest(compositionContext, message);
    if (document.composition && (requestsCompositionPitchEdit(message) || requestsCompositionRhythmEdit(message)) && !compositionContext) {
      throw new HttpError(409, 'composition_context_unavailable', 'The selected section does not have a safely editable symbolic score context. Choose a compatible musical section or clarify the requested Plan change.');
    }
    return { kind: 'section_instance', id: item.id, section: item, basePlanRevisionId: baseRevisionId, compositionContext };
  }
  if (context.kind === 'take') {
    const found = await new RequestClass(tx)
      .input('song', sql.UniqueIdentifier, songId)
      .input('take', sql.UniqueIdentifier, context.id)
      .input('evaluation', sql.UniqueIdentifier, context.evaluationId)
      .query(`SELECT t.TakeId,t.SongId,t.GenerationId,g.Status AS GenerationStatus,g.AudioDurationMs,
                     g.CommitId,c.PlanId,c.ManifestSha256,c.ManifestJson,c.PlanRevisionId,r.VersionNumber AS SourceRevisionNumber,
                     e.EvaluationId,e.Evaluator,e.EvaluationJson,e.CreatedAt AS EvaluationCreatedAt
              FROM dbo.Takes t
              JOIN dbo.Generations g ON g.GenerationId=t.GenerationId
              JOIN dbo.CommitManifests c ON c.CommitId=g.CommitId AND c.SongId=t.SongId
              JOIN dbo.PlanRevisions r ON r.PlanId=c.PlanId AND r.PlanRevisionId=c.PlanRevisionId
              JOIN dbo.Evaluations e WITH (UPDLOCK,HOLDLOCK) ON e.TakeId=t.TakeId AND e.EvaluationId=@evaluation AND e.Evaluator='service-road-workstation'
              WHERE t.SongId=@song AND t.TakeId=@take;`);
    const take = found.recordset[0];
    if (!take) return false;
    const matchesId = (value, expected) => typeof value === 'string' && value.toLowerCase() === String(expected).toLowerCase();
    if (!matchesId(take.TakeId, context.id)
        || !matchesId(take.SongId, songId)
        || !matchesId(take.EvaluationId, context.evaluationId)
        || take.Evaluator !== 'service-road-workstation') return false;
    const manifestSha256 = Buffer.isBuffer(take.ManifestSha256)
      ? take.ManifestSha256.toString('hex')
      : String(take.ManifestSha256 || '').toLowerCase();
    if (!Buffer.isBuffer(take.ManifestSha256) || take.ManifestSha256.byteLength !== 32 || typeof take.ManifestJson !== 'string') return false;
    let manifest;
    try { manifest = JSON.parse(take.ManifestJson); } catch { return false; }
    if (!matchesId(manifest.commitId, take.CommitId)
        || !matchesId(manifest.songId, songId)
        || !matchesId(manifest.planId, take.PlanId)
        || !matchesId(manifest.planRevisionId, take.PlanRevisionId)) return false;
    if (!Number.isInteger(manifest.planRevisionNumber) || manifest.planRevisionNumber !== Number(take.SourceRevisionNumber)) return false;
    const snapshot = sourcePlanMetadata(manifest.planSnapshot);
    if (!snapshot) return false;
    let review;
    try { review = JSON.parse(take.EvaluationJson); } catch { return false; }
    return {
      kind: 'take',
      id: take.TakeId,
      take: {
        id: take.TakeId,
        generationId: take.GenerationId,
        generationStatus: take.GenerationStatus,
        audioDurationMs: take.AudioDurationMs == null ? null : Number(take.AudioDurationMs)
      },
      takeReview: {
        evaluationId: take.EvaluationId,
        takeId: take.TakeId,
        evaluator: take.Evaluator,
        savedAt: take.EvaluationCreatedAt,
        contentSha256: createHash('sha256').update(take.EvaluationJson, 'utf8').digest('hex'),
        review
      },
      sourceCommit: {
        id: take.CommitId,
        manifestSha256,
        planRevisionId: take.PlanRevisionId,
        planRevisionNumber: Number(take.SourceRevisionNumber)
      },
      sourcePlanMetadata: snapshot,
      lyricSafetySource: manifest.planSnapshot
    };
  }
  if (context.kind === 'preview_set') {
    const found = await new RequestClass(tx)
      .input('song', sql.UniqueIdentifier, songId)
      .input('set', sql.UniqueIdentifier, context.id)
      .query(`SELECT PreviewSetId,SongId,SourcePlanRevisionId,SectionDefinitionId,SectionInstanceId,
                     ConstraintsJson,AppliedPlanRevisionId,ScopeKind,ScopeJson
              FROM dbo.PreviewSets WITH (UPDLOCK,HOLDLOCK)
              WHERE SongId=@song AND PreviewSetId=@set;`);
    const preview = found.recordset[0];
    if (!preview) return false;
    const candidatesResult = await new RequestClass(tx)
      .input('song', sql.UniqueIdentifier, songId)
      .input('set', sql.UniqueIdentifier, preview.PreviewSetId)
      .query(`SELECT c.CandidateId,c.PreviewSetId,c.Slot,c.GenerationId,c.CandidateJson,g.Status AS GenerationStatus,j.Status AS JobStatus,
                     g.AudioDurationMs
              FROM dbo.PreviewCandidates c
              LEFT JOIN dbo.Generations g ON g.GenerationId=c.GenerationId
              LEFT JOIN dbo.Jobs j ON j.GenerationId=c.GenerationId
              WHERE c.SongId=@song AND c.PreviewSetId=@set ORDER BY c.Slot;`);
    return {
      kind: 'preview_set',
      id: preview.PreviewSetId,
      previewSet: {
        id: preview.PreviewSetId,
        sourcePlanRevisionId: preview.SourcePlanRevisionId,
        scopeKind: preview.ScopeKind || 'legacy_section',
        scope: parseJson(preview.ScopeJson, null),
        sectionDefinitionId: preview.SectionDefinitionId,
        sectionInstanceId: preview.SectionInstanceId,
        context: {
          sourcePlanRevisionId: preview.SourcePlanRevisionId,
          sectionDefinitionId: preview.SectionDefinitionId,
          sectionInstanceId: preview.SectionInstanceId
        },
        constraints: parseJson(preview.ConstraintsJson, {}),
        appliedPlanRevisionId: preview.AppliedPlanRevisionId,
        candidates: candidatesResult.recordset.map(previewCandidateContext)
      }
    };
  }
  if (context.kind === 'preview_candidate') {
    const found = await new RequestClass(tx)
      .input('song', sql.UniqueIdentifier, songId)
      .input('candidate', sql.UniqueIdentifier, context.id)
      .query(`SELECT c.CandidateId,c.PreviewSetId,c.SongId,c.Slot,c.GenerationId,c.CandidateJson,
                     g.Status AS GenerationStatus,j.Status AS JobStatus,g.AudioDurationMs,
                     p.SourcePlanRevisionId,p.SectionDefinitionId,p.SectionInstanceId,
                     p.ConstraintsJson,p.AppliedPlanRevisionId,p.ScopeKind,p.ScopeJson
              FROM dbo.PreviewCandidates c
              JOIN dbo.PreviewSets p ON p.SongId=c.SongId AND p.PreviewSetId=c.PreviewSetId
              LEFT JOIN dbo.Generations g ON g.GenerationId=c.GenerationId
              LEFT JOIN dbo.Jobs j ON j.GenerationId=c.GenerationId
              WHERE c.SongId=@song AND c.CandidateId=@candidate;`);
    const row = found.recordset[0];
    if (!row) return false;
    return {
      kind: 'preview_candidate',
      id: row.CandidateId,
      previewSet: {
        id: row.PreviewSetId,
        sourcePlanRevisionId: row.SourcePlanRevisionId,
        scopeKind: row.ScopeKind || 'legacy_section',
        scope: parseJson(row.ScopeJson, null),
        sectionDefinitionId: row.SectionDefinitionId,
        sectionInstanceId: row.SectionInstanceId,
        context: {
          sourcePlanRevisionId: row.SourcePlanRevisionId,
          sectionDefinitionId: row.SectionDefinitionId,
          sectionInstanceId: row.SectionInstanceId
        },
        constraints: parseJson(row.ConstraintsJson, {}),
        appliedPlanRevisionId: row.AppliedPlanRevisionId
      },
      candidate: previewCandidateContext(row)
    };
  }
  if (context.kind === 'audio_asset') {
    const found = await new RequestClass(tx)
      .input('song', sql.UniqueIdentifier, songId)
      .input('asset', sql.UniqueIdentifier, context.id)
      .query(`SELECT s.AssetId,s.Role,s.FileName,s.DecodeSampleRateHz,s.SampleCount,s.PeaksAssetId,
                     s.SourceAssetId,s.VariantSlot,s.CreatedAt,a.Sha256,a.ContentType,a.ByteCount,
                     a.DurationMs,a.SampleRateHz,a.Channels
              FROM dbo.SongAudioAssets s JOIN dbo.Assets a ON a.AssetId=s.AssetId
              WHERE s.SongId=@song AND s.AssetId=@asset;`);
    const asset = found.recordset[0];
    if (!asset) {
      // Keep writes the canonical arrangement and immutable Take. Source-catalog
      // registration is a later derived-audio preparation step, not ownership.
      // Admit only recordings already kept in this exact Plan snapshot and
      // backed by the same Song's real Take, hash and decoded frame evidence.
      const clips = (document.arrangement?.clips ?? []).filter(clip =>
        clip.source?.assetId?.toLowerCase() === context.id.toLowerCase() && clip.source.takeId);
      if (!clips.length) return false;
      const savedTakes = await new RequestClass(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('asset', sql.UniqueIdentifier, context.id)
        .query(`SELECT t.TakeId,t.OutputName,t.CreatedAt,a.AssetId,a.Sha256,a.ContentType,a.ByteCount,
                       a.DurationMs,a.SampleRateHz,a.Channels,a.MetadataJson
                FROM dbo.Takes t JOIN dbo.Assets a ON a.AssetId=t.AudioAssetId
                JOIN dbo.Generations g ON g.GenerationId=t.GenerationId AND g.SongId=t.SongId
                WHERE t.SongId=@song AND t.AudioAssetId=@asset AND g.Status='succeeded'
                ORDER BY t.CreatedAt,t.TakeId;`);
      for (const take of savedTakes.recordset) {
        const hash = Buffer.isBuffer(take.Sha256) ? take.Sha256.toString('hex') : String(take.Sha256 || '').toLowerCase();
        const rate = Number(take.SampleRateHz), count = exactDecodedAudioSampleCount(take.MetadataJson, rate);
        const matched = clips.filter(clip => clip.source.takeId.toLowerCase() === String(take.TakeId).toLowerCase()
          && clip.source.sha256.toLowerCase() === hash && clip.source.sampleRateHz === rate
          && Number.isSafeInteger(clip.source.startSample) && clip.source.startSample >= 0
          && Number.isSafeInteger(clip.source.endSample) && clip.source.endSample > clip.source.startSample
          && count !== null && clip.source.endSample <= count);
        if (!matched.length || !/^[a-f0-9]{64}$/.test(hash) || !Number.isSafeInteger(rate) || rate < 1
          || !String(take.ContentType).toLowerCase().startsWith('audio/') || !Number.isSafeInteger(Number(take.ByteCount)) || Number(take.ByteCount) < 1) continue;
        return { kind: 'audio_asset', id: take.AssetId, basePlanRevisionId: baseRevisionId,
          keptRecording: { takeId: take.TakeId, clipIds: matched.map(clip => clip.id), sourceRegistrationRequired: true },
          audioAsset: { id: take.AssetId, role: 'saved_take', fileName: take.OutputName, sha256: hash,
            contentType: take.ContentType, byteCount: Number(take.ByteCount), durationMs: take.DurationMs == null ? null : Number(take.DurationMs),
            sampleRateHz: rate, channels: take.Channels == null ? null : Number(take.Channels), decodeSampleRateHz: rate,
            sampleCount: String(count), peaksAssetId: null, sourceAssetId: null, variantSlot: null, createdAt: take.CreatedAt }
        };
      }
      return false;
    }
    return asset ? {
      kind: 'audio_asset',
      id: asset.AssetId,
      audioAsset: {
        id: asset.AssetId,
        role: asset.Role,
        fileName: asset.FileName,
        sha256: Buffer.isBuffer(asset.Sha256) ? asset.Sha256.toString('hex') : String(asset.Sha256 || ''),
        contentType: asset.ContentType,
        byteCount: Number(asset.ByteCount),
        durationMs: asset.DurationMs == null ? null : Number(asset.DurationMs),
        sampleRateHz: asset.SampleRateHz == null ? null : Number(asset.SampleRateHz),
        channels: asset.Channels == null ? null : Number(asset.Channels),
        decodeSampleRateHz: Number(asset.DecodeSampleRateHz),
        sampleCount: String(asset.SampleCount),
        peaksAssetId: asset.PeaksAssetId,
        sourceAssetId: asset.SourceAssetId,
        variantSlot: asset.VariantSlot,
        createdAt: asset.CreatedAt
      }
    } : false;
  }
  if (context.kind === 'audio_region' || context.kind === 'inspiration') {
    const found = await new RequestClass(tx)
      .input('song', sql.UniqueIdentifier, songId)
      .input('region', sql.UniqueIdentifier, context.id)
      .query(`SELECT r.RegionId,r.SongId,r.SourceAssetId,r.StartSample,r.EndSample,r.SampleRateHz,r.Label,
                     r.Intent,r.InspirationRole,r.PlanRevisionId,r.SectionInstanceId,r.CreatedAt,r.UpdatedAt
              FROM dbo.AudioRegions r WITH (UPDLOCK,HOLDLOCK)
              WHERE r.SongId=@song AND r.RegionId=@region${context.kind === 'inspiration' ? " AND r.Intent='inspiration'" : ''};`);
    const region = found.recordset[0];
    return region ? {
      kind: context.kind,
      id: region.RegionId,
      audioRegion: {
        id: region.RegionId,
        sourceAssetId: region.SourceAssetId,
        startSample: String(region.StartSample),
        endSample: String(region.EndSample),
        sampleRateHz: Number(region.SampleRateHz),
        label: region.Label,
        intent: region.Intent,
        inspirationRole: region.InspirationRole,
        planRevisionId: region.PlanRevisionId,
        sectionInstanceId: region.SectionInstanceId,
        createdAt: region.CreatedAt,
        updatedAt: region.UpdatedAt
      }
    } : false;
  }
  if (context.kind === 'flip_candidate') {
    const found = await new RequestClass(tx)
      .input('song', sql.UniqueIdentifier, songId)
      .input('candidate', sql.UniqueIdentifier, context.id)
      .query(`SELECT c.CandidateId,c.FlipSetId,c.SongId,c.Slot,c.AssetId,c.RecipeJson,c.CreatedAt,
                     f.RegionId,f.AlgorithmVersion,f.Preset,f.Status AS FlipSetStatus,
                     f.SelectedSlot,f.KeptCandidateId,f.CreatedAt AS FlipSetCreatedAt
              FROM dbo.FlipCandidates c
              JOIN dbo.FlipSets f ON f.SongId=c.SongId AND f.FlipSetId=c.FlipSetId
              WHERE c.SongId=@song AND c.CandidateId=@candidate;`);
    const row = found.recordset[0];
    return row ? {
      kind: 'flip_candidate',
      id: row.CandidateId,
      flipSet: {
        id: row.FlipSetId,
        regionId: row.RegionId,
        algorithmVersion: row.AlgorithmVersion,
        preset: row.Preset,
        status: row.FlipSetStatus,
        selectedSlot: row.SelectedSlot,
        keptCandidateId: row.KeptCandidateId,
        createdAt: row.FlipSetCreatedAt
      },
      candidate: {
        id: row.CandidateId,
        slot: row.Slot,
        assetId: row.AssetId,
        recipe: parseJson(row.RecipeJson, {}),
        createdAt: row.CreatedAt
      }
    } : false;
  }
  return false;
}

export function availableConversationIdeas(rows, document) {
  const ideas = [];
  const seenSequences = new Set();
  const ordered = [...rows].sort((a, b) => {
    const statusOrder = (a.Status === 'proposed' ? 0 : 1) - (b.Status === 'proposed' ? 0 : 1);
    return statusOrder || new Date(b.CreatedAt).getTime() - new Date(a.CreatedAt).getTime();
  });
  for (const idea of ordered) {
    if (!['proposed', 'stale'].includes(idea.Status)) continue;
    for (const operation of parseJson(idea.OperationsJson, [])) {
      if (!['create_passage', 'revise_passage'].includes(operation.type) || !operation.passage
          || seenSequences.has(operation.sequenceId)
          || !document.sectionInstances.some(section => section.id.toLowerCase() === operation.sequenceId.toLowerCase())) continue;
      seenSequences.add(operation.sequenceId);
      ideas.push({ proposalId: idea.ProposalId, baseRevisionId: idea.BasePlanRevisionId,
        status: idea.Status, userAccepted: false, passage: operation.passage });
    }
  }
  return ideas;
}

export async function beginCoproducerRequest({ songId, baseRevisionId, message, context, mode, materials, planningInput, requestKey, requestSha256, audioIntent, planOccurrenceId, beforePersistRequest, compositionExecution, proposalExecutionVersion, executeAudio, alternativeSelection, alternativeAuditionMode, alternativeEditSelection }, { database = withDb, Sql = sql } = {}) {
  return database(async pool => {
    const tx = new Sql.Transaction(pool);
    await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const result = await new Sql.Request(tx)
        .input('song', Sql.UniqueIdentifier, songId)
        .query(currentPlanQuery(true));
      const row = result.recordset[0];
      if (!row) {
        const song = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).query('SELECT 1 AS found FROM dbo.Songs WHERE SongId=@song;');
        await tx.rollback();
        return song.recordset.length ? { missingPlan: true } : null;
      }
      if (requestKey) {
        const prior = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('key', Sql.NVarChar(200), requestKey)
          .query("SELECT MessageId,ThreadId,ProposalId,Role,Kind,Content,ContextJson,CreatedAt FROM dbo.CoproducerMessages WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND Role='user' AND Kind='request' AND JSON_VALUE(ContextJson,'$.requestKey')=@key;");
        if (prior.recordset[0]) {
          const saved = messageRow(prior.recordset[0]);
          if (saved.context?.requestSha256 !== requestSha256) throw new HttpError(409, 'conversation_idempotency_conflict', 'This request key belongs to different Song conversation input.');
          await tx.commit(); return { reused: true, message: saved };
        }
      }
      const currentRevision = revision(row);
      if (currentRevision.id.toLowerCase() !== baseRevisionId.toLowerCase()) {
        await tx.commit();
        return { stale: true, currentRevision };
      }
      const document = validateSongPlanDocument(currentRevision.document);
      if (planOccurrenceId) {
        try { bindPlanAuditionScope(document, planOccurrenceId); }
        catch (error) { if (error.code === 'plan_audition_scope_changed') throw new HttpError(409, 'coproducer_plan_scope_not_found', error.message); throw error; }
      }
      const alternativeView = alternativeEditSelection ? alternativeConversationContext({ document, baseRevisionId, selection: alternativeEditSelection, context }) : null;
      const resolvedContext = await resolveCoproducerContext(tx, { songId, baseRevisionId, context: alternativeView?.context ?? context, document: alternativeView?.selected.document ?? document, message, RequestClass: Sql.Request });
      if (alternativeView && resolvedContext) resolvedContext.alternativeEditSelection = alternativeView.predecessorSelection;
      if (resolvedContext === false) {
        await tx.rollback();
        return { invalidContext: true };
      }
      const lyricSafetyContext = resolvedContext?.kind === 'take' ? resolvedContext.lyricSafetySource : null;
      let persistedContext = resolvedContext?.kind === 'take'
        ? Object.fromEntries(Object.entries(resolvedContext).filter(([key]) => key !== 'lyricSafetySource'))
        : resolvedContext;
      if (mode === 'conversation') persistedContext = { ...(persistedContext || {}), conversationMode: true, ...(alternativeSelection ? {alternativeSelection} : {}), ...(alternativeAuditionMode !== undefined ? {alternativeAuditionMode} : {}), ...(materials ? { materials } : {}), ...(requestKey ? { requestKey, requestSha256, baseRevisionId, audioExecution: !['score_only', 'planning_only'].includes(compositionExecution), ...(['score_only', 'planning_only'].includes(compositionExecution) ? {compositionExecution} : {}), ...(audioIntent === 'audition' ? { audioIntent } : {}), ...(planOccurrenceId ? { planOccurrenceId } : {}) } : {}) };
      if (proposalExecutionVersion === 1) persistedContext = { ...(persistedContext || {}), proposalExecutionVersion: 1,
        baseRevisionId, audioExecution: executeAudio === true,
        ...(['score_only', 'planning_only'].includes(compositionExecution) ? { compositionExecution } : {}),
        ...(requestKey ? { requestKey, requestSha256 } : {}) };
      if (mode === 'phase_a_planning') {
        const sequenceResult = await new Sql.Request(tx)
          .input('song', Sql.UniqueIdentifier, songId)
          .query(`SELECT COALESCE(MAX(TRY_CONVERT(bigint,JSON_VALUE(ContextJson,'$.planningSequence'))),0)+1 AS PlanningSequence
                  FROM dbo.CoproducerMessages WITH (UPDLOCK,HOLDLOCK)
                  WHERE SongId=@song AND Role='user' AND Kind='request'
                    AND JSON_VALUE(ContextJson,'$.phaseAPlanning')='true';`);
        const planningSequence = Number(sequenceResult.recordset[0]?.PlanningSequence);
        if (!Number.isSafeInteger(planningSequence) || planningSequence < 1) {
          throw new HttpError(500, 'planning_sequence_unavailable', 'Could not assign a durable planning request sequence.');
        }
        persistedContext = {
          ...(persistedContext || {}),
          phaseAPlanning: true,
          planningSequence,
          ...(planningInput ? { planningInput: JSON.parse(JSON.stringify(planningInput)) } : {})
        };
      }

      // The serializable same-key lookup above has proved this request is new.
      // Run local configuration validation before creating any thread/message;
      // replayed requests returned above and can never be labelled unsaved.
      if (beforePersistRequest) await beforePersistRequest();

      const threadQuery = await new Sql.Request(tx)
        .input('song', Sql.UniqueIdentifier, songId)
        .query(`SELECT ${threadColumns} FROM dbo.CoproducerThreads WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song;`);
      let thread = threadQuery.recordset[0];
      const now = new Date();
      if (!thread) {
        const threadId = newId();
        await new Sql.Request(tx)
          .input('id', Sql.UniqueIdentifier, threadId)
          .input('song', Sql.UniqueIdentifier, songId)
          .input('plan', Sql.UniqueIdentifier, row.PlanId)
          .input('created', Sql.DateTime2(3), now)
          .query('INSERT dbo.CoproducerThreads(ThreadId,SongId,PlanId,CreatedAt,UpdatedAt) VALUES(@id,@song,@plan,@created,@created);');
        thread = { ThreadId: threadId, SongId: songId, CreatedAt: now, UpdatedAt: now };
      }
      const savedMessage = await insertMessage(tx, {
        songId,
        threadId: thread.ThreadId,
        role: 'user',
        kind: 'request',
        content: message,
        context: persistedContext,
        createdAt: now
      }, Sql);
      await updateThreadTime(tx, thread.ThreadId, now, Sql);
      const history = mode === 'conversation' ? await new Sql.Request(tx)
        .input('thread', Sql.UniqueIdentifier, thread.ThreadId)
        .input('currentMessage', Sql.UniqueIdentifier, savedMessage.id)
        .query("SELECT TOP (12) Role,Content,ContextJson FROM dbo.CoproducerMessages WHERE ThreadId=@thread AND MessageId<>@currentMessage AND Kind IN ('request','proposal','notice') ORDER BY CreatedAt DESC,MessageId DESC;") : null;
      const conversationMaterials = materials || history?.recordset.map(item => parseJson(item.ContextJson)?.materials).find(Boolean)
        || document.conversationDraft?.materials || null;
      // Musical referents must include the actual unaccepted notes, not only
      // the assistant's prose. Retain the latest available idea per occurrence.
      const ideasResult = mode === 'conversation' ? await new Sql.Request(tx)
        .input('song', Sql.UniqueIdentifier, songId)
        .query("SELECT TOP (24) ProposalId,BasePlanRevisionId,Status,OperationsJson,CreatedAt FROM dbo.CoproducerProposals WHERE SongId=@song AND Status IN ('proposed','stale') ORDER BY CASE WHEN Status='proposed' THEN 0 ELSE 1 END,CreatedAt DESC,ProposalId DESC;") : null;
      const conversationIdeas = availableConversationIdeas(ideasResult?.recordset || [], document);
      await tx.commit();
      return {
        thread: { ...toThread(thread), updatedAt: now },
        message: savedMessage,
        source: {
          song: { id: row.SongId, name: row.SongName, description: row.SongDescription },
          plan: { id: row.PlanId, currentRevision },
          context: persistedContext,
          lyricSafetyContext,
          ...(history ? { conversationMaterials, conversationIdeas, conversationHistory: history.recordset.reverse().map(item => ({ role: item.Role, content: item.Content })) } : {})
        }
      };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function getPlanningRequestRecovery({ songId, requestId }, { database = withDb, Sql = sql } = {}) {
  const song = requireUuid(songId, 'songId');
  const id = requireUuid(requestId, 'requestId');
  return database(async pool => {
    const requestResult = await new Sql.Request(pool)
      .input('song', Sql.UniqueIdentifier, song)
      .input('message', Sql.UniqueIdentifier, id)
      .query(`SELECT MessageId,ThreadId,ProposalId,Role,Kind,Content,ContextJson,CreatedAt
              FROM dbo.CoproducerMessages
              WHERE SongId=@song AND MessageId=@message AND Role='user' AND Kind='request'
                AND JSON_VALUE(ContextJson,'$.phaseAPlanning')='true';`);
    const request = messageRow(requestResult.recordset[0]);
    if (!request) return null;
    const candidateResult = await new Sql.Request(pool)
      .input('song', Sql.UniqueIdentifier, song)
      .input('thread', Sql.UniqueIdentifier, request.threadId)
      .input('message', Sql.UniqueIdentifier, id)
      .query(`SELECT TOP (1) MessageId,ThreadId,ProposalId,Role,Kind,Content,ContextJson,CreatedAt
              FROM dbo.CoproducerMessages
              WHERE SongId=@song AND ThreadId=@thread AND Role='assistant' AND Kind='notice'
                AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ContextJson,'$.requestMessageId'))=@message
                AND JSON_VALUE(ContextJson,'$.phaseAPlanning')='true'
                AND JSON_VALUE(ContextJson,'$.planningStatus')='candidate_received'
              ORDER BY CreatedAt DESC,MessageId DESC;`);
    return { request, candidateNotice: messageRow(candidateResult.recordset[0]) };
  });
}

export async function recordCoproducerNotice({ songId, threadId, content, context = null, messageId = null, expectedParkedEpoch = null }) {
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const found = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('thread', sql.UniqueIdentifier, threadId)
        .query(`SELECT ${threadColumns} FROM dbo.CoproducerThreads WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND ThreadId=@thread;`);
      const thread = found.recordset[0];
      if (!thread) {
        await tx.rollback();
        return null;
      }
      if (messageId) {
        const existing = await new sql.Request(tx).input('song', sql.UniqueIdentifier, songId).input('id', sql.UniqueIdentifier, messageId)
          .query('SELECT MessageId,ThreadId,ProposalId,Role,Kind,Content,ContextJson,CreatedAt FROM dbo.CoproducerMessages WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND MessageId=@id;');
        if (existing.recordset[0]) {
          const saved = messageRow(existing.recordset[0]);
          if (stableJson(saved.context) !== stableJson(context) || saved.content !== content || saved.threadId.toLowerCase() !== threadId.toLowerCase()) throw new HttpError(409, 'conversation_action_conflict', 'The saved audio action identity belongs to different input.', {
            noticeId: requireUuid(messageId,'messageId'),
            noticeDiagnostics: { songId: requireUuid(songId,'songId'), threadId: requireUuid(threadId,'threadId'), messageId: requireUuid(messageId,'messageId'),
              contextChanged: stableJson(saved.context)!==stableJson(context), contentChanged: saved.content!==content,
              threadChanged: saved.threadId.toLowerCase()!==threadId.toLowerCase() }
          });
          await tx.commit(); return { thread: toThread(thread), message: saved, reused: true };
        }
      }
      if(expectedParkedEpoch){
        const receiptId=context?.sourceSoundReceiptId,actionId=context?.conversationAudioResume?.actionId;
        if(!receiptId||!actionId||messageId!==stableUuid(`audio-plan-sound-resume:${receiptId}`))throw new HttpError(409,'audio_plan_wake_identity_changed','The wake correction must retain its exact admitted identity.');
        const observed=await inspectSourceSoundWake({songId,actionId,threadId,requestMessageId:context.requestMessageId,receiptId},{database:async fn=>fn(tx),Sql:sql});
        if(stableJson(observed.parked)!==stableJson(expectedParkedEpoch))throw new HttpError(409,'audio_plan_wake_epoch_changed','A newer continuation owns this Plan. Observe its saved work before recovering an older wake.');
      }
      const now = new Date();
      const message = await insertMessage(tx, { songId, threadId, role: 'assistant', kind: 'notice' , content, context, createdAt: now, ...(messageId ? { id: messageId } : {}) });
      await updateThreadTime(tx, threadId, now);
      await tx.commit();
      return { thread: { ...toThread(thread), updatedAt: now }, message };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

async function assertLatestOutlineRecoveryRequest(tx, { songId, threadId, userMessageId }) {
  // SongPlan and thread locks match beginCoproducerRequest. A newer request
  // supersedes recovery even if it has not produced a new Plan revision yet.
  const result = await new sql.Request(tx).input('song', sql.UniqueIdentifier, songId)
    .input('thread', sql.UniqueIdentifier, threadId).input('message', sql.UniqueIdentifier, userMessageId)
    .query(`SELECT newer.MessageId FROM dbo.CoproducerMessages newer WITH (HOLDLOCK)
            JOIN dbo.CoproducerMessages original ON original.MessageId=@message AND original.SongId=@song AND original.ThreadId=@thread
            WHERE newer.SongId=@song AND newer.ThreadId=@thread AND newer.Role='user' AND newer.Kind='request'
              AND newer.MessageId<>@message AND newer.CreatedAt>=original.CreatedAt;`);
  if (result.recordset.length) throw new HttpError(409, 'saved_outline_superseded', 'A newer request superseded this saved outline. Its evidence is retained; nothing was sent to the model.');
}

export async function saveCoproducerProposal({ songId, threadId, userMessageId, baseRevisionId, compiled, assistantContent, providerUsage = null, providerDeployment = null, recoveryContext = null, recoveryProposalId = null, compositionRunLeaseToken = null, durableProposalRequest = null }) {
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const currentResult = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .query(currentPlanQuery(true));
      const currentRow = currentResult.recordset[0];
      if (!currentRow) {
        await tx.rollback();
        return { stale: true, currentRevision: null };
      }
      const currentRevision = revision(currentRow);

      const threadResult = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('thread', sql.UniqueIdentifier, threadId)
        .query(`SELECT ${threadColumns} FROM dbo.CoproducerThreads WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND ThreadId=@thread;`);
      const thread = threadResult.recordset[0];
      const userMessageResult = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('thread', sql.UniqueIdentifier, threadId)
        .input('message', sql.UniqueIdentifier, userMessageId)
        .query("SELECT MessageId,ThreadId,ProposalId,Role,Kind,Content,ContextJson,CreatedAt FROM dbo.CoproducerMessages WHERE SongId=@song AND ThreadId=@thread AND MessageId=@message AND Role='user' AND Kind='request';");
      if (!thread || !userMessageResult.recordset.length) {
        await tx.rollback();
        return { invalidRequest: true };
      }
      const savedRequest = messageRow(userMessageResult.recordset[0]);
      const alternativeEdit = compiled.operations.find(operation => operation.type === 'edit_reinterpretation_alternative');
      if (alternativeEdit || savedRequest.context?.alternativeEditSelection) {
        if (alternativeEdit && stableJson(alternativeEdit.predecessorSelection) !== stableJson(savedRequest.context?.alternativeEditSelection)
            || !alternativeEdit && compiled.operations.length) throw new HttpError(409, 'coproducer_request_binding_changed', 'The proposal does not target the alternative selected by this exact saved request.');
        validateStoredCompositionProposal({ beforeDocument: compiled.beforeDocument, afterDocument: compiled.afterDocument, operations: compiled.operations, baseRevisionId });
      }
      if (durableProposalRequest) {
        const original = messageRow(userMessageResult.recordset[0]);
        if (durableProposalRequest.version !== 1 || original.context?.proposalExecutionVersion !== 1
            || durableProposalRequest.requestMessageId.toLowerCase() !== userMessageId.toLowerCase()
            || !/^[a-f0-9]{64}$/.test(durableProposalRequest.immutableSha256)) {
          throw new HttpError(409, 'coproducer_request_binding_changed', 'The durable proposal does not match this saved request.');
        }
        const id = stableUuid(`coproducer-proposal:${userMessageId.toLowerCase()}`);
        const found = await new sql.Request(tx).input('id', sql.UniqueIdentifier, id)
          .query(`SELECT ${proposalColumns} FROM dbo.CoproducerProposals p WITH (UPDLOCK,HOLDLOCK)
                  LEFT JOIN dbo.PlanRevisions a ON a.PlanId=p.PlanId AND a.PlanRevisionId=p.AppliedPlanRevisionId WHERE p.ProposalId=@id;`);
        if (found.recordset[0]) {
          const existing = proposalRow(found.recordset[0]);
          const messages = await new sql.Request(tx).input('id', sql.UniqueIdentifier, id)
            .query("SELECT MessageId,ThreadId,ProposalId,Role,Kind,Content,ContextJson,CreatedAt FROM dbo.CoproducerMessages WHERE ProposalId=@id AND Kind='proposal';");
          const message = messageRow(messages.recordset[0]);
          if (existing.songId.toLowerCase() !== songId.toLowerCase() || existing.threadId.toLowerCase() !== threadId.toLowerCase()
              || existing.baseRevisionId.toLowerCase() !== baseRevisionId.toLowerCase()
              || stableJson(message?.context?.durableProposalRequest) !== stableJson(durableProposalRequest)
              || stableJson(existing.beforeDocument) !== stableJson(compiled.beforeDocument)
              || stableJson(existing.afterDocument) !== stableJson(compiled.afterDocument)
              || stableJson(existing.operations) !== stableJson(compiled.operations)) {
            throw new HttpError(409, 'coproducer_proposal_identity_conflict', 'This proposal identity already belongs to different retained content.');
          }
          await tx.commit(); return { thread: toThread(thread), proposal: existing, message, reused: true };
        }
        await assertLatestOutlineRecoveryRequest(tx, { songId, threadId, userMessageId });
      }
      if (recoveryProposalId) {
        const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
        const digest = value => createHash('sha256').update(stableJson(value)).digest('hex');
        const originalRequest = messageRow(userMessageResult.recordset[0]);
        if (recoveryContext?.kind !== 'saved_outline_recovery'
            || !same(recoveryProposalId, stableUuid(`saved-outline-recovery:${recoveryContext.failureMessageId}`))
            || !same(recoveryContext.requestMessageId, userMessageId) || !same(recoveryContext.baseRevisionId, baseRevisionId)
            || recoveryContext.requestContentSha256 !== digest(originalRequest.content)
            || recoveryContext.sourceBinding?.contextSha256 !== digest(originalRequest.context)) {
          throw new HttpError(409, 'saved_outline_recovery_conflict', 'The saved response recovery binding changed. Nothing was replayed.');
        }
        const existingResult = await new sql.Request(tx).input('id', sql.UniqueIdentifier, recoveryProposalId)
          .query(`SELECT ${proposalColumns} FROM dbo.CoproducerProposals p WITH (UPDLOCK,HOLDLOCK)
                  LEFT JOIN dbo.PlanRevisions a ON a.PlanId=p.PlanId AND a.PlanRevisionId=p.AppliedPlanRevisionId WHERE p.ProposalId=@id;`);
        if (existingResult.recordset[0]) {
          const existing = proposalRow(existingResult.recordset[0]);
          const noticeResult = await new sql.Request(tx).input('id', sql.UniqueIdentifier, recoveryProposalId)
            .query("SELECT MessageId,ThreadId,ProposalId,Role,Kind,Content,ContextJson,CreatedAt FROM dbo.CoproducerMessages WHERE ProposalId=@id AND Kind='proposal';");
          const message = messageRow(noticeResult.recordset[0]);
          if (!same(existing.songId, songId) || !same(existing.baseRevisionId, baseRevisionId)
              || stableJson(message?.context?.recoveryContext) !== stableJson(recoveryContext)
              || stableJson(existing.beforeDocument) !== stableJson(compiled.beforeDocument)
              || stableJson(existing.afterDocument) !== stableJson(compiled.afterDocument)) {
            throw new HttpError(409, 'saved_outline_recovery_conflict', 'This recovery identity already belongs to different saved input.');
          }
          await tx.commit(); return { thread: toThread(thread), proposal: existing, message, reused: true };
        }
        const failureResult = await new sql.Request(tx).input('song', sql.UniqueIdentifier, songId)
          .input('thread', sql.UniqueIdentifier, threadId).input('id', sql.UniqueIdentifier, recoveryContext.failureMessageId)
          .query("SELECT ContextJson FROM dbo.CoproducerMessages WITH (HOLDLOCK) WHERE SongId=@song AND ThreadId=@thread AND MessageId=@id AND Role='assistant' AND Kind='notice';");
        const failure = parseJson(failureResult.recordset[0]?.ContextJson)?.failure;
        if (!same(failure?.messageId, userMessageId) || !same(failure?.baseRevisionId, baseRevisionId)
            || stableJson(failure?.structuredProposal) !== stableJson(recoveryContext.structuredProposal)
            || recoveryContext.sourceBinding.sourceDocumentSha256 !== digest(compiled.beforeDocument)) {
          throw new HttpError(409, 'saved_outline_recovery_conflict', 'The retained proposal or source binding no longer matches.');
        }
        await assertLatestOutlineRecoveryRequest(tx, { songId, threadId, userMessageId });
      }
      if (currentRevision.document.musicalPlan && compiled.operations.some(operation => ['draft_song_composition', 'develop_connected_song'].includes(operation.type))) {
        throw new HttpError(409, 'plan_review_required', 'Use the approved-plan composition action for this Song.');
      }
      const now = new Date();
      if (currentRevision.id.toLowerCase() !== baseRevisionId.toLowerCase()) {
        const notice = await insertMessage(tx, {
          songId, threadId, role: 'assistant', kind: 'notice',
          content: 'The Song Plan changed while I was preparing this proposal. Reopen the current Plan and request a new proposal.',
          createdAt: now
        });
        await updateThreadTime(tx, threadId, now);
        await tx.commit();
        return { stale: true, currentRevision, thread: { ...toThread(thread), updatedAt: now }, message: notice };
      }

      const proposalId = durableProposalRequest ? stableUuid(`coproducer-proposal:${userMessageId.toLowerCase()}`) : recoveryProposalId || newId();
      await new sql.Request(tx)
        .input('id', sql.UniqueIdentifier, proposalId)
        .input('plan', sql.UniqueIdentifier, currentRow.PlanId)
        .input('song', sql.UniqueIdentifier, songId)
        .input('thread', sql.UniqueIdentifier, threadId)
        .input('base', sql.UniqueIdentifier, baseRevisionId)
        .input('version', sql.Int, currentRevision.revisionNumber)
        .input('status', sql.VarChar(16), 'proposed')
        .input('summary', sql.NVarChar(300), compiled.summary)
        .input('rationale', sql.NVarChar(1500), compiled.rationale)
        .input('assumptions', sql.NVarChar(sql.MAX), stableJson(compiled.assumptions))
        .input('questions', sql.NVarChar(sql.MAX), stableJson(compiled.questions))
        .input('warnings', sql.NVarChar(sql.MAX), stableJson(compiled.warnings))
        .input('operations', sql.NVarChar(sql.MAX), stableJson(compiled.operations))
        .input('beforeDocument', sql.NVarChar(sql.MAX), stableJson(compiled.beforeDocument))
        .input('afterDocument', sql.NVarChar(sql.MAX), stableJson(compiled.afterDocument))
        .input('usage', sql.NVarChar(sql.MAX), providerUsage ? stableJson(providerUsage) : null)
        .input('deployment', sql.NVarChar(120), providerDeployment)
        .input('created', sql.DateTime2(3), now)
        .query(`INSERT dbo.CoproducerProposals(ProposalId,PlanId,SongId,ThreadId,BasePlanRevisionId,BaseRevisionNumber,Status,
                    Summary,Rationale,AssumptionsJson,QuestionsJson,WarningsJson,OperationsJson,BeforeDocumentJson,AfterDocumentJson,
                    ProviderUsageJson,ProviderDeployment,AppliedPlanRevisionId,CreatedAt,UpdatedAt)
                VALUES(@id,@plan,@song,@thread,@base,@version,@status,@summary,@rationale,@assumptions,@questions,@warnings,
                    @operations,@beforeDocument,@afterDocument,@usage,@deployment,NULL,@created,@created);`);
      const compositionOperation=compiled.operations.find(operation=>operation.type==='compose_reviewed_plan');
      if(compositionOperation)await completeCompositionRunWithProposalInTransaction(tx,{songId,runId:compositionOperation.runId,reviewId:compositionOperation.reviewId,leaseToken:compositionRunLeaseToken,proposalId,planSha256:compositionOperation.planSha256,referenceSetSha256:compositionOperation.referenceSetSha256,compositionSha256:compositionOperation.compositionSha256});
      const message = await insertMessage(tx, {
        songId, threadId, proposalId, role: 'assistant', kind: 'proposal', content: assistantContent,
        ...(durableProposalRequest ? { id: stableUuid(`coproducer-proposal-message:${userMessageId.toLowerCase()}`) } : {}),
        context: {
          requestMessageId: userMessageId,
          ...(durableProposalRequest ? { durableProposalRequest } : {}),
          reviewDisposition: { keep: compiled.keep || [], changes: compiled.operations, noChange: compiled.noChange || [] },
          ...(recoveryContext ? { recoveryContext } : {})
        },
        createdAt: now
      });
      await updateThreadTime(tx, threadId, now);
      const savedThread = { ...toThread(thread), updatedAt: now };
      const savedProposal = {
        id: proposalId,
        threadId,
        songId,
        baseRevisionId,
        baseRevisionNumber: currentRevision.revisionNumber,
        status: 'proposed',
        ...compiled,
        providerUsage,
        providerDeployment,
        appliedRevisionId: null,
        appliedRevisionNumber: null,
        createdAt: now,
        updatedAt: now
      };
      await tx.commit();
      return { thread: savedThread, proposal: savedProposal, message, compositionRunCompleted:!!compositionOperation };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function getCoproducerHistory(songId) {
  return withDb(async pool => {
    const threadResult = await pool.request()
      .input('song', sql.UniqueIdentifier, songId)
      .query(`SELECT ${threadColumns} FROM dbo.CoproducerThreads WHERE SongId=@song;`);
    const thread = threadResult.recordset[0];
    if (!thread) return null;
    const [messagesResult, proposalsResult] = await Promise.all([
      pool.request()
        .input('song', sql.UniqueIdentifier, songId)
        .input('thread', sql.UniqueIdentifier, thread.ThreadId)
        .query('SELECT MessageId,ThreadId,ProposalId,Role,Kind,Content,ContextJson,CreatedAt FROM dbo.CoproducerMessages WHERE SongId=@song AND ThreadId=@thread ORDER BY CreatedAt,MessageId;'),
      pool.request()
        .input('song', sql.UniqueIdentifier, songId)
        .input('thread', sql.UniqueIdentifier, thread.ThreadId)
        .query(`SELECT ${proposalColumns} FROM dbo.CoproducerProposals p LEFT JOIN dbo.PlanRevisions a ON a.PlanId=p.PlanId AND a.PlanRevisionId=p.AppliedPlanRevisionId WHERE p.SongId=@song AND p.ThreadId=@thread ORDER BY p.CreatedAt,p.ProposalId;`)
    ]);
    return {
      thread: threadRow(thread),
      messages: messagesResult.recordset.map(messageRow).filter(message => !message.context?.audioProviderWire && !message.context?.audioProviderResponse && !message.context?.audioProviderTransportFailure),
      proposals: proposalsResult.recordset.map(proposalRow)
    };
  });
}

async function lockedProposal(tx, proposalId) {
  const result = await new sql.Request(tx)
    .input('id', sql.UniqueIdentifier, proposalId)
    .query(`SELECT ${proposalColumns},p.PlanId
            FROM dbo.CoproducerProposals p WITH (UPDLOCK,HOLDLOCK)
            LEFT JOIN dbo.PlanRevisions a ON a.PlanId=p.PlanId AND a.PlanRevisionId=p.AppliedPlanRevisionId
            WHERE p.ProposalId=@id;`);
  return result.recordset[0] || null;
}

async function proposalSongIdentity(pool, proposalId) {
  const result = await pool.request()
    .input('id', sql.UniqueIdentifier, proposalId)
    .query('SELECT SongId FROM dbo.CoproducerProposals WHERE ProposalId=@id;');
  return result.recordset[0]?.SongId || null;
}

async function markProposalStale(tx, proposal, currentRevision, content) {
  const now = new Date();
  await new sql.Request(tx)
    .input('id', sql.UniqueIdentifier, proposal.ProposalId)
    .input('updated', sql.DateTime2(3), now)
    .query("UPDATE dbo.CoproducerProposals SET Status='stale',UpdatedAt=@updated WHERE ProposalId=@id AND Status='proposed';");
  const message = await insertMessage(tx, {
    songId: proposal.SongId,
    threadId: proposal.ThreadId,
    proposalId: proposal.ProposalId,
    role: 'assistant',
    kind: 'disposition',
    content,
    createdAt: now
  });
  await updateThreadTime(tx, proposal.ThreadId, now);
  await tx.commit();
  return { stale: true, currentRevision, proposal: { ...proposalRow(proposal), status: 'stale', updatedAt: now }, message };
}

/** Attest offered musical references against their durable owner and exact notes. */
export function validateConnectedIdeaReferences({ songId, connectedSong, proposals }) {
  const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
  for (const ref of connectedSong?.source?.ideaUses || []) {
    const proposal = proposals.find(item => same(item.ProposalId, ref.proposalId) && same(item.SongId, songId));
    const available = proposal && ['proposed', 'stale'].includes(proposal.Status)
      && parseJson(proposal.OperationsJson, []).some(operation => ['create_passage', 'revise_passage'].includes(operation.type)
        && same(operation.sequenceId, ref.sequenceId) && same(operation.passage?.sequenceId, ref.sequenceId)
        && operation.passage?.contentSha256 === ref.contentSha256);
    if (!available) throw new HttpError(409, 'conversation_idea_reference_unavailable', 'An offered musical idea no longer matches this Song and its exact saved notes. Nothing was changed.');
  }
}

async function attestConnectedIdeas(tx, songId, connectedSong) {
  const refs = connectedSong?.source?.ideaUses || [];
  if (!refs.length) return;
  const result = await new sql.Request(tx)
    .input('song', sql.UniqueIdentifier, songId)
    .input('refs', sql.NVarChar(sql.MAX), stableJson(refs.map(ref => ref.proposalId)))
    .query(`SELECT SongId,ProposalId,Status,OperationsJson FROM dbo.CoproducerProposals WITH (HOLDLOCK)
            WHERE SongId=@song AND ProposalId IN (SELECT TRY_CONVERT(uniqueidentifier,value) FROM OPENJSON(@refs));`);
  validateConnectedIdeaReferences({ songId, connectedSong, proposals: result.recordset });
}

export async function applyCoproducerProposal({ proposalId, baseRevisionId, workingDraft = false, alternativeSlot, recoveryRequestMessageId = null, durableRequestMessageId = null }) {
  return withDb(async pool => {
    // Read the immutable owner before the transaction so the transaction can lock
    // SongPlan first, matching normal Plan revision writes and their stale trigger.
    const songId = await proposalSongIdentity(pool, proposalId);
    if (!songId) return { missing: true };
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const currentResult = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .query(currentPlanQuery(true));
      const currentRow = currentResult.recordset[0];
      const currentRevision = currentRow ? revision(currentRow) : null;
      const proposal = await lockedProposal(tx, proposalId);
      if (!proposal || proposal.SongId.toLowerCase() !== songId.toLowerCase()) {
        await tx.rollback();
        return { missing: true };
      }
      const storedProposal = proposalRow(proposal);
      if (storedProposal.baseRevisionId.toLowerCase() !== baseRevisionId.toLowerCase()) {
        await tx.commit();
        return { wrongBaseRevision: true, proposal: storedProposal };
      }
      if (storedProposal.status === 'stale') {
        await tx.commit();
        return { stale: true, currentRevision, proposal: storedProposal };
      }
      if (storedProposal.status !== 'proposed') {
        await tx.commit();
        return { notActionable: true, proposal: storedProposal };
      }
      if (!currentRevision || currentRevision.id.toLowerCase() !== storedProposal.baseRevisionId.toLowerCase()) {
        return markProposalStale(tx, proposal, currentRevision, 'The Song Plan changed, so this proposal is now stale and cannot be applied.');
      }
      if (durableRequestMessageId) {
        const lineage = await new sql.Request(tx).input('proposal', sql.UniqueIdentifier, proposalId)
          .query("SELECT ContextJson FROM dbo.CoproducerMessages WHERE ProposalId=@proposal AND Kind='proposal';");
        const binding = parseJson(lineage.recordset[0]?.ContextJson)?.durableProposalRequest;
        if (binding?.version !== 1 || binding.requestMessageId !== durableRequestMessageId.toLowerCase()
            || proposalId.toLowerCase() !== stableUuid(`coproducer-proposal:${durableRequestMessageId.toLowerCase()}`)) {
          throw new HttpError(409, 'coproducer_request_binding_changed', 'The automatic draft save does not match this durable request.');
        }
        await assertLatestOutlineRecoveryRequest(tx, { songId, threadId: storedProposal.threadId, userMessageId: durableRequestMessageId });
      }
      if (recoveryRequestMessageId) {
        const lineage = await new sql.Request(tx).input('proposal', sql.UniqueIdentifier, proposalId)
          .query("SELECT ContextJson FROM dbo.CoproducerMessages WHERE ProposalId=@proposal AND Kind='proposal';");
        const context = parseJson(lineage.recordset[0]?.ContextJson)?.recoveryContext;
        if (context?.kind !== 'saved_outline_recovery' || context.requestMessageId !== recoveryRequestMessageId.toLowerCase()) {
          throw new HttpError(409, 'saved_outline_recovery_conflict', 'The saved response recovery lineage does not match.');
        }
        await assertLatestOutlineRecoveryRequest(tx, { songId, threadId: storedProposal.threadId, userMessageId: recoveryRequestMessageId });
      }
      if (!storedProposal.operations.length) {
        await tx.commit();
        return { noChanges: true, proposal: storedProposal };
      }
      const beforeDocument = validateSongPlanDocument(storedProposal.beforeDocument);
      let afterDocument = validateSongPlanDocument(storedProposal.afterDocument);
      if (stableJson(beforeDocument) !== stableJson(currentRevision.document)) {
        return markProposalStale(tx, proposal, currentRevision, 'The proposal snapshot does not match the current Song Plan and cannot be applied.');
      }
      validateConversationProposalIntegrity({
        beforeDocument,
        afterDocument,
        operations: storedProposal.operations,
        baseRevisionId: storedProposal.baseRevisionId
      });
      assertSongRevisionPreservation(beforeDocument,afterDocument);
      validateStoredCompositionProposal({
        beforeDocument,
        afterDocument,
        operations: storedProposal.operations,
        baseRevisionId: storedProposal.baseRevisionId
      });
      if(storedProposal.operations.some(operation=>operation.type==='assign_part_performer')){
        const catalog=await loadPerformanceCatalog();
        validateStoredPerformerAssignments({beforeDocument,afterDocument,operations:storedProposal.operations,baseRevisionId:storedProposal.baseRevisionId,profiles:catalog.profiles});
      }
      const alternativeSet=storedProposal.operations.find(operation=>operation.type==='rational_composition_alternatives');
      if(alternativeSet){
        if(workingDraft)throw new HttpError(409,'alternative_choice_required','Musical alternatives cannot be applied automatically.');
        afterDocument=chooseRationalAlternative({beforeDocument,afterDocument,operations:storedProposal.operations,baseRevisionId:storedProposal.baseRevisionId,slot:alternativeSlot});
        assertSongRevisionPreservation(beforeDocument,afterDocument);
      }else if(alternativeSlot!==undefined)throw new HttpError(400,'invalid_alternative_choice','This proposal has no A/B/C alternatives.');
      const reviewedComposition = storedProposal.operations.find(operation => operation.type === 'compose_reviewed_plan');
      if (reviewedComposition) await attestReviewedCompositionInTransaction(tx, proposal.SongId.toLowerCase(), reviewedComposition);
      await attestConnectedIdeas(tx, proposal.SongId, afterDocument.conversationDraft?.connectedSong);
      const invalidPlanAsset = await validateSongPlanAssetsInTransaction({ tx, songId: proposal.SongId, document: afterDocument });
      if (invalidPlanAsset) {
        await tx.rollback();
        return { invalidPlanAsset };
      }
      const invalidPlanContext = await validateSongPlanContextReferencesInTransaction({ tx, songId: proposal.SongId, document: afterDocument });
      if (invalidPlanContext) {
        await tx.rollback();
        return { invalidPlanContext };
      }

      const now = new Date();
      const revisionId = newId();
      const revisionNumber = currentRevision.revisionNumber + 1;
      const compositionEdit = storedProposal.operations.find(operation => operation.type === 'edit_upper_acoustic_pitches'
        || operation.type === 'edit_connected_song_pitches' || operation.type === 'edit_connected_song_rhythm' || isBoundedCompositionOperation(operation.type));
      if (compositionEdit?.type === 'edit_connected_song_pitches' || compositionEdit?.type === 'edit_connected_song_rhythm') markConnectedSongEditApplied(afterDocument, compositionEdit, proposalId, revisionId);
      else if (compositionEdit) markCompositionEditApplied(afterDocument, compositionEdit, proposalId, revisionId);
      supersedeAppliedProduction(beforeDocument,afterDocument,{baseRevisionId:currentRevision.id});
      if(beforeDocument.rootDependencies)afterDocument.rootDependencies=rebindSongRootDependencies(beforeDocument,afterDocument);
      afterDocument = validateSongPlanDocument(afterDocument);
      assertSongRevisionPreservation(beforeDocument,afterDocument);
      await assertSongPlanProductionArchiveInTransaction({tx,Sql:sql,songId:proposal.SongId,currentPlan:{songPlanId:currentRow.PlanId,currentRevision},document:afterDocument});
      await new sql.Request(tx)
        .input('revision', sql.UniqueIdentifier, revisionId)
        .input('plan', sql.UniqueIdentifier, currentRow.PlanId)
        .input('version', sql.Int, revisionNumber)
        .input('parent', sql.UniqueIdentifier, currentRevision.id)
        .input('schemaVersion', sql.SmallInt, afterDocument.schemaVersion)
        .input('document', sql.NVarChar(sql.MAX), stableJson(afterDocument))
        .input('origin', sql.NVarChar(32), 'future_ai_proposal')
        .input('summary', sql.NVarChar(1000), storedProposal.summary)
        .input('now', sql.DateTime2(3), now)
        .query(`INSERT dbo.PlanRevisions(PlanRevisionId,PlanId,VersionNumber,ParentRevisionId,SchemaVersion,DocumentJson,Origin,Summary,RestoreFromRevisionId,CreatedAt)
                VALUES(@revision,@plan,@version,@parent,@schemaVersion,@document,@origin,@summary,NULL,@now);`);
      await new sql.Request(tx)
        .input('plan', sql.UniqueIdentifier, currentRow.PlanId)
        .input('revision', sql.UniqueIdentifier, revisionId)
        .input('now', sql.DateTime2(3), now)
        .query('UPDATE dbo.SongPlans SET CurrentRevisionId=@revision,UpdatedAt=@now WHERE PlanId=@plan;');
      await new sql.Request(tx)
        .input('proposal', sql.UniqueIdentifier, proposalId)
        .input('revision', sql.UniqueIdentifier, revisionId)
        .input('updated', sql.DateTime2(3), now)
        .query("UPDATE dbo.CoproducerProposals SET Status='applied',AppliedPlanRevisionId=@revision,UpdatedAt=@updated WHERE ProposalId=@proposal AND AppliedPlanRevisionId IS NULL;");
      const message = await insertMessage(tx, {
        songId: proposal.SongId,
        threadId: proposal.ThreadId,
        proposalId,
        role: 'assistant',
        kind: 'disposition',
        content: workingDraft
          ? storedProposal.operations.some(op => op.type === 'develop_connected_song')
            ? `Connected musical draft saved automatically as revision ${revisionNumber}. Listen to the whole journey or jump to a section. These notes are suggestions; nothing has been marked as kept.`
            : `Working outline saved automatically as Plan revision ${revisionNumber}. The song is not fully composed; musical sketches still need review.`
          : alternativeSet?`Alternative ${alternativeSlot} applied as Plan revision ${revisionNumber}. The source and all siblings remain in history.`:`Proposal applied as Plan revision ${revisionNumber}.`,
        context: alternativeSet?{alternativeDecision:{slot:alternativeSlot,sourcePlanRevisionId:storedProposal.baseRevisionId,sourceCompositionSha256:alternativeSet.baseCompositionSha256,chosenCompositionSha256:alternativeSet.variants.find(item=>item.slot===alternativeSlot).compositionSha256}}:workingDraft ? { saveDisposition: 'working_draft', userAccepted: false } : null,
        createdAt: now
      });
      await updateThreadTime(tx, proposal.ThreadId, now);
      const newRevision = {
        id: revisionId,
        songPlanId: currentRow.PlanId,
        revisionNumber,
        parentRevisionId: currentRevision.id,
        schemaVersion: afterDocument.schemaVersion,
        document: afterDocument,
        origin: 'future_ai_proposal',
        summary: storedProposal.summary,
        restoreFromRevisionId: null,
        createdAt: now
      };
      const plan = {
        songPlanId: currentRow.PlanId,
        songId: proposal.SongId,
        createdAt: currentRow.PlanCreatedAt,
        updatedAt: now,
        undoTarget: currentRevision,
        currentRevision: newRevision
      };
      const updatedProposal = {
        ...storedProposal,
        status: 'applied',
        saveDisposition: workingDraft && storedProposal.operations.some(op => op.type === 'develop_connected_song') ? 'working_draft' : null,
        appliedRevisionId: revisionId,
        appliedRevisionNumber: revisionNumber,
        updatedAt: now
      };
      await tx.commit();
      return { proposal: updatedProposal, plan, message };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function dismissCoproducerProposal({ proposalId, message: note = null }) {
  return withDb(async pool => {
    const songId = await proposalSongIdentity(pool, proposalId);
    if (!songId) return { missing: true };
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const currentResult = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .query(currentPlanQuery(true));
      const currentRevision = currentResult.recordset[0] ? revision(currentResult.recordset[0]) : null;
      const proposal = await lockedProposal(tx, proposalId);
      if (!proposal || proposal.SongId.toLowerCase() !== songId.toLowerCase()) {
        await tx.rollback();
        return { missing: true };
      }
      const storedProposal = proposalRow(proposal);
      if (storedProposal.status === 'stale') {
        await tx.commit();
        return { stale: true, currentRevision, proposal: storedProposal };
      }
      if (storedProposal.status !== 'proposed') {
        await tx.commit();
        return { notActionable: true, proposal: storedProposal };
      }
      if (!currentRevision || currentRevision.id.toLowerCase() !== storedProposal.baseRevisionId.toLowerCase()) {
        return markProposalStale(tx, proposal, currentRevision, 'The Song Plan changed, so this proposal is now stale and cannot be dismissed as pending.');
      }
      const now = new Date();
      await new sql.Request(tx)
        .input('proposal', sql.UniqueIdentifier, proposalId)
        .input('updated', sql.DateTime2(3), now)
        .query("UPDATE dbo.CoproducerProposals SET Status='dismissed',UpdatedAt=@updated WHERE ProposalId=@proposal AND Status='proposed';");
      const content = note ? `Proposal dismissed. Note: ${note}` : 'Proposal dismissed.';
      const savedMessage = await insertMessage(tx, {
        songId: proposal.SongId,
        threadId: proposal.ThreadId,
        proposalId,
        role: 'assistant',
        kind: 'disposition',
        content,
        createdAt: now
      });
      await updateThreadTime(tx, proposal.ThreadId, now);
      const updatedProposal = { ...storedProposal, status: 'dismissed', updatedAt: now };
      await tx.commit();
      return { proposal: updatedProposal, message: savedMessage };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

/** Lightweight action/request journal lookup. Does not replay or validate Plan history. */
export async function listConversationAudioRecords(songId, { database = withDb, Sql = sql } = {}) {
  return database(async pool => {
    const result = await new Sql.Request(pool).input('song', Sql.UniqueIdentifier, songId)
      .query(`SELECT MessageId,ThreadId,ProposalId,Role,Kind,Content,ContextJson,CreatedAt
        FROM dbo.CoproducerMessages WHERE SongId=@song AND
        (JSON_VALUE(ContextJson,'$.audioExecution')='true'
         OR (JSON_VALUE(ContextJson,'$.audioExecution')='false' AND JSON_VALUE(ContextJson,'$.compositionExecution') IN ('score_only','planning_only'))
         OR JSON_VALUE(ContextJson,'$.conversationAudio')='true'
         OR JSON_VALUE(ContextJson,'$.requestMessageId') IS NOT NULL
         OR JSON_VALUE(ContextJson,'$.failure.stage')='proposal_validation')
        ORDER BY CreatedAt,MessageId;`);
    return result.recordset.map(messageRow);
  });
}

/** Durable contextual action inventory for the background supervisor. Its cursor
 * is just a bounded read position, never permission to repeat provider work. */
export async function listUnfinishedConversationAudioActions({ limit = 16, cursor = null } = {}, { database = withDb, Sql = sql } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 64) throw new HttpError(400, 'invalid_conversation_action_page', 'Use a page size from 1 to 64.');
  const cursorTime = cursor ? new Date(cursor.createdAt) : new Date('0001-01-01T00:00:00.000Z');
  const cursorId = cursor ? requireUuid(cursor.id, 'cursor.id') : '00000000-0000-1000-8000-000000000000';
  if (!Number.isFinite(cursorTime.getTime())) throw new HttpError(400, 'invalid_conversation_action_page', 'The action cursor time is invalid.');
  return database(async pool => {
    const result = await new Sql.Request(pool).input('limit', Sql.Int, limit).input('time', Sql.DateTime2(3), cursorTime).input('id', Sql.UniqueIdentifier, cursorId)
      .query(`SELECT TOP (@limit) m.SongId,m.MessageId,m.ThreadId,m.ProposalId,m.Role,m.Kind,m.Content,m.ContextJson,m.CreatedAt,
          COALESCE(observation.MessageId,epoch.MessageId,m.MessageId) AS OutcomeEpoch,epoch.MessageId AS OwnerResumeId,epoch.ContextJson AS OwnerResumeContextJson
        FROM dbo.CoproducerMessages m
        OUTER APPLY (SELECT TOP (1) resumed.MessageId,resumed.ContextJson FROM dbo.CoproducerMessages resumed
          WHERE resumed.SongId=m.SongId
            AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(resumed.ContextJson,'$.conversationAudioResume.actionId'))=TRY_CONVERT(uniqueidentifier,JSON_VALUE(m.ContextJson,'$.audioAction.id'))
          ORDER BY resumed.CreatedAt DESC,resumed.MessageId DESC) epoch
        OUTER APPLY (SELECT TOP (1) observed.MessageId FROM dbo.CoproducerMessages observed
          WHERE observed.SongId=m.SongId
            AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(observed.ContextJson,'$.conversationAudioObservation.actionId'))=TRY_CONVERT(uniqueidentifier,JSON_VALUE(m.ContextJson,'$.audioAction.id'))
            AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(observed.ContextJson,'$.conversationAudioObservation.ownerOutcomeEpoch'))=COALESCE(epoch.MessageId,m.MessageId)
            AND JSON_VALUE(observed.ContextJson,'$.conversationAudioObservation.wake')='true'
          ORDER BY observed.CreatedAt DESC,observed.MessageId DESC) observation
        WHERE m.Role='assistant' AND m.Kind='notice'
          AND JSON_VALUE(m.ContextJson,'$.audioAction.input.type') IN ('contextual_part','recorded_passage_replacement','production_stages','delegated_composition','audio_plan')
          AND (m.CreatedAt>@time OR (m.CreatedAt=@time AND m.MessageId>@id))
          AND NOT EXISTS (SELECT 1 FROM dbo.CoproducerMessages outcome WHERE outcome.SongId=m.SongId
            AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(outcome.ContextJson,'$.conversationAudioOutcome.actionId'))=TRY_CONVERT(uniqueidentifier,JSON_VALUE(m.ContextJson,'$.audioAction.id'))
            AND (JSON_VALUE(outcome.ContextJson,'$.conversationAudioOutcome.status') IN ('succeeded','failed','cancelled')
              OR (JSON_VALUE(outcome.ContextJson,'$.conversationAudioOutcome.status') IN ('blocked','outcome_unknown')
                AND (TRY_CONVERT(uniqueidentifier,JSON_VALUE(outcome.ContextJson,'$.conversationAudioOutcome.outcomeEpoch'))=COALESCE(observation.MessageId,epoch.MessageId,m.MessageId)
                  OR (JSON_VALUE(outcome.ContextJson,'$.conversationAudioOutcome.outcomeEpoch') IS NULL
                    AND observation.MessageId IS NULL AND NOT EXISTS (SELECT 1 FROM dbo.CoproducerMessages resumed WHERE resumed.SongId=m.SongId
                      AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(resumed.ContextJson,'$.conversationAudioResume.actionId'))=TRY_CONVERT(uniqueidentifier,JSON_VALUE(m.ContextJson,'$.audioAction.id'))
                      AND resumed.CreatedAt>outcome.CreatedAt))))))
        ORDER BY m.CreatedAt,m.MessageId;`);
    const rows = result.recordset.map(row => ({ ...messageRow(row), outcomeEpoch: requireUuid(row.OutcomeEpoch ?? row.MessageId,'outcomeEpoch'),ownerResumeId:row.OwnerResumeId?requireUuid(row.OwnerResumeId,'ownerResumeId'):null,ownerResumeContext:typeof row.OwnerResumeContextJson==='string'?JSON.parse(row.OwnerResumeContextJson):row.OwnerResumeContextJson }));
    const last = rows.at(-1);
    return { items: rows.map(record => ({ action: record.context.audioAction, threadId: record.threadId, outcomeEpoch: record.outcomeEpoch,...(record.ownerResumeContext?.audioPlanOwnerContinuation?{audioPlanOwnerContinuation:{resumeId:record.ownerResumeId,grant:record.ownerResumeContext.audioPlanOwnerContinuation}}:{}) })),
      nextCursor: rows.length === limit ? { createdAt: new Date(last.createdAt).toISOString(), id: last.id } : null };
  });
}

/** One bounded read-only watch per parked child and real owner-resume epoch.
 * Internal observation notices never become owner Continue authority. The same
 * parent can reach several children without losing subsequent completion watches. */
export async function listParkedConversationAudioChildren({ limit = 16, cursor = null } = {}, { database = withDb, Sql = sql } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 16) throw new HttpError(400, 'invalid_conversation_observation_page', 'Use an observation page size from 1 to 16.');
  const cursorTime = cursor ? new Date(cursor.createdAt) : new Date('0001-01-01T00:00:00.000Z');
  const cursorId = cursor ? requireUuid(cursor.id, 'cursor.id') : '00000000-0000-1000-8000-000000000000';
  if (!Number.isFinite(cursorTime.getTime())) throw new HttpError(400, 'invalid_conversation_observation_page', 'The observation cursor time is invalid.');
  return database(async pool => {
    const result = await new Sql.Request(pool).input('limit', Sql.Int, limit).input('time', Sql.DateTime2(3), cursorTime).input('id', Sql.UniqueIdentifier, cursorId)
      .query(`SELECT TOP (@limit) m.SongId,m.MessageId,m.ThreadId,m.ProposalId,m.Role,m.Kind,m.Content,m.ContextJson,m.CreatedAt,
          COALESCE(owner.MessageId,m.MessageId) AS OwnerOutcomeEpoch,COALESCE(owner.CreatedAt,m.CreatedAt) AS OwnerEpochCreatedAt,
          parked.MessageId AS ParkedOutcomeId,parked.ContextJson AS ParkedContextJson
        FROM dbo.CoproducerMessages m
        OUTER APPLY (SELECT TOP (1) resumed.MessageId,resumed.CreatedAt FROM dbo.CoproducerMessages resumed
          WHERE resumed.SongId=m.SongId
            AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(resumed.ContextJson,'$.conversationAudioResume.actionId'))=TRY_CONVERT(uniqueidentifier,JSON_VALUE(m.ContextJson,'$.audioAction.id'))
          ORDER BY resumed.CreatedAt DESC,resumed.MessageId DESC) owner
        OUTER APPLY (SELECT TOP (1) observed.MessageId FROM dbo.CoproducerMessages observed
          WHERE observed.SongId=m.SongId
            AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(observed.ContextJson,'$.conversationAudioObservation.actionId'))=TRY_CONVERT(uniqueidentifier,JSON_VALUE(m.ContextJson,'$.audioAction.id'))
            AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(observed.ContextJson,'$.conversationAudioObservation.ownerOutcomeEpoch'))=COALESCE(owner.MessageId,m.MessageId)
            AND JSON_VALUE(observed.ContextJson,'$.conversationAudioObservation.wake')='true'
          ORDER BY observed.CreatedAt DESC,observed.MessageId DESC) observation
        CROSS APPLY (SELECT TOP (1) outcome.MessageId,outcome.ContextJson FROM dbo.CoproducerMessages outcome
          WHERE outcome.SongId=m.SongId
            AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(outcome.ContextJson,'$.conversationAudioOutcome.actionId'))=TRY_CONVERT(uniqueidentifier,JSON_VALUE(m.ContextJson,'$.audioAction.id'))
            AND JSON_VALUE(outcome.ContextJson,'$.conversationAudioOutcome.status') IN ('blocked','outcome_unknown')
            AND (TRY_CONVERT(uniqueidentifier,JSON_VALUE(outcome.ContextJson,'$.conversationAudioOutcome.outcomeEpoch'))=COALESCE(observation.MessageId,owner.MessageId,m.MessageId)
              OR (JSON_VALUE(outcome.ContextJson,'$.conversationAudioOutcome.outcomeEpoch') IS NULL AND owner.MessageId IS NULL AND observation.MessageId IS NULL))
          ORDER BY outcome.CreatedAt DESC,outcome.MessageId DESC) parked
        WHERE m.Role='assistant' AND m.Kind='notice' AND JSON_VALUE(m.ContextJson,'$.audioAction.input.type')='audio_plan'
          AND (m.CreatedAt>@time OR (m.CreatedAt=@time AND m.MessageId>@id))
          AND NOT EXISTS (SELECT 1 FROM dbo.CoproducerMessages terminal WHERE terminal.SongId=m.SongId
            AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(terminal.ContextJson,'$.conversationAudioOutcome.actionId'))=TRY_CONVERT(uniqueidentifier,JSON_VALUE(m.ContextJson,'$.audioAction.id'))
            AND JSON_VALUE(terminal.ContextJson,'$.conversationAudioOutcome.status') IN ('succeeded','failed','cancelled'))
          AND NOT EXISTS (SELECT 1 FROM dbo.CoproducerMessages closed WHERE closed.SongId=m.SongId
            AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(closed.ContextJson,'$.conversationAudioObservation.actionId'))=TRY_CONVERT(uniqueidentifier,JSON_VALUE(m.ContextJson,'$.audioAction.id'))
            AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(closed.ContextJson,'$.conversationAudioObservation.ownerOutcomeEpoch'))=COALESCE(owner.MessageId,m.MessageId)
            AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(closed.ContextJson,'$.conversationAudioObservation.parkedOutcomeId'))=parked.MessageId)
        ORDER BY m.CreatedAt,m.MessageId;`);
    const rows = result.recordset.map(row => ({ ...messageRow(row), ownerOutcomeEpoch: requireUuid(row.OwnerOutcomeEpoch, 'ownerOutcomeEpoch'),
      ownerEpochCreatedAt: new Date(row.OwnerEpochCreatedAt).toISOString(), parkedOutcomeId: requireUuid(row.ParkedOutcomeId, 'parkedOutcomeId'),
      parkedOutcome: JSON.parse(row.ParkedContextJson).conversationAudioOutcome }));
    const last = rows.at(-1);
    return { items: rows.map(row => ({ action: row.context.audioAction, threadId: row.threadId, ownerOutcomeEpoch: row.ownerOutcomeEpoch,
      ownerEpochCreatedAt: row.ownerEpochCreatedAt, parkedOutcomeId: row.parkedOutcomeId, parkedOutcome: row.parkedOutcome })),
      nextCursor: rows.length === limit ? { createdAt: new Date(last.createdAt).toISOString(), id: last.id } : null };
  });
}

// The explicit outcome projection omits top-level read clocks. Nested output
// timestamps remain untouched because they may be meaningful provenance.
const outcomeUuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function canonicalOutcomeValue(value,key='') {
  if(value instanceof Date)return value.toISOString();
  if(Array.isArray(value)){
    const values=value.map(item=>canonicalOutcomeValue(item,key.endsWith('Ids')?key.slice(0,-1):key));
    return key==='takeIds'?values.slice().sort():values;
  }
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value)
    .filter(([,item])=>item!==undefined)
    .map(([name,item])=>[name,canonicalOutcomeValue(item,name)]));
  if(typeof value==='string'){
    if((key==='id'||key.endsWith('Id'))&&outcomeUuidPattern.test(value))return value.toLowerCase();
    if(key==='contentUrl')return value.replace(/^(\/control\/v1\/assets\/)([0-9a-f-]{36})(\/content)$/i,(_,prefix,id,suffix)=>`${prefix}${id.toLowerCase()}${suffix}`);
  }
  return value;
}
function childObservationState(state) {
  return { error: state?.error ? { code: state.error.code ?? null, message: state.error.message ?? null } : null,
    canContinue: state?.canContinue === true, sourceTimingAvailable: state?.sourceTimingAvailable === true,
    sourceTimingChoice: state?.sourceTimingChoice ?? null, tempoConflict: state?.tempoConflict ?? null,
    ...(state?.musicalRecovery ? {musicalRecovery: {
      kind: state.musicalRecovery.kind, stepId: state.musicalRecovery.stepId,
      receiptSha256: state.musicalRecovery.receiptSha256,
      providerDispatchAllowed: state.musicalRecovery.providerDispatchAllowed === false ? false : null
    }} : {}),
    ...(state?.sourceReviewPreviewRecovery ? {sourceReviewPreviewRecovery: {
      previewId: state.sourceReviewPreviewRecovery.previewId, kind: state.sourceReviewPreviewRecovery.kind,
      receiptSha256: state.sourceReviewPreviewRecovery.receiptSha256,
      providerDispatchAllowed: state.sourceReviewPreviewRecovery.providerDispatchAllowed === false ? false : null
    }} : {}),
    ...(state?.sourceSoundCandidateRecovery ? {sourceSoundCandidateRecovery: {
      candidateId: state.sourceSoundCandidateRecovery.candidateId, kind: state.sourceSoundCandidateRecovery.kind,
      receiptSha256: state.sourceSoundCandidateRecovery.receiptSha256,
      providerDispatchAllowed: state.sourceSoundCandidateRecovery.providerDispatchAllowed === false ? false : null
    }} : {}) };
}
export function conversationAudioObservationSignature(state, childId = null) {
  const value = canonicalOutcomeValue({ status: state?.status === 'kept' ? 'succeeded' : state?.status,
    output: state?.output ?? null, blocker: state?.blocker ?? null, ...childObservationState(state),
    observedChildId: state?.observedChildId ?? childId });
  return createHash('sha256').update(stableJson(value)).digest('hex');
}

export async function recordConversationAudioOutcome({ action, threadId, state, outcomeEpoch }) {
  if (!['succeeded', 'failed', 'cancelled', 'blocked', 'outcome_unknown'].includes(state?.status)) return null;
  const scoreReceipt = state.scoreMaterialReceipt;
  const scoreComplete = action.input?.type === 'delegated_composition' && action.executionIntent === 'score_only'
    && state.executionIntent === 'score_only' && !state.output && !(state.outputs?.length) && state.stage === 'score_saved' && state.draftSaved === true
    && scoreReceipt?.version === 'canonical-score-completion-v1' && scoreReceipt.admissionSha256 === action.input.admissionSha256
    && [scoreReceipt.authoritySha256, scoreReceipt.materialSha256, scoreReceipt.publishedDocumentSha256].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
    && scoreReceipt.publishedRevisionId === state.materialRevisionId && scoreReceipt.publishedRevisionId === state.draftMaterial?.publishedRevisionId;
  if (state.status === 'succeeded' && !state.output && !scoreComplete && !(action.input?.type === 'production_stages' && Array.isArray(state.outputs) && state.outputs.length === state.requiredChildren && state.completedChildren === state.requiredChildren)) throw new HttpError(409, 'conversation_audio_output_unconfirmed', 'A completed action needs every required saved output.');
  const actionId=requireUuid(action.id,'action.id'),songId=requireUuid(action.songId,'songId'),thread=requireUuid(threadId,'threadId');
  // Supervisor discovery captures the latest durable resume message. A delayed
  // observation from an earlier epoch cannot close a newer continuation.
  const epoch=requireUuid(outcomeEpoch??stableUuid(`conversation-audio-notice:${actionId}`),'outcomeEpoch');
  const observedChildId = action.input?.type === 'audio_plan'
    ? state.steps?.find(step => step.id === state.activeStepId)?.actionId ?? null : null;
  const outcome = canonicalOutcomeValue({ actionId, outcomeEpoch:epoch, status: state.status, output: state.output ?? null,
    ...(scoreComplete ? {executionIntent: 'score_only', scoreMaterialReceipt: scoreReceipt} : {}),
    ...(action.input?.type === 'audio_plan' ? childObservationState(state) : {}),
    ...(observedChildId ? { observedChildId: requireUuid(observedChildId, 'observedChildId') } : {}), ...(action.input?.type === 'production_stages' ? { outputs: state.outputs ?? [], requiredChildren: state.requiredChildren, completedChildren: state.completedChildren } : {}), blocker: state.blocker ?? null,
    ...(action.input?.type === 'recorded_passage_replacement' ? { replacement: state.replacement ?? null, retainedCandidate: state.retainedCandidate ?? null } : {}) });
  const content=state.status === 'succeeded' ? scoreComplete ? `${action.label}: the editable score is saved in this Song. No recording was requested or generated.` : `${action.label}: the candidate recording is saved for listening.` : `${action.label}: ${state.blocker || state.status}.`;
  const context={ conversationAudio: true, requestMessageId: requireUuid(action.requestMessageId,'requestMessageId'), conversationAudioOutcome: outcome };
  const payloadSha256=createHash('sha256').update(stableJson({content,context})).digest('hex');
  // Versioned, content-bound identity preserves old audit notices unchanged.
  // Repeated identical observations are idempotent; changed outcomes are new
  // receipts, including the same blocked reason after an explicit new resume.
  return recordCoproducerNotice({ songId, threadId:thread,
    messageId: stableUuid(`conversation-audio-outcome:v2:${songId}:${thread}:${actionId}:${epoch}:${payloadSha256}`), content, context });
}

// Read the exact owner wake and its effective parked epoch without scheduling work.
export async function inspectSourceSoundWake({songId,actionId,threadId,requestMessageId,receiptId}, {database=withDb,Sql=sql}={}) {
 const expectedId=stableUuid(`audio-plan-sound-resume:${receiptId}`);
 return database(async pool=>{
  const rows=await new Sql.Request(pool).input('song',Sql.UniqueIdentifier,requireUuid(songId,'songId')).input('action',Sql.UniqueIdentifier,requireUuid(actionId,'actionId')).input('expected',Sql.UniqueIdentifier,expectedId).input('initial',Sql.UniqueIdentifier,stableUuid(`conversation-audio-notice:${actionId}`))
   .query(`WITH owner AS (SELECT TOP(1) MessageId,ThreadId,ContextJson,CreatedAt FROM dbo.CoproducerMessages WHERE SongId=@song AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ContextJson,'$.conversationAudioResume.actionId'))=@action ORDER BY CreatedAt DESC,MessageId DESC),
    observation AS (SELECT TOP(1) MessageId,ThreadId,ContextJson,CreatedAt FROM dbo.CoproducerMessages WHERE SongId=@song AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ContextJson,'$.conversationAudioObservation.actionId'))=@action AND JSON_VALUE(ContextJson,'$.conversationAudioObservation.wake')='true' AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ContextJson,'$.conversationAudioObservation.ownerOutcomeEpoch'))=COALESCE((SELECT MessageId FROM owner),@initial) ORDER BY CreatedAt DESC,MessageId DESC),
    parked AS (SELECT TOP(1) MessageId,ThreadId,ContextJson,CreatedAt FROM dbo.CoproducerMessages WHERE SongId=@song AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ContextJson,'$.conversationAudioOutcome.actionId'))=@action AND JSON_VALUE(ContextJson,'$.conversationAudioOutcome.status') IN ('blocked','outcome_unknown') AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ContextJson,'$.conversationAudioOutcome.outcomeEpoch'))=COALESCE((SELECT MessageId FROM observation),(SELECT MessageId FROM owner),@initial) ORDER BY CreatedAt DESC,MessageId DESC),
    terminal AS (SELECT TOP(1) MessageId,ThreadId,ContextJson,CreatedAt FROM dbo.CoproducerMessages WHERE SongId=@song AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ContextJson,'$.conversationAudioOutcome.actionId'))=@action AND JSON_VALUE(ContextJson,'$.conversationAudioOutcome.status') IN ('succeeded','failed','cancelled') ORDER BY CreatedAt DESC,MessageId DESC)
    SELECT MessageId,ThreadId,ContextJson,CreatedAt FROM dbo.CoproducerMessages WHERE SongId=@song AND MessageId=@expected
    UNION SELECT * FROM owner UNION SELECT * FROM observation UNION SELECT * FROM parked UNION SELECT * FROM terminal ORDER BY CreatedAt DESC,MessageId DESC;`);
  const values=rows.recordset.map(r=>({id:requireUuid(r.MessageId,'messageId'),threadId:requireUuid(r.ThreadId,'threadId'),context:typeof r.ContextJson==='string'?JSON.parse(r.ContextJson):r.ContextJson,createdAt:new Date(r.CreatedAt).toISOString()}));
  const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
  const existing=values.find(r=>eq(r.id,expectedId));
  if(existing){const c=existing.context;if(!eq(existing.threadId,threadId)||stableJson(c)!==stableJson({conversationAudio:true,requestMessageId,conversationAudioResume:{actionId,observedStatus:'blocked'},sourceSoundReceiptId:receiptId}))throw new HttpError(409,'audio_plan_wake_identity_changed','The exact retained wake belongs to different work.');}
  const owner=values.find(r=>eq(r.context?.conversationAudioResume?.actionId,actionId))??{id:stableUuid(`conversation-audio-notice:${actionId}`)};
  const observed=owner&&values.find(r=>r.context?.conversationAudioObservation?.wake===true&&eq(r.context.conversationAudioObservation.ownerOutcomeEpoch,owner.id));
  const epoch=observed??owner;
  const terminal=values.find(r=>['succeeded','failed','cancelled'].includes(r.context?.conversationAudioOutcome?.status));
  const parked=!terminal&&epoch&&values.find(r=>['blocked','outcome_unknown'].includes(r.context?.conversationAudioOutcome?.status)&&eq(r.context.conversationAudioOutcome.outcomeEpoch,epoch.id));
  return {expectedId,wakeConfirmed:Boolean(existing),ownerEpoch:owner?.id??null,effectiveEpoch:epoch?.id??null,parked:parked?{messageId:parked.id,createdAt:parked.createdAt,status:parked.context.conversationAudioOutcome.status,ownerEpoch:owner.id,effectiveEpoch:epoch.id}:null};
 });
}

/** Read-only bounded discovery from the existing request journal. A marker
 * without a Blob admission never grants dispatch authority. */
export async function listUnfinishedCoproducerProposals({ limit = 16, cursor = null } = {}, { database = withDb, Sql = sql } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 64) throw new HttpError(400, 'invalid_coproducer_page', 'Invalid planner request page.');
  const time = cursor ? new Date(cursor.createdAt) : new Date('0001-01-01T00:00:00.000Z');
  const id = cursor ? requireUuid(cursor.id, 'cursor.id') : '00000000-0000-1000-8000-000000000000';
  if (!Number.isFinite(time.getTime())) throw new HttpError(400, 'invalid_coproducer_page', 'Invalid planner cursor.');
  return database(async pool => {
    const result = await new Sql.Request(pool).input('limit', Sql.Int, limit).input('time', Sql.DateTime2(3), time).input('id', Sql.UniqueIdentifier, id)
      .query(`SELECT TOP (@limit) m.SongId,m.MessageId,m.ThreadId,m.ProposalId,m.Role,m.Kind,m.Content,m.ContextJson,m.CreatedAt
        FROM dbo.CoproducerMessages m
        WHERE m.Role='user' AND m.Kind='request' AND JSON_VALUE(m.ContextJson,'$.proposalExecutionVersion')='1'
          AND (m.CreatedAt>@time OR (m.CreatedAt=@time AND m.MessageId>@id))
          AND (EXISTS (SELECT 1 FROM dbo.CoproducerMessages a WHERE a.SongId=m.SongId
              AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(a.ContextJson,'$.requestMessageId'))=m.MessageId
              AND JSON_VALUE(a.ContextJson,'$.coproducerProposalAdmission.version')='1')
            OR NOT EXISTS (SELECT 1 FROM dbo.CoproducerMessages child WHERE child.SongId=m.SongId
              AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(child.ContextJson,'$.requestMessageId'))=m.MessageId
              AND JSON_VALUE(child.ContextJson,'$.audioAction.id') IS NOT NULL))
          AND NOT EXISTS (SELECT 1 FROM dbo.CoproducerMessages n WHERE n.SongId=m.SongId
            AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(n.ContextJson,'$.requestMessageId'))=m.MessageId
            AND JSON_VALUE(n.ContextJson,'$.coproducerProposalOutcome.version')='1'
            AND JSON_VALUE(n.ContextJson,'$.coproducerProposalOutcome.status') IN ('succeeded','failed','superseded','not_dispatched'))
        ORDER BY m.CreatedAt,m.MessageId;`);
    const rows = result.recordset;
    return { items: rows.map(row => ({ songId: requireUuid(row.SongId, 'songId'), requestMessageId: requireUuid(row.MessageId, 'requestMessageId'), threadId: requireUuid(row.ThreadId, 'threadId') })),
      nextCursor: rows.length === limit ? { createdAt: new Date(rows.at(-1).CreatedAt).toISOString(), id: rows.at(-1).MessageId } : null };
  });
}

/** Reads exact owner intent and revision immediately before worker admission;
 * proposal publication repeats its latest-request check under SQL locks. */
export async function isCoproducerProposalCurrent({ songId, requestMessageId, baseRevisionId }, { database = withDb, Sql = sql } = {}) {
  return database(async pool => {
    const result = await new Sql.Request(pool).input('song', Sql.UniqueIdentifier, songId)
      .input('message', Sql.UniqueIdentifier, requestMessageId).input('base', Sql.UniqueIdentifier, baseRevisionId)
      .query(`SELECT m.MessageId FROM dbo.CoproducerMessages m JOIN dbo.SongPlans p ON p.SongId=m.SongId
        WHERE m.SongId=@song AND m.MessageId=@message AND m.Role='user' AND m.Kind='request'
          AND p.CurrentRevisionId=@base AND JSON_VALUE(m.ContextJson,'$.proposalExecutionVersion')='1'
          AND NOT EXISTS (SELECT 1 FROM dbo.CoproducerMessages newer WHERE newer.SongId=m.SongId
            AND newer.ThreadId=m.ThreadId AND newer.Role='user' AND newer.Kind='request'
            AND newer.MessageId<>m.MessageId AND newer.CreatedAt>=m.CreatedAt);`);
    return result.recordset.length === 1;
  });
}
