import {buildFreshCompositionMotifRepair,authenticateFreshCompositionMotifCorrection} from './composition-fresh-motif-repair.mjs';
import { compositionSourcePlan } from './composition-authority.mjs';
import {assertProductionSourceAssetsInTransaction} from './production-source-assets.mjs';
import {assertSongRevisionPreservation} from './song-revision-guards.mjs';
import { assertComposerDispatchEnabled, composerDispatchEnabled } from './provider-dispatch.mjs';
import { withDb, sql } from './sql.mjs';
import { HttpError, newId, requireUuid, stableJson, sha256Hex } from './domain.mjs';
import { validateMusicalPlan, planContentHash, referenceSetHash } from './musical-plan.mjs';
import { validateCompositionSourceLocks } from './composition-source-locks.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import {supersedeAppliedProduction} from './production-archive.mjs';
import {rebindSongRootDependencies} from './song-root-dependencies.mjs';
import {reconcileVocalAlignment} from './vocal-alignment.mjs';
import {assertSongPlanProductionArchiveInTransaction} from './song-plan-repository.mjs';
import { buildCompositionInterruptionDecision, validateCompositionInterruptionDecision } from './composition-interruption-recovery.mjs';
import { buildCompositionContinuationSeed, validateCompositionContinuationSeed } from './composition-continuation-source.mjs';
import { buildLegacyMotifOccurrenceNormalizationProof, normalizeLegacyMotifOccurrenceIds } from './composition-continuation-legacy-motif-normalization.mjs';
import { buildHeldCompositionDraftSeed, buildHeldCompositionDraftSqlAttestation, validateHeldCompositionDraftSeed } from './composition-held-draft-source.mjs';
import { buildCompositionContinuationRecoveryAttachment, validateAcceptedCompositionContinuationRecovery, validateCompositionContinuationRecoveryHistory } from './composition-continuation-recovery.mjs';
import { validateAcceptedCompositionUnitRecovery } from './composition-unit-recovery.mjs';
import { assembleCompositionV3, validateCompositionUnitV3 } from './composition-v3.mjs';
import { compileCompositionEventIdentities } from './composition-event-identities.mjs';
import { expandCompositionPatterns, normalizeCompositionUnitRationals } from './composition-patterns.mjs';
import { normalizeAuthoredCompositionMotifPlacements } from './composition-motif-authoring-contract.mjs';
import { reorderCompositionUnitEntryVoiceV3 } from './composition-entry-voice.mjs';
import { compileCompositionBoundaryReceipts } from './composition-boundary-receipts.mjs';
import { validateUnitSourceLocks } from './composition-unit-source-locks.mjs';
import { validateCompositionSemanticRepairHistory, validateCompositionSemanticRepairResponse } from './composition-semantic-repair.mjs';
import { selectCompositionRecoveryMode } from './composition-manual-recovery.mjs';
import { compositionAssessmentReceiptRecoveryCandidate } from './composition-assessment-receipt-recovery.mjs';
import { selectCompositionCurrentReview, validateCompositionCurrentReviewSelection, validateCompositionCurrentReviewDecisionHistory, compositionCurrentReviewStage, compositionCurrentReviewPromptEncodingVersion, compositionFactualReviewCandidate, isCompositionFactualReviewSelection, resolveCompositionPlanConformanceStages, assertNoUnattachedCorrections, buildCurrentMusicalPins } from './composition-review-current.mjs';
import { decodeSqlJsonWireText, encodeSqlJsonWireText, SQL_JSON_WIRE_MAX_BYTES } from './sql-json-wire.mjs';

const error = (code,message) => { throw new HttpError(409,code,message); };
const SHA256 = /^[a-f0-9]{64}$/;
const same = (left,right) => stableJson(left) === stableJson(right);
const hash = value => sha256Hex(stableJson(value));
function compositionRunProjection(alias='') {
  const column=name=>alias?`${alias}.${name}`:name;
  return [
    'RunId','SongId','ReviewId','IdempotencyKey','RequestHash','Status','LeaseToken','LeaseExpiresAt','ProposalId','CreatedAt','UpdatedAt'
  ].map(column).concat(`COMPRESS(${column('StateJson')}) AS StateJsonGzip`).join(',');
}
function runStateJsonText(row) {
  if(Object.prototype.hasOwnProperty.call(row,'StateJsonGzip'))return decodeSqlJsonWireText(row.StateJsonGzip);
  if(typeof row.StateJson==='string')return row.StateJson;
  throw new Error('Composition run row has no serialized state payload.');
}
function parseRunState(row) { return JSON.parse(runStateJsonText(row)); }
function encodeRunState(state) {
  const text=stableJson(state);
  try{JSON.parse(text);}catch{throw new HttpError(400,'invalid_composition_run_state','The saved composition record contains a value that cannot be stored as JSON.');}
  return encodeSqlJsonWireText(text);
}
const parseStoredJson = (value,label) => {
  try { return JSON.parse(value); }
  catch { error('composition_continuation_source_invalid',`The saved ${label} is not valid JSON.`); }
};
async function transaction(fn,{database=withDb,Sql=sql}={}) {
  for(let attempt=0;;attempt++){
    try{return await database(async pool => { const tx=new Sql.Transaction(pool); await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE); try { const value=await fn(tx,Sql); await tx.commit(); return value; } catch(e) { await tx.rollback().catch(()=>{}); throw e; } });}
    catch(error){
      // SQL error 1205 means this transaction was rolled back by SQL Server.
      // No provider calls occur inside these transactions; retry only that explicit outcome.
      const deadlock=error?.number===1205||error?.originalError?.info?.number===1205;
      if(!deadlock||attempt>=2)throw error;
      await new Promise(resolve=>setTimeout(resolve,100*(attempt+1)));
    }
  }
}
const request = (tx,Sql=sql) => new Sql.Request(tx);
async function current(tx,songId,Sql=sql,{forUpdate=true}={}) {
  const rows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,songId).query(`SELECT p.PlanId,p.SongId,s.Name AS SongName,p.CreatedAt AS PlanCreatedAt,p.UpdatedAt AS PlanUpdatedAt,p.CurrentRevisionId,r.DocumentJson,r.VersionNumber,r.ParentRevisionId,r.SchemaVersion,r.Origin,r.Summary,r.RestoreFromRevisionId,r.CreatedAt AS RevisionCreatedAt FROM dbo.SongPlans p WITH(${forUpdate?'UPDLOCK,HOLDLOCK':'HOLDLOCK'}) JOIN dbo.Songs s ON s.SongId=p.SongId JOIN dbo.PlanRevisions r ON r.PlanId=p.PlanId AND r.PlanRevisionId=p.CurrentRevisionId WHERE p.SongId=@song;`);
  const r=rows.recordset[0]; if (!r) error('song_plan_not_created','Create the Song plan first.');
  return {planId:r.PlanId,songId:r.SongId,songName:r.SongName,planCreatedAt:r.PlanCreatedAt,planUpdatedAt:r.PlanUpdatedAt,revisionId:r.CurrentRevisionId.toLowerCase(),revisionNumber:Number(r.VersionNumber),parentRevisionId:r.ParentRevisionId,schemaVersion:Number(r.SchemaVersion),origin:r.Origin,summary:r.Summary,restoreFromRevisionId:r.RestoreFromRevisionId,revisionCreatedAt:r.RevisionCreatedAt,document:JSON.parse(r.DocumentJson)};
}
async function references(tx,songId,Sql=sql) {
  const rows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,songId).query(`SELECT r.ReferenceId,r.ContentHash,r.SnapshotJson,r.CreatedAt FROM dbo.MusicReferenceSnapshots r WITH(UPDLOCK,HOLDLOCK) WHERE r.SongId=@song AND NOT EXISTS(SELECT 1 FROM dbo.MusicReferenceSnapshots n WITH(UPDLOCK,HOLDLOCK) WHERE n.SongId=r.SongId AND n.SupersedesReferenceId=r.ReferenceId) ORDER BY r.CreatedAt,r.ReferenceId;`);
  return rows.recordset.map(r=>({...JSON.parse(r.SnapshotJson),id:r.ReferenceId.toLowerCase(),contentHash:r.ContentHash,createdAt:r.CreatedAt}));
}
export const listMusicReferences = songId => transaction(tx=>references(tx,songId));
/** Read only actual immutable SQL replacement lineage; source metadata or model
 * text cannot invent a listening-attempt association. Bounded and Song-scoped. */
export async function isMusicReferenceDescendant({songId,referenceId,ancestorReferenceId},options={}) {
  const song=requireUuid(songId,'songId'),reference=requireUuid(referenceId,'referenceId'),ancestor=requireUuid(ancestorReferenceId,'ancestorReferenceId');
  return transaction(async(tx,Sql)=>{
    const rows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('reference',Sql.UniqueIdentifier,reference).input('ancestor',Sql.UniqueIdentifier,ancestor).query(`
      WITH ReferenceLineage AS (
        SELECT ReferenceId,SupersedesReferenceId,0 AS Depth FROM dbo.MusicReferenceSnapshots WITH(HOLDLOCK) WHERE SongId=@song AND ReferenceId=@reference
        UNION ALL SELECT parent.ReferenceId,parent.SupersedesReferenceId,child.Depth+1 FROM dbo.MusicReferenceSnapshots parent WITH(HOLDLOCK)
        JOIN ReferenceLineage child ON parent.ReferenceId=child.SupersedesReferenceId WHERE parent.SongId=@song AND child.Depth<63
      ) SELECT TOP(1) ReferenceId FROM ReferenceLineage WHERE ReferenceId=@ancestor OPTION(MAXRECURSION 64);`);
    return rows.recordset.some(row=>String(row.ReferenceId).toLowerCase()===ancestor);
  },options);
}


/** Final native-listener source admission snapshot under the existing serializable
 * SQL locks. No inference/network provider call occurs inside this transaction. */
export async function assertAudioPerceptionAdmission({songId,baseRevisionId,planDocumentHash,referenceIdentities,referenceId,contentHash},options={}) {
  const song=requireUuid(songId,'songId'),revision=requireUuid(baseRevisionId,'baseRevisionId'),reference=requireUuid(referenceId,'referenceId');
  const identities=refs=>refs.map(item=>({id:requireUuid(item.id,'reference.id'),contentHash:item.contentHash})).sort((a,b)=>a.id.localeCompare(b.id));
  if(!SHA256.test(planDocumentHash)||!SHA256.test(contentHash)||!Array.isArray(referenceIdentities))throw new HttpError(400,'invalid_perception_admission','Exact saved source and Plan bindings are required.');
  return transaction(async(tx,Sql)=>{
    const p=await current(tx,song,Sql),refs=await references(tx,song,Sql);
    if(p.revisionId!==revision||hash(p.document)!==planDocumentHash||!same(identities(refs),identities(referenceIdentities)))error('perception_inputs_changed','The Song, protection state or reference set changed before native listening admission.');
    const source=refs.find(item=>item.id===reference);
    if(!source||source.contentHash!==contentHash)error('stale_reference','The selected reference changed before listening.');
    await assertProductionSourceAssetsInTransaction({tx,Sql,songId:song,references:[source]});
    return {songId:song,baseRevisionId:revision,referenceId:reference,contentHash,planDocumentHash};
  },options);
}


/** Shared final barrier for predecessor listening and its additive observation
 * references. Exact source lineage and all active references are checked under
 * the same serializable Song lock. This never mutates the Song revision. */
async function predecessorListeningAdmission(tx, Sql, input) {
  const song = requireUuid(input.songId, 'songId'), revision = requireUuid(input.baseRevisionId, 'baseRevisionId');
  const identities = refs => refs.map(item => ({ id: requireUuid(item.id, 'reference.id'), contentHash: item.contentHash })).sort((a,b) => a.id.localeCompare(b.id));
  if (!SHA256.test(input.planDocumentHash) || !Array.isArray(input.referenceIdentities) || !Array.isArray(input.sources)
      || input.sources.length < 1 || input.sources.length > 16) error('perception_inputs_changed', 'Exact predecessor admission is required.');
  const p = await current(tx, song, Sql), refs = await references(tx, song, Sql);
  const optional = input.pendingReferenceIdentities ?? [];
  if (!Array.isArray(optional) || optional.length > 16 || optional.some(item => !SHA256.test(item.contentHash))) error('perception_inputs_changed', 'Only exact journaled observation appends may be reconciled.');
  const expected = identities([...input.referenceIdentities, ...optional.filter(item => refs.some(ref => ref.id === item.id))]);
  if (new Set(expected.map(item => item.id)).size !== expected.length || p.revisionId !== revision
      || hash(p.document) !== input.planDocumentHash || !same(identities(refs), expected))
    error('perception_inputs_changed', 'The Song, protection state or complete reference set changed before predecessor listening.');
  const { assertMusicalSourceInTransaction } = await import('./plan-audio-step-publication.mjs');
  for (const source of input.sources) await assertMusicalSourceInTransaction({ tx, Sql, songId: song, source });
  return { song, refs };
}
export async function assertPredecessorListeningAdmission(input, options = {}) {
  return transaction(async (tx, Sql) => { await predecessorListeningAdmission(tx, Sql, input); return { admitted: true }; }, options);
}
/** Historical terminal observation only. A later Song revision or unrelated
 * appended reference cannot revive a proved no-send attempt. This is not an
 * admission receipt and is never used by dispatch, recovery or reference writes. */
export async function assertPredecessorListeningHistoricalObservation(input, options = {}) {
  const song = requireUuid(input.songId, 'songId'), revision = requireUuid(input.baseRevisionId, 'baseRevisionId');
  const identities = refs => refs.map(item => ({ id: requireUuid(item.id, 'reference.id'), contentHash: item.contentHash }));
  const optional = input.pendingReferenceIdentities ?? [];
  if (!SHA256.test(input.planDocumentHash) || !Array.isArray(input.referenceIdentities) || !Array.isArray(input.sources)
      || input.sources.length < 1 || input.sources.length > 16 || !Array.isArray(optional) || optional.length > 16
      || [...input.referenceIdentities, ...optional].some(item => !SHA256.test(item.contentHash)))
    error('perception_inputs_changed', 'Exact retained predecessor observation bindings are required.');
  return transaction(async (tx, Sql) => {
    const rows = await request(tx, Sql).input('song', Sql.UniqueIdentifier, song).input('revision', Sql.UniqueIdentifier, revision)
      .query(`SELECT p.SongId,r.PlanRevisionId,r.DocumentJson FROM dbo.PlanRevisions r WITH(HOLDLOCK)
        JOIN dbo.SongPlans p WITH(HOLDLOCK) ON p.PlanId=r.PlanId
        WHERE p.SongId=@song AND r.PlanRevisionId=@revision;`);
    const retained = rows.recordset[0], refs = await references(tx, song, Sql);
    const required = identities(input.referenceIdentities), pending = identities(optional);
    const expected = [...required, ...pending.filter(item => refs.some(ref => ref.id === item.id))];
    if (!retained || requireUuid(retained.SongId, 'retained.songId') !== song
        || requireUuid(retained.PlanRevisionId, 'retained.revisionId') !== revision
        || hash(JSON.parse(retained.DocumentJson)) !== input.planDocumentHash
        || new Set([...required, ...pending].map(item => item.id)).size !== required.length + pending.length
        || expected.some(item => !refs.some(ref => ref.id === item.id && ref.contentHash === item.contentHash)))
      error('perception_inputs_changed', 'The exact historical Song checkpoint or retained reference identity is unavailable.');
    const { assertMusicalSourceInTransaction } = await import('./plan-audio-step-publication.mjs');
    for (const source of input.sources) await assertMusicalSourceInTransaction({ tx, Sql, songId: song, source });
    return { observed: true, songId: song, baseRevisionId: revision, planDocumentHash: input.planDocumentHash };
  }, options);
}
export async function savePredecessorListeningReference(input, options = {}) {
  const id = requireUuid(input.referenceId, 'referenceId'), snapshot = input.snapshot, contentHash = hash(snapshot);
  if (snapshot?.kind !== 'audio' || !snapshot.audioObservationSet || !same(snapshot.songId, input.songId)) error('perception_inputs_changed', 'A server-bound native observation reference is required.');
  const { productionReferenceIndex } = await import('./production-decision.mjs');
  productionReferenceIndex([{ ...snapshot, id, contentHash }], input.songId);
  return transaction(async (tx, Sql) => {
    const { song, refs } = await predecessorListeningAdmission(tx, Sql, input);
    const existing = refs.find(ref => ref.id === id);
    if (existing) {
      if (existing.contentHash !== contentHash) error('perception_inputs_changed', 'The immutable observation attachment identity belongs to different content.');
      return existing;
    }
    const historical = await request(tx, Sql).input('id', Sql.UniqueIdentifier, id).query('SELECT ReferenceId FROM dbo.MusicReferenceSnapshots WITH(UPDLOCK,HOLDLOCK) WHERE ReferenceId=@id;');
    if (historical.recordset.length) error('perception_inputs_changed', 'The original observation reference was superseded or belongs to another Song; do not recreate it.');
    await assertProductionSourceAssetsInTransaction({ tx, Sql, songId: song, references: [{ ...snapshot, id, contentHash }] });
    await request(tx, Sql).input('id', Sql.UniqueIdentifier, id).input('song', Sql.UniqueIdentifier, song)
      .input('asset', Sql.UniqueIdentifier, snapshot.assetId).input('hash', Sql.VarChar(64), contentHash)
      .input('json', Sql.NVarChar(Sql.MAX), stableJson(snapshot)).input('now', Sql.DateTime2(3), new Date())
      .query('INSERT dbo.MusicReferenceSnapshots(ReferenceId,SongId,AssetId,SupersedesReferenceId,ContentHash,SnapshotJson,CreatedAt) VALUES(@id,@song,@asset,NULL,@hash,@json,@now);');
    return { ...snapshot, id, contentHash };
  }, options);
}


function engineeringSongRow(row,reused=false) {
  return row ? {songId:row.SongId.toLowerCase(),reason:row.RegistrationReason,createdAt:row.CreatedAt,reused} : null;
}

/** Register an existing Song as a Phase A engineering fixture exactly once. */
export async function registerEngineeringSong({songId,reason},{database=withDb,Sql=sql}={}) {
  const identity=requireUuid(songId,'songId');
  if(typeof reason!=='string'||!reason.trim()||reason.trim().length>1000)throw new HttpError(400,'invalid_engineering_song','An engineering registration reason is required and must be at most 1000 characters.');
  const registrationReason=reason.trim();
  return transaction(async(tx,DatabaseSql)=>{
    const song=await request(tx,DatabaseSql).input('song',DatabaseSql.UniqueIdentifier,identity).query('SELECT SongId FROM dbo.Songs WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song;');
    if(!song.recordset[0])throw new HttpError(404,'not_found','The Song to register as an engineering fixture was not found.');
    const existing=await request(tx,DatabaseSql).input('song',DatabaseSql.UniqueIdentifier,identity).query('SELECT SongId,RegistrationReason,CreatedAt FROM dbo.PhaseAEngineeringSongs WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song;');
    if(existing.recordset[0])return engineeringSongRow(existing.recordset[0],true);
    const now=new Date();
    const inserted=await request(tx,DatabaseSql).input('song',DatabaseSql.UniqueIdentifier,identity).input('reason',DatabaseSql.NVarChar(1000),registrationReason).input('now',DatabaseSql.DateTime2(3),now).query('INSERT dbo.PhaseAEngineeringSongs(SongId,RegistrationReason,CreatedAt) OUTPUT inserted.SongId,inserted.RegistrationReason,inserted.CreatedAt VALUES(@song,@reason,@now);');
    return engineeringSongRow(inserted.recordset[0]||{SongId:identity,RegistrationReason:registrationReason,CreatedAt:now},false);
  },{database,Sql});
}

/** Check explicit fixture registration; Song naming conventions carry no authority. */
export async function isEngineeringSong(songId,{database=withDb,Sql=sql}={}) {
  const identity=requireUuid(songId,'songId');
  return transaction(async(tx,DatabaseSql)=>{
    const result=await request(tx,DatabaseSql).input('song',DatabaseSql.UniqueIdentifier,identity).query('SELECT TOP(1) SongId FROM dbo.PhaseAEngineeringSongs WHERE SongId=@song;');
    return result.recordset.length>0;
  },{database,Sql});
}

export async function saveMusicReference({songId,snapshot,supersedesReferenceId=null}) {
  return transaction(async tx=>{
    await current(tx,songId);
    if (supersedesReferenceId) {
      const active=await references(tx,songId);
      if (!active.some(r=>r.id===supersedesReferenceId)) error('stale_reference','This reference was already replaced.');
    }
    const id=newId(),contentHash=sha256Hex(stableJson(snapshot));
    await request(tx).input('id',sql.UniqueIdentifier,id).input('song',sql.UniqueIdentifier,songId).input('asset',sql.UniqueIdentifier,snapshot.assetId || null).input('previous',sql.UniqueIdentifier,supersedesReferenceId).input('hash',sql.VarChar(64),contentHash).input('json',sql.NVarChar(sql.MAX),stableJson(snapshot)).input('now',sql.DateTime2(3),new Date()).query('INSERT dbo.MusicReferenceSnapshots(ReferenceId,SongId,AssetId,SupersedesReferenceId,ContentHash,SnapshotJson,CreatedAt) VALUES(@id,@song,@asset,@previous,@hash,@json,@now);');
    return {...snapshot,id,contentHash};
  });
}

/** Add a deterministic derived reference without superseding a source that an
 * already-admitted semantic/listening receipt may still bind. No Plan edit. */
export async function saveRetainedTranscriptionReference({songId,baseRevisionId,referenceId,sourceReferenceId,expectedReferenceContentHash,snapshot},options={}) {
  const song=requireUuid(songId,'songId'),base=requireUuid(baseRevisionId,'baseRevisionId'),id=requireUuid(referenceId,'referenceId'),sourceId=requireUuid(sourceReferenceId,'sourceReferenceId');
  const contentHash=hash(snapshot),proof=snapshot.provenance?.transcriptionReferenceProjection;
  if(!SHA256.test(expectedReferenceContentHash)||snapshot.songId!==song||proof?.referenceId!==id||proof.originalReferenceId!==sourceId||proof.originalReferenceSha256!==expectedReferenceContentHash)error('transcription_projection_identity','The additive reference must bind its exact immutable original.');
  return transaction(async(tx,Sql)=>{
    const plan=await current(tx,song,Sql);if(plan.revisionId!==base)error('stale_plan_revision','The Song changed before adopting retained notation.');
    const active=await references(tx,song,Sql),source=active.find(item=>item.id===sourceId);
    if(!source||source.contentHash!==expectedReferenceContentHash)error('stale_reference','The original source reference changed before conversion adoption.');
    await assertProductionSourceAssetsInTransaction({tx,Sql,songId:song,references:[source,{...snapshot,id,contentHash}]});
    const existing=active.find(item=>item.id===id);
    if(existing){if(existing.contentHash!==contentHash)error('transcription_projection_attachment_changed','The deterministic derived reference has different content.');return {reference:existing,reused:true};}
    const occupied=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('id',Sql.UniqueIdentifier,id).query('SELECT ReferenceId FROM dbo.MusicReferenceSnapshots WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND ReferenceId=@id;');
    if(occupied.recordset.length)error('stale_reference','The derived reference was superseded and cannot be restored automatically.');
    const createdAt=new Date();
    await request(tx,Sql).input('id',Sql.UniqueIdentifier,id).input('song',Sql.UniqueIdentifier,song).input('asset',Sql.UniqueIdentifier,snapshot.sourceAsset?.assetId??snapshot.assetId??null).input('hash',Sql.VarChar(64),contentHash).input('json',Sql.NVarChar(Sql.MAX),stableJson(snapshot)).input('now',Sql.DateTime2(3),createdAt).query('INSERT dbo.MusicReferenceSnapshots(ReferenceId,SongId,AssetId,SupersedesReferenceId,ContentHash,SnapshotJson,CreatedAt) VALUES(@id,@song,@asset,NULL,@hash,@json,@now);');
    return {reference:{...snapshot,id,contentHash,createdAt},reused:false};
  },options);
}

/** Atomically replace an immutable reference and append a Plan revision that rebinds it. */
export async function replaceMusicReferenceAndRebindPlan({songId,baseRevisionId,snapshot,supersedesReferenceId,expectedReferenceContentHash,expectedPerceptionBindingHash,summary='Reference reviewed; approve the updated Plan again'},options={}) {
  const expectedBase=requireUuid(baseRevisionId,'baseRevisionId'),previousId=requireUuid(supersedesReferenceId,'supersedesReferenceId');
  if(!snapshot||snapshot.songId?.toLowerCase()!==songId.toLowerCase())throw new HttpError(400,'invalid_reference','The replacement snapshot must belong to this Song.');
  return transaction(async(tx,Sql)=>{
    const p=await current(tx,songId,Sql);
    if(p.revisionId.toLowerCase()!==expectedBase.toLowerCase())return {stale:true,currentRevision:{id:p.revisionId.toLowerCase(),revisionNumber:p.revisionNumber,document:p.document}};
    const active=await references(tx,songId,Sql);
    if(expectedPerceptionBindingHash !== undefined) {
      const actual=hash({revisionId:p.revisionId,document:p.document,references:active.map(item=>({id:item.id,contentHash:item.contentHash})).sort((a,b)=>a.id.localeCompare(b.id))});
      if(!SHA256.test(expectedPerceptionBindingHash)||actual!==expectedPerceptionBindingHash)error('perception_inputs_changed','The bound Song or reference set changed before findings could attach.');
    }
    const previous=active.find(r=>r.id===previousId.toLowerCase());
    if(!previous)error('stale_reference','This reference was already replaced.');
    if(expectedReferenceContentHash !== undefined) {
      if(previous.contentHash !== expectedReferenceContentHash)error('stale_reference','The reference content no longer matches the import binding.');
      await assertProductionSourceAssetsInTransaction({tx,Sql,songId,references:[previous]});
    }

    const id=newId(),contentHash=sha256Hex(stableJson(snapshot)),createdAt=new Date();
    await request(tx,Sql).input('id',Sql.UniqueIdentifier,id).input('song',Sql.UniqueIdentifier,songId).input('asset',Sql.UniqueIdentifier,snapshot.assetId||null).input('previous',Sql.UniqueIdentifier,previousId).input('hash',Sql.VarChar(64),contentHash).input('json',Sql.NVarChar(Sql.MAX),stableJson(snapshot)).input('now',Sql.DateTime2(3),createdAt).query('INSERT dbo.MusicReferenceSnapshots(ReferenceId,SongId,AssetId,SupersedesReferenceId,ContentHash,SnapshotJson,CreatedAt) VALUES(@id,@song,@asset,@previous,@hash,@json,@now);');
    const reference={...snapshot,id:id.toLowerCase(),contentHash,createdAt};
    const document=structuredClone(p.document),musical=document.musicalPlan;
    let rebinds=0;
    if(musical)for(const key of ['referenceUses','protectedMaterial','lyrics'])for(const item of musical[key]||[])if(item.referenceId===previousId.toLowerCase()||item.referenceId===previousId){item.referenceId=reference.id;rebinds++;}
    // A source-evidence replacement invalidates the retained production decision
    // even when this reference is not yet placed in the musical Plan. Keep the
    // old decision for explanation; its reference/revision hashes now fail closed.
    if(document.production)rebinds++;
    if(!rebinds)return {reference,plan:null,stale:false};
    if(p.document.vocalAlignment)document.vocalAlignment=reconcileVocalAlignment(p.document,document);
    supersedeAppliedProduction(p.document,document,{baseRevisionId:p.revisionId});
    if(p.document.rootDependencies)document.rootDependencies=rebindSongRootDependencies(p.document,document);
    const nextDocument=validateSongPlanDocument(document);
    assertSongRevisionPreservation(p.document,nextDocument);
    await assertSongPlanProductionArchiveInTransaction({tx,Sql,songId,currentPlan:{songPlanId:p.planId,currentRevision:{id:p.revisionId,revisionNumber:p.revisionNumber,document:p.document}},document:nextDocument});
    const version=p.revisionNumber+1,revisionId=newId(),now=new Date();
    await request(tx,Sql).input('revision',Sql.UniqueIdentifier,revisionId).input('plan',Sql.UniqueIdentifier,p.planId).input('version',Sql.Int,version).input('parent',Sql.UniqueIdentifier,p.revisionId).input('schemaVersion',Sql.SmallInt,nextDocument.schemaVersion).input('document',Sql.NVarChar(Sql.MAX),stableJson(nextDocument)).input('origin',Sql.NVarChar(32),'user_edit').input('summary',Sql.NVarChar(1000),summary).input('now',Sql.DateTime2(3),now).query(`INSERT dbo.PlanRevisions(PlanRevisionId,PlanId,VersionNumber,ParentRevisionId,SchemaVersion,DocumentJson,Origin,Summary,RestoreFromRevisionId,CreatedAt) VALUES(@revision,@plan,@version,@parent,@schemaVersion,@document,@origin,@summary,NULL,@now);`);
    await request(tx,Sql).input('plan',Sql.UniqueIdentifier,p.planId).input('revision',Sql.UniqueIdentifier,revisionId).input('now',Sql.DateTime2(3),now).query('UPDATE dbo.SongPlans SET CurrentRevisionId=@revision,UpdatedAt=@now WHERE PlanId=@plan;');
    const previousRevision={id:p.revisionId.toLowerCase(),songPlanId:p.planId,revisionNumber:p.revisionNumber,parentRevisionId:p.parentRevisionId,schemaVersion:p.schemaVersion,document:p.document,origin:p.origin,summary:p.summary,restoreFromRevisionId:p.restoreFromRevisionId,createdAt:p.revisionCreatedAt};
    return {reference,plan:{songPlanId:p.planId,songId,createdAt:p.planCreatedAt,updatedAt:now,undoTarget:previousRevision,currentRevision:{id:revisionId.toLowerCase(),songPlanId:p.planId,revisionNumber:version,parentRevisionId:p.revisionId,document:nextDocument,schemaVersion:nextDocument.schemaVersion,origin:'user_edit',summary,restoreFromRevisionId:null,createdAt:now}},stale:false};
  },options);
}
function reviewRow(r) { return r ? {id:r.ReviewId.toLowerCase(),songId:r.SongId.toLowerCase(),planRevisionId:r.PlanRevisionId.toLowerCase(),planSha256:r.PlanSha256,referenceSetSha256:r.ReferenceSetSha256,engineeringDecision:Boolean(r.IsEngineeringDecision),createdAt:r.CreatedAt} : null; }
export async function approveMusicalPlan({songId,baseRevisionId,contentHash,engineeringDecision=false},options={}) {
  return transaction(async(tx,Sql)=>{
    const p=await current(tx,songId,Sql),refs=await references(tx,songId,Sql);
    if (p.revisionId.toLowerCase()!==baseRevisionId || planContentHash(p.document)!==contentHash) error('stale_plan_review','The plan changed. Review its current revision.');
    validateMusicalPlan(p.document.musicalPlan,{references:refs,forApproval:true});
    const id=newId(),refHash=referenceSetHash(refs),now=new Date();
    await request(tx,Sql).input('id',Sql.UniqueIdentifier,id).input('song',Sql.UniqueIdentifier,songId).input('plan',Sql.UniqueIdentifier,p.planId).input('revision',Sql.UniqueIdentifier,baseRevisionId).input('hash',Sql.VarChar(64),contentHash).input('refs',Sql.VarChar(64),refHash).input('test',Sql.Bit,engineeringDecision).input('now',Sql.DateTime2(3),now).query('INSERT dbo.MusicalPlanReviews(ReviewId,SongId,PlanId,PlanRevisionId,PlanSha256,ReferenceSetSha256,IsEngineeringDecision,CreatedAt) VALUES(@id,@song,@plan,@revision,@hash,@refs,@test,@now);');
    return {id,songId,planRevisionId:baseRevisionId,planSha256:contentHash,referenceSetSha256:refHash,engineeringDecision,createdAt:now};
  },options);
}
export async function getPlanReviewState(songId,options={}) {
  return transaction(async(tx,Sql)=>{
    const p=await current(tx,songId,Sql,{forUpdate:false});
    const referenceRows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,songId).query('SELECT r.ReferenceId,r.ContentHash FROM dbo.MusicReferenceSnapshots r WITH(HOLDLOCK) WHERE r.SongId=@song AND NOT EXISTS(SELECT 1 FROM dbo.MusicReferenceSnapshots n WITH(HOLDLOCK) WHERE n.SongId=r.SongId AND n.SupersedesReferenceId=r.ReferenceId) ORDER BY r.CreatedAt,r.ReferenceId;');
    const refs=referenceRows.recordset.map(r=>({id:r.ReferenceId.toLowerCase(),contentHash:r.ContentHash})),hash=planContentHash(p.document),refHash=referenceSetHash(refs);
    const rows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,songId).input('revision',Sql.UniqueIdentifier,p.revisionId).input('hash',Sql.VarChar(64),hash).input('refs',Sql.VarChar(64),refHash).query('SELECT TOP(1) * FROM dbo.MusicalPlanReviews WHERE SongId=@song AND PlanRevisionId=@revision AND PlanSha256=@hash AND ReferenceSetSha256=@refs ORDER BY CreatedAt DESC;');
    return {baseRevisionId:p.revisionId.toLowerCase(),contentHash:hash,referenceSetSha256:refHash,review:reviewRow(rows.recordset[0])};
  },options);
}
async function approved(tx,songId,reviewId,baseRevisionId=null,Sql=sql) {
  const p=await current(tx,songId,Sql),refs=await references(tx,songId,Sql);
  const rows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,songId).input('review',Sql.UniqueIdentifier,reviewId).query('SELECT * FROM dbo.MusicalPlanReviews WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND ReviewId=@review;');
  const review=reviewRow(rows.recordset[0]);
  if (!review || p.revisionId.toLowerCase()!==review.planRevisionId || (baseRevisionId && requireUuid(baseRevisionId,'baseRevisionId')!==review.planRevisionId) || planContentHash(p.document)!==review.planSha256 || referenceSetHash(refs)!==review.referenceSetSha256) error('plan_review_required','Review and approve the current plan and references before composing.');
  validateMusicalPlan(p.document.musicalPlan,{references:refs,forApproval:true});
  return {p,refs,review};
}

/** Automatic V2 uses the original stage, with SQL proof instead of a recovery decision. */
async function attestAutomaticCitationRepairInTransaction(tx,run,stages,sourceReceipt,repairReceipt,Sql=sql){
  const report=run.state.planConformance;
  const sourceId=requireUuid(report.providerAttemptId,'providerAttemptId'),repairId=requireUuid(report.citationRepairAttemptId,'citationRepairAttemptId');
  const rows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,run.songId).input('run',Sql.UniqueIdentifier,run.id)
    .input('source',Sql.UniqueIdentifier,sourceId).input('repair',Sql.UniqueIdentifier,repairId)
    .query('SELECT AttemptEventId,AttemptId,Stage,AttemptNumber,EventType,PayloadJson FROM dbo.CompositionRunProviderAttemptEvents WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@run AND AttemptId IN (@source,@repair);');
  for(const [attemptId,stage,receipt] of [[sourceId,stages.sourceStage,sourceReceipt],[repairId,stages.repairStage,repairReceipt]]){
    const attempts=run.state.attempts.filter(item=>item.id.toLowerCase()===attemptId),attempt=attempts[0];
    const events=rows.recordset.filter(row=>row.AttemptId.toLowerCase()===attemptId);
    const started=events.filter(row=>row.EventType==='started'),completed=events.filter(row=>row.EventType==='completed');
    if(attempts.length!==1||attempt.status!=='completed'||attempt.stage!==stage||attempt.validationFailed===true
      ||attempt.citationRepairRecoveryDecisionId!=null||!Number.isSafeInteger(attempt.attempt)||attempt.attempt<0
      ||events.length!==2||started.length!==1||completed.length!==1
      ||events.some(row=>row.Stage!==stage||Number(row.AttemptNumber)!==attempt.attempt))
      error('composition_plan_conformance_required','An automatic V2 citation repair needs exact SQL starts and completions without failed, unknown, or validation-failed events.');
    const start=parseStoredJson(started[0].PayloadJson,'automatic citation provider start');
    const completion=parseStoredJson(completed[0].PayloadJson,'automatic citation provider completion');
    if(stableJson(start)!==started[0].PayloadJson||stableJson(completion)!==completed[0].PayloadJson
      ||!same(completion,receipt)||!start?.input||typeof start.instructions!=='string'
      ||typeof start.leaseToken!=='string'||!start.leaseToken
      ||!same(start.input,completion?.evidence?.input)||start.instructions!==completion?.evidence?.instructions
      ||attempt.outputSha256!=null&&attempt.outputSha256!==hash(completion.output)
      ||attempt.output!==undefined&&!same(attempt.output,completion.output)
      ||attempt.evidence!==undefined&&!same(attempt.evidence,completion.evidence)
      ||attempt.evidenceSummary?.requestSha256!==undefined&&attempt.evidenceSummary.requestSha256!==completion.evidence?.requestSha256
      ||attempt.evidenceSummary?.providerOutputSha256!==undefined&&attempt.evidenceSummary.providerOutputSha256!==hash(completion.evidence?.output))
      error('composition_plan_conformance_required','The automatic citation completion contradicts its exact started request or saved provider evidence.');
    const ref=attempt.evidenceRef;
    if(ref!==undefined){
      if(!ref||ref.store!=='composition-provider-evidence'||ref.runId?.toLowerCase()!==run.id.toLowerCase()
        ||ref.attemptId?.toLowerCase()!==attemptId||!Array.isArray(ref.localEvents)||!Array.isArray(ref.providerAttemptEventIds)
        ||new Set(ref.localEvents.map(event=>event?.eventType)).size!==ref.localEvents.length)
        error('composition_plan_conformance_required','The automatic citation receipt references are malformed or belong to another attempt.');
      for(const event of ref.localEvents){
        const row=events.find(item=>item.EventType===event?.eventType);
        if(!row||event.payloadSha256!==sha256Hex(row.PayloadJson))
          error('composition_plan_conformance_required','The automatic citation receipt has a contradictory or rejected local event.');
      }
      const ids=ref.providerAttemptEventIds.map(id=>requireUuid(id,'provider event ID'));
      const eventIds=events.map(row=>requireUuid(row.AttemptEventId,'SQL provider event ID'));
      if(new Set(ids).size!==ids.length||new Set(eventIds).size!==events.length||ids.some(id=>!eventIds.includes(id)))
        error('composition_plan_conformance_required','The automatic citation receipt references different or ambiguous SQL events.');
    }
  }
}

/** Authenticate one saved assessment without modifying or replacing any provider event. */
async function attestCompletedAssessmentReceiptInTransaction(tx,run,sourceAttemptId,stage,Sql=sql,{requireLatest=false}={}){
  const fail=message=>error('composition_assessment_recovery_unavailable',message);
  const identity=requireUuid(sourceAttemptId,'sourceAttemptId');
  const attempts=run.state.attempts?.filter(item=>typeof item?.id==='string'&&item.id.toLowerCase()===identity)??[];
  const attempt=attempts[0];
  if(attempts.length!==1||attempt.status!=='completed'||attempt.stage!==stage||attempt.validationFailed===true
    ||attempt.evidenceDurablyReconciled!==true||!Number.isSafeInteger(attempt.attempt)||attempt.attempt<0)
    fail('The saved assessment must retain its one exact completed and durably recorded provider attempt.');
  const rows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,run.songId).input('run',Sql.UniqueIdentifier,run.id)
    .input('attempt',Sql.UniqueIdentifier,identity).input('maxPayloadBytes',Sql.Int,providerEvidencePayloadMaxBytes)
    .query('SELECT TOP(3) AttemptEventId,AttemptId,Stage,AttemptNumber,EventType,EventOrdinal,CASE WHEN DATALENGTH(PayloadJson)<=@maxPayloadBytes THEN COMPRESS(PayloadJson) ELSE NULL END AS PayloadJsonGzip FROM dbo.CompositionRunProviderAttemptEvents WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@run AND AttemptId=@attempt ORDER BY EventOrdinal;');
  const events=rows.recordset,started=events.filter(row=>row.EventType==='started'),completed=events.filter(row=>row.EventType==='completed');
  if(events.length!==2||started.length!==1||completed.length!==1
    ||events.some(row=>requireUuid(row.AttemptId,'SQL assessment attempt ID')!==identity||row.Stage!==stage||Number(row.AttemptNumber)!==attempt.attempt))
    fail('The original assessment requires its exact SQL start and completion, with no failed, unknown, or validation-failed event.');
  const eventIds=events.map(row=>requireUuid(row.AttemptEventId,'SQL assessment event ID'));
  if(new Set(eventIds).size!==events.length)fail('The original assessment SQL event identities are ambiguous.');
  const payloads=new Map();
  for(const row of events){
    const parsed=providerEvidenceJson(row.PayloadJsonGzip,'assessment receipt',{maxBytes:providerEvidencePayloadMaxBytes});
    if(stableJson(parsed.value)!==parsed.text)fail('The original assessment receipt is not its canonical immutable SQL payload.');
    payloads.set(row.EventType,{payload:parsed.value,payloadSha256:sha256Hex(parsed.text)});
  }
  let startedOrdinal,completedOrdinal;
  try{startedOrdinal=BigInt(String(started[0].EventOrdinal));completedOrdinal=BigInt(String(completed[0].EventOrdinal));}
  catch{fail('The original assessment SQL event order is unavailable.');}
  if(startedOrdinal<1n||completedOrdinal<=startedOrdinal)fail('The original assessment completion must follow its exact SQL start.');
  const start=payloads.get('started').payload,completion=payloads.get('completed').payload;
  if(!start?.input||typeof start.instructions!=='string'||!start.instructions
    ||typeof start.leaseToken!=='string'||!start.leaseToken
    ||!same(start.input,completion?.evidence?.input)||start.instructions!==completion?.evidence?.instructions
    ||attempt.outputSha256!==undefined&&attempt.outputSha256!==hash(completion.output)
    ||attempt.output!==undefined&&!same(attempt.output,completion.output)
    ||attempt.evidence!==undefined&&!same(attempt.evidence,completion.evidence)
    ||attempt.evidenceSummary?.requestSha256!==undefined&&attempt.evidenceSummary.requestSha256!==completion.evidence?.requestSha256
    ||attempt.evidenceSummary?.providerOutputSha256!==undefined&&attempt.evidenceSummary.providerOutputSha256!==hash(completion.evidence?.output))
    fail('The original assessment completion contradicts its exact SQL start or retained provider evidence.');
  requireUuid(start.leaseToken,'assessment started lease token');
  const ref=attempt.evidenceRef;
  if(ref!==undefined){
    if(!ref||ref.store!=='composition-provider-evidence'||ref.runId?.toLowerCase()!==run.id.toLowerCase()
      ||ref.attemptId?.toLowerCase()!==identity||!Array.isArray(ref.localEvents)||!Array.isArray(ref.providerAttemptEventIds)
      ||new Set(ref.localEvents.map(event=>event?.eventType)).size!==ref.localEvents.length)
      fail('The original assessment receipt references are malformed or belong to another attempt.');
    for(const event of ref.localEvents){
      const saved=payloads.get(event?.eventType);
      if(!saved||saved.payloadSha256!==event.payloadSha256)
        fail('The original assessment has a contradictory or rejected local receipt.');
    }
    const ids=ref.providerAttemptEventIds.map(id=>requireUuid(id,'assessment provider event ID'));
    if(new Set(ids).size!==ids.length||ids.some(id=>!eventIds.includes(id)))
      fail('The original assessment references different or ambiguous SQL events.');
  }
  if(requireLatest){
    const score=run.state.compositionSha256;
    const reviewStage=stage===compositionCurrentReviewStage(score);
    const repairStage=reviewStage?`plan_conformance_review_v5_citation_repair:${score}`:`plan_conformance_citation_repair:${score}`;
    const repairV2Stage=reviewStage?`plan_conformance_review_v5_citation_repair_v2:${score}`:`plan_conformance_citation_repair_v2:${score}`;
    const newer=await request(tx,Sql).input('song',Sql.UniqueIdentifier,run.songId).input('run',Sql.UniqueIdentifier,run.id)
      .input('attempt',Sql.UniqueIdentifier,identity).input('stage',Sql.NVarChar(200),stage)
      .input('repairStage',Sql.NVarChar(200),repairStage).input('repairV2Stage',Sql.NVarChar(200),repairV2Stage)
      .input('completedOrdinal',Sql.BigInt,String(completedOrdinal))
      .query('SELECT TOP(1) AttemptId FROM dbo.CompositionRunProviderAttemptEvents WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@run AND AttemptId<>@attempt AND (Stage IN (@stage,@repairStage,@repairV2Stage) OR EventOrdinal>@completedOrdinal);');
    if(newer.recordset.length)fail('A separate or newer provider event prevents recovery of this assessment as the current completed result.');
  }
  return completion;
}

/** Validate the content-bound review against the immutable SQL provider completion. */
async function attestPlanConformance(tx,songId,runId,state,Sql=sql,{expectedStatus='pass',reviewId=null}={}){
  if(!state.requiresPlanConformance)return; // Previously completed revisions remain readable with their original evidence.
  const report=state.planConformance;
  if(!report?.providerAttemptId||report.status!==expectedStatus)error('composition_plan_conformance_required',expectedStatus==='pass'?'Review and correct the complete score against the approved plan before applying it.':'The original negative Plan-to-score assessment is not available for authentication.');
  const run={id:runId,songId,reviewId:reviewId?requireUuid(reviewId,'reviewId'):null,status:'completed',state};
  let stages;
  try{
    if(state.reviewCurrentMode)validateCompositionCurrentReviewSelection({run});
    stages=resolveCompositionPlanConformanceStages({run,compositionSha256:state.compositionSha256,providerAttemptId:report.providerAttemptId,
      citationRepairAttemptId:report.citationRepairAttemptId??null,citationRepairPromptVersion:report.citationRepair?.citationRepairPromptVersion??1});
    if(state.reviewCurrentMode&&stages.sourceStage!==compositionCurrentReviewStage(state.compositionSha256))
      error('composition_conformance_receipt_invalid','An active current-score review must be authenticated by its exact V5 review receipt.');
  }catch(errorValue){
    error('composition_plan_conformance_required',`The saved Plan-to-score review selection is invalid: ${errorValue.message}`);
  }
  const readCompletion=async(attemptId,stage)=>{
    const rows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,songId).input('run',Sql.UniqueIdentifier,runId).input('attempt',Sql.UniqueIdentifier,attemptId)
      .query("SELECT PayloadJson,Stage FROM dbo.CompositionRunProviderAttemptEvents WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@run AND AttemptId=@attempt AND EventType='completed';");
    const row=rows.recordset[0];
    if(!row||row.Stage!==stage)error('composition_plan_conformance_required','The exact completed Plan-to-score review receipt is unavailable.');
    return parseStoredJson(row.PayloadJson,'Plan-to-score review receipt');
  };
  const payload=await readCompletion(report.providerAttemptId,stages.sourceStage);
  if(report.citationSanitization?.deduplicated?.length||report.citationNormalization){
    const authenticated=await attestCompletedAssessmentReceiptInTransaction(tx,run,report.providerAttemptId,stages.sourceStage,Sql);
    if(!same(authenticated,payload))error('composition_plan_conformance_required','The completed assessment no longer matches its original SQL receipt.');
  }
  const sourceEncoding=payload.evidence?.input?.promptEncodingVersion??1;
  if(stages.sourceStage===compositionCurrentReviewStage(state.compositionSha256)){
    const selection=validateCompositionCurrentReviewDecisionHistory({run})
      .find(item=>item.sourceCompositionSha256===state.compositionSha256);
    if(sourceEncoding!==compositionCurrentReviewPromptEncodingVersion(selection))
      error('composition_plan_conformance_required','The completed current-score review does not use its exact selected factual or legacy prompt.');
  }else if(sourceEncoding===6){
    error('composition_plan_conformance_required','A factual assessment requires its exact immutable current-score selection.');
  }
  let repairPayload=null;
  if(report.citationRepairAttemptId)repairPayload=await readCompletion(report.citationRepairAttemptId,stages.repairStage);
  if(repairPayload&&(repairPayload.evidence?.input?.citationRepairPromptVersion??1)!==(stages.citationRepairPromptVersion??1))
    error('composition_plan_conformance_required','The citation receipt version does not match its exact saved report.');
  if(stages.citationRecoveryDecisionId){
    const recovery=await import('./composition-citation-repair-recovery.mjs');
    const decisions=recovery.validateCompositionCitationRecoveryDecisionHistory({run}).filter(decision=>
      decision.compositionSha256===state.compositionSha256&&decision.sourceAttemptId===report.providerAttemptId
      &&decision.recoveryAttemptId===report.citationRepairAttemptId);
    if(decisions.length!==1||decisions[0].id!==stages.citationRecoveryDecisionId||state.citationRepairRecoveryMode?.id!==decisions[0].id)
      error('composition_plan_conformance_required','The report does not identify its exact assessment-bound citation recovery.');
    const decision=decisions[0],proof=await readCitationRecoveryProofInTransaction(tx,run,decision,Sql);
    attestCitationAssessmentStart(run,decision,proof);
    recovery.validateCompositionCitationRepairRecovery({run,...proof});
    if(proof.recoveryTombstones.some(Boolean))error('composition_plan_conformance_required','A rejected or unknown provider receipt cannot authenticate a citation recovery.');
    recovery.corroborateCompositionCitationRepairCompletion({run,startedReceipt:proof.startedReceipt,completedReceipt:proof.completedReceipt});
  }else if(stages.citationRepairPromptVersion===2){
    await attestAutomaticCitationRepairInTransaction(tx,run,stages,payload,repairPayload,Sql);
  }
  let checked;
  try{
    const receipts=await import('./composition-plan-conformance-receipt.mjs');
    checked=receipts.attestSavedCompositionPlanConformanceReport({planDocument:state.planDocument,composition:state.composition,report,
      sourceReceipt:payload,repairReceipt:repairPayload});
  }catch(errorValue){
    error('composition_plan_conformance_required',`The saved Plan-to-score receipt is invalid: ${errorValue.message}`);
  }
  if(checked.status!==expectedStatus)error('composition_plan_conformance_required',expectedStatus==='pass'?'The saved Plan-to-score review no longer matches the complete composition.':'The source Plan-to-score assessment is no longer the exact original negative review.');
}

/** Called inside the Coproducer proposal transaction; either both the proposal and run completion commit, or neither does. */
export async function completeCompositionRunWithProposalInTransaction(tx,{songId,runId,reviewId,leaseToken,proposalId,planSha256,referenceSetSha256,compositionSha256},{Sql=sql}={}) {
  const song=requireUuid(songId,'songId'),runIdentity=requireUuid(runId,'runId'),reviewIdentity=requireUuid(reviewId,'reviewId'),proposalIdentity=requireUuid(proposalId,'proposalId'),token=requireUuid(leaseToken,'leaseToken');
  const {p,review}=await approved(tx,song,reviewIdentity,null,Sql);
  const rows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('run',Sql.UniqueIdentifier,runIdentity).query(`SELECT ${compositionRunProjection('r')},CASE WHEN r.LeaseExpiresAt>SYSUTCDATETIME() THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END AS LeaseIsLive FROM dbo.CompositionRuns r WITH(UPDLOCK,HOLDLOCK) WHERE r.SongId=@song AND r.RunId=@run;`);
  const run=rows.recordset[0];
  if(!run)error('invalid_composition_run','The composition run no longer exists.');
  if(String(run.Status)!=='running'||String(run.LeaseToken||'').toLowerCase()!==token.toLowerCase()||!run.LeaseIsLive)error('composition_lease_lost','The composition worker no longer owns a live run lease.');
  const state=parseRunState(run),composition=state.composition,provenance=composition?.provenance;
  if(run.ReviewId.toLowerCase()!==reviewIdentity.toLowerCase()
    ||state.baseRevisionId?.toLowerCase()!==review.planRevisionId
    ||state.planSha256!==review.planSha256||state.planSha256!==planSha256
    ||state.referenceSetSha256!==review.referenceSetSha256||state.referenceSetSha256!==referenceSetSha256
    ||state.compositionSha256!==compositionSha256||!composition
    ||(state.compositionTitle!==undefined&&composition?.title!==state.compositionTitle)
    ||sha256Hex(stableJson(composition))!==compositionSha256
    ||provenance?.runId?.toLowerCase()!==runIdentity.toLowerCase()
    ||provenance?.planReviewId?.toLowerCase()!==reviewIdentity.toLowerCase()
    ||provenance?.referenceSetSha256!==referenceSetSha256
    ||composition.sourcePlanRevisionId?.toLowerCase()!==state.baseRevisionId.toLowerCase()
    ||composition.sourceIntegrity?.canonicalDocumentSha256!==planSha256
    ||planContentHash(state.planDocument)!==review.planSha256
    ||stableJson(provenance?.approvedPlanDocument)!==stableJson(p.document))error('invalid_composition_run','This proposal does not match the completed result of the current approved composition run.');
  const recoverySupport=await readCompositionSemanticRepairSupportInTransaction(tx,song,runIdentity,state,Sql);
  const continuationRecoveryHistory=await attestCompositionContinuationInTransaction(tx,song,runIdentity,reviewIdentity,state,Sql,{runStatus:run.Status,leaseToken:token,sourceBundle:recoverySupport.sourceRuns[0]??null});
  if(state.seedSource?.kind==='held_complete_draft_continuation'&&(state.citationRepairRecoveryMode||state.citationRepairRecoveryDecisions!==undefined))
    await attestCompletedCitationRecoveryInTransaction(tx,{id:runIdentity,songId:song,reviewId:reviewIdentity,status:run.Status,state},continuationRecoveryHistory,Sql);
  const semanticRepairHistory=await attestCompositionSemanticRepairsInTransaction(tx,song,runIdentity,reviewIdentity,state,Sql,{runStatus:run.Status,leaseToken:token,...recoverySupport});
  await attestKeptCompositionRecoveriesInTransaction(tx,{songId:song,runId:runIdentity,reviewId:reviewIdentity,state,Sql,runStatus:run.Status,
    leaseToken:token,...recoverySupport,semanticRepairHistory});
  await attestPlanConformance(tx,song,runIdentity,state,Sql,{reviewId:reviewIdentity});
  const updated=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('run',Sql.UniqueIdentifier,runIdentity).input('token',Sql.UniqueIdentifier,token).input('proposal',Sql.UniqueIdentifier,proposalIdentity).query(`UPDATE dbo.CompositionRuns SET Status='completed',ProposalId=@proposal,LeaseToken=NULL,LeaseExpiresAt=NULL,UpdatedAt=SYSUTCDATETIME() WHERE SongId=@song AND RunId=@run AND Status='running' AND LeaseToken=@token AND LeaseExpiresAt>SYSUTCDATETIME(); SELECT @@ROWCOUNT AS Updated;`);
  if(updated.recordset[0]?.Updated!==1)error('composition_lease_lost','The composition worker lost its lease before its proposal could be published.');
  return {songId:song,runId:runIdentity,reviewId:reviewIdentity,proposalId:proposalIdentity,status:'completed'};
}
function runRow(r) { return r ? {id:r.RunId.toLowerCase(),songId:r.SongId.toLowerCase(),reviewId:r.ReviewId.toLowerCase(),status:r.Status,state:parseRunState(r),proposalId:r.ProposalId?.toLowerCase() || null,createdAt:r.CreatedAt,updatedAt:r.UpdatedAt,leaseExpiresAt:r.LeaseExpiresAt} : null; }

function attachedKeptRecoveryDecisions(state){
  const decisions=state?.unitRecoveryDecisions??[],attachments=state?.unitRecoveryAttachments??[];
  if(!Array.isArray(decisions)||!Array.isArray(attachments))error('composition_recovery_history_invalid','Saved correction decisions and attachments must be arrays.');
  const attachedIds=new Set(attachments.map(item=>item?.decisionId).filter(Boolean));
  return decisions.filter(decision=>decision?.status==='kept'&&attachedIds.has(decision.id));
}

async function readManualRecoveryReceiptsInTransaction(tx,songId,runId,state,Sql=sql){
  const decisions=attachedKeptRecoveryDecisions(state).filter(decision=>decision.source?.mode!=='continuation_source');
  const attemptIds=[...new Set(decisions.map(decision=>decision.source?.attemptId).filter(Boolean).map(value=>requireUuid(value,'recovery.source.attemptId')))];
  if(!attemptIds.length)return [];
  const receiptAttemptIds=new Set(attemptIds);
  for(const attemptId of attemptIds){
    const attempt=state.attempts?.find(item=>item?.id?.toLowerCase()===attemptId.toLowerCase());
    if(!attempt||!Number.isSafeInteger(attempt.attempt)||attempt.attempt<1)continue;
    for(const previous of state.attempts.filter(item=>item?.stage===attempt.stage&&Number.isSafeInteger(item?.attempt)&&item.attempt===attempt.attempt-1)){
      if(typeof previous.id==='string')receiptAttemptIds.add(requireUuid(previous.id,'recovery.previousAttemptId'));
    }
  }
  const rows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,songId).input('run',Sql.UniqueIdentifier,runId)
    .input('attempts',Sql.NVarChar(Sql.MAX),stableJson([...receiptAttemptIds]))
    .query("SELECT AttemptEventId,AttemptId,Stage,AttemptNumber,EventType,PayloadJson,CreatedAt FROM dbo.CompositionRunProviderAttemptEvents WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@run AND AttemptId IN (SELECT TRY_CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@attempts)) AND EventType IN ('started','completed','validation_failed') ORDER BY EventOrdinal;");
  const receipts=[];
  for(const attemptId of attemptIds){
    const attempt=state.attempts?.find(item=>item?.id?.toLowerCase()===attemptId.toLowerCase());
    if(!attempt)error('composition_recovery_receipt_invalid','A kept correction’s original attempt is unavailable in the saved run.');
    const events=rows.recordset.filter(item=>item.AttemptId.toLowerCase()===attemptId.toLowerCase());
    const started=events.filter(item=>item.EventType==='started'),completed=events.filter(item=>item.EventType==='completed'),failed=events.filter(item=>item.EventType==='validation_failed');
    const expectsFailure=attempt.status==='failed'&&attempt.validationFailed===true;
    if(started.length!==1||completed.length!==1||failed.length!==(expectsFailure?1:0)
      ||events.some(item=>item.Stage!==attempt.stage||Number(item.AttemptNumber)!==Number(attempt.attempt))){
      error('composition_recovery_receipt_invalid','The exact SQL started/completed correction attempt events are unavailable or inconsistent.');
    }
    const completedPayload=parseStoredJson(completed[0].PayloadJson,'kept correction provider completion');
    if(!completedPayload||typeof completedPayload!=='object'||!completedPayload.evidence||completedPayload.output===undefined){
      error('composition_recovery_receipt_invalid','The immutable completed correction response is unavailable.');
    }
    const startedPayload=parseStoredJson(started[0].PayloadJson,'kept correction provider start');
    const exactRequest=same(startedPayload.input,completedPayload.evidence.input)&&startedPayload.instructions===completedPayload.evidence.instructions;
    if(!exactRequest&&!legacyRetryRequestMatches({state,attempt,started,completed,failed,rows:rows.recordset,startedPayload,completedPayload})){
      error('composition_recovery_receipt_invalid','The correction completion does not match its exact SQL started request.');
    }
    const eventIds=Array.isArray(attempt.evidenceRef?.providerAttemptEventIds)?attempt.evidenceRef.providerAttemptEventIds.map(value=>String(value).toLowerCase()):[];
    if(eventIds.length&&[started[0],completed[0],...(expectsFailure?[failed[0]]:[])].some(item=>!eventIds.includes(item.AttemptEventId.toLowerCase()))){
      error('composition_recovery_receipt_invalid','The saved correction attempt does not reference its exact SQL events.');
    }
    if(expectsFailure){
      const failedPayload=parseStoredJson(failed[0].PayloadJson,'kept correction validation failure');
      if(!same(failedPayload,{evidence:completedPayload.evidence,output:completedPayload.output,error:attempt.error})){
        error('composition_recovery_receipt_invalid','The kept correction’s validation-failure tombstone differs from its immutable provider response.');
      }
    }
    receipts.push({attemptId,receipt:{output:completedPayload.output,evidence:completedPayload.evidence}});
  }
  return receipts;
}

function legacyRetryRequestMatches({state,attempt,started,completed,failed,rows,startedPayload,completedPayload}){
  // Before retry inputs were persisted, `started` contained the base request
  // while the completed provider evidence also contained its bounded repair
  // context. Accept only attempt 1, and rebuild that one field from the fully
  // authenticated same-stage attempt 0 SQL tombstone.
  const currentAttemptFailed=attempt.attempt===1&&attempt.status==='failed'&&attempt.validationFailed===true;
  const currentAttemptCompleted=attempt.attempt===1&&attempt.status==='completed'&&attempt.validationFailed!==true;
  if((!currentAttemptFailed&&!currentAttemptCompleted)
    ||!startedPayload?.input||typeof startedPayload.input!=='object'||Array.isArray(startedPayload.input)
    ||Object.hasOwn(startedPayload.input,'repair')
    ||!completedPayload?.evidence?.input||typeof completedPayload.evidence.input!=='object'||Array.isArray(completedPayload.evidence.input)
    ||!Object.hasOwn(completedPayload.evidence.input,'repair')
    ||startedPayload.instructions!==completedPayload.evidence.instructions)return false;
  const previousAttempts=(state.attempts||[]).filter(item=>item?.stage===attempt.stage&&item?.attempt===0);
  if(previousAttempts.length!==1)return false;
  const previous=previousAttempts[0];
  if(typeof previous.id!=='string'||previous.status!=='failed'||previous.validationFailed!==true
    ||!previous.error||typeof previous.error.message!=='string'||typeof previous.error.code!=='string')return false;
  const previousId=previous.id.toLowerCase();
  const previousEvents=rows.filter(item=>item.AttemptId.toLowerCase()===previousId);
  const priorStarted=previousEvents.filter(item=>item.EventType==='started');
  const priorCompleted=previousEvents.filter(item=>item.EventType==='completed');
  const priorFailed=previousEvents.filter(item=>item.EventType==='validation_failed');
  if(priorStarted.length!==1||priorCompleted.length!==1||priorFailed.length!==1
    ||previousEvents.some(item=>item.Stage!==attempt.stage||Number(item.AttemptNumber)!==0))return false;
  const priorStartedPayload=parseStoredJson(priorStarted[0].PayloadJson,'prior kept correction provider start');
  const priorCompletedPayload=parseStoredJson(priorCompleted[0].PayloadJson,'prior kept correction provider completion');
  const priorFailedPayload=parseStoredJson(priorFailed[0].PayloadJson,'prior kept correction validation failure');
  const priorEvidence=priorCompletedPayload?.evidence;
  if(!priorEvidence||priorCompletedPayload.output===undefined||!priorStartedPayload?.input
    ||!completedAttemptEvidenceMatchesOutputText(priorEvidence,priorCompletedPayload.output)
    ||!same(priorStartedPayload.input,priorEvidence.input)
    ||priorStartedPayload.instructions!==priorEvidence.instructions
    ||!same(priorFailedPayload,{evidence:priorEvidence,output:priorCompletedPayload.output,error:previous.error})
    ||previous.outputSha256!==sha256Hex(stableJson(priorCompletedPayload.output))
    ||previous.evidenceSummary?.providerOutputSha256!==sha256Hex(stableJson(priorEvidence.output)))return false;
  const previousEventIds=Array.isArray(previous.evidenceRef?.providerAttemptEventIds)
    ?previous.evidenceRef.providerAttemptEventIds.map(value=>String(value).toLowerCase()):[];
  const expectedPreviousEventIds=[priorStarted[0],priorCompleted[0],priorFailed[0]].map(item=>item.AttemptEventId.toLowerCase());
  if(previousEventIds.length!==3||new Set(previousEventIds).size!==3
    ||expectedPreviousEventIds.some(id=>!previousEventIds.includes(id)))return false;
  if(!same(priorStartedPayload.input,startedPayload.input)
    ||priorStartedPayload.instructions!==startedPayload.instructions)return false;
  const expectedRepair={error:previous.error.message,previousOutput:priorCompletedPayload.output};
  return same(completedPayload.evidence.input,{...startedPayload.input,repair:expectedRepair});
}

function completedAttemptEvidenceMatchesOutputText(evidence,parsedOutput){
  if(!evidence||typeof evidence!=='object'||Array.isArray(evidence)
    ||evidence.status!=='completed'||!Number.isInteger(evidence.httpStatus)||evidence.httpStatus<200||evidence.httpStatus>=300
    ||evidence.requestedModel!=='gpt-6-luna'||evidence.resolvedModel!=='gpt-6-luna'||evidence.reasoningEffort!=='max'
    ||(evidence.outcome!=null&&['unknown','failed','error'].includes(String(evidence.outcome).toLowerCase()))
    ||!parsedOutput||typeof parsedOutput!=='object'||Array.isArray(parsedOutput)||!Array.isArray(evidence.output))return false;
  let outputText='',found=false;
  for(const item of evidence.output){
    if(!item||typeof item!=='object'||Array.isArray(item))continue;
    for(const content of Array.isArray(item.content)?item.content:[]){
      if(!content||typeof content!=='object'||Array.isArray(content)||content.type!=='output_text')continue;
      if(typeof content.text!=='string')return false;
      found=true;outputText+=content.text;
    }
  }
  if(!found)return false;
  try{return same(JSON.parse(outputText),parsedOutput);}
  catch{return false;}
}

function heldProviderEventProof({sourceRun,attempt,events,stage,outputSha256,validationFailedSource=false,includePayloads=false}={}){
  const attemptId=requireUuid(attempt?.id,'held provider attempt id');
  const attemptEvents=events.filter(item=>String(item.AttemptId).toLowerCase()===attemptId.toLowerCase());
  const started=attemptEvents.filter(item=>item.EventType==='started'),completed=attemptEvents.filter(item=>item.EventType==='completed');
  const tombstones=attemptEvents.filter(item=>item.EventType==='validation_failed');
  const statusValid=validationFailedSource?attempt.status==='failed'&&attempt.validationFailed===true:attempt.status==='completed'&&attempt.validationFailed!==true;
  if(attempt.stage!==stage||!statusValid||!Number.isSafeInteger(attempt.attempt)
    ||started.length!==1||completed.length!==1||tombstones.length>(validationFailedSource?1:0)||attemptEvents.length!==2+tombstones.length
    ||attemptEvents.some(item=>item.Stage!==stage||Number(item.AttemptNumber)!==attempt.attempt))
    error('composition_held_draft_source_invalid',`The completed ${stage} provider attempt does not have one exact SQL start and completion.`);
  const startedPayload=parseStoredJson(started[0].PayloadJson,`${stage} provider start`);
  const completedPayload=parseStoredJson(completed[0].PayloadJson,`${stage} provider completion`);
  const evidence=completedPayload?.evidence,output=completedPayload?.output;
  if(tombstones.length){
    const rejected=parseStoredJson(tombstones[0].PayloadJson,`${stage} validation failure`);
    if(!same(rejected?.output,output)||!same(rejected?.evidence,evidence))
      error('composition_held_draft_source_invalid','The failed authoring tombstone differs from its immutable completion.');
  }
  if(!startedPayload||typeof startedPayload!=='object'||!startedPayload.input||typeof startedPayload.instructions!=='string'
    ||!evidence||!same(evidence.input,startedPayload.input)||evidence.instructions!==startedPayload.instructions
    ||!completedAttemptEvidenceMatchesOutputText(evidence,output)
    ||attempt.outputSha256!==sha256Hex(stableJson(output))||attempt.outputSha256!==outputSha256
    ||(attempt.evidenceSummary?.providerOutputSha256!==undefined&&attempt.evidenceSummary.providerOutputSha256!==sha256Hex(stableJson(evidence.output)))
    ||(attempt.evidenceSummary?.requestSha256!==undefined&&attempt.evidenceSummary.requestSha256!==evidence.requestSha256)){
    error('composition_held_draft_source_invalid',`The ${stage} completion does not match its saved provider evidence and run-state digest.`);
  }
  const referenced=Array.isArray(attempt.evidenceRef?.providerAttemptEventIds)?attempt.evidenceRef.providerAttemptEventIds.map(value=>String(value).toLowerCase()):[];
  if(referenced.length&&[started[0],completed[0]].some(item=>!referenced.includes(String(item.AttemptEventId).toLowerCase())))
    error('composition_held_draft_source_invalid',`The ${stage} provider attempt does not reference its exact durable SQL events.`);
  return {attemptId,stage,attemptNumber:attempt.attempt,outputSha256:attempt.outputSha256,
    evidenceSha256:hash(evidence),startedPayloadSha256:hash(startedPayload),startedEventId:String(started[0].AttemptEventId).toLowerCase(),
    completedEventId:String(completed[0].AttemptEventId).toLowerCase(),completedPayloadSha256:hash(completedPayload),output,...(includePayloads?{started:startedPayload,completion:completedPayload}:{})};
}

export async function authenticateHeldDraftUnitOriginsInTransaction(tx,songId,sourceRun,canonicalUnits,Sql=sql,{manualRecoveryReceipts=[],semanticRepairHistory=null,continuationRecoveryHistory=null}={}){
  const state=sourceRun.state,planDocument=state.planDocument,plan=planDocument.musicalPlan??planDocument;
  if(!Array.isArray(canonicalUnits)||canonicalUnits.length!==plan.occurrences.length)
    error('composition_held_draft_source_invalid','The held source does not retain the complete ordered approved form.');
  const seedSource=state.seedSource;
  const imported=Boolean(seedSource);
  const semanticBase=state.semanticRepairIntents?.[0]?.baselineUnits;
  const expectedUnits=imported?state.seededUnits:(Array.isArray(semanticBase)?semanticBase:canonicalUnits);
  if(!Array.isArray(expectedUnits)||expectedUnits.length!==plan.occurrences.length)
    error('composition_held_draft_source_invalid','The held source does not retain an authenticated baseline for its complete score.');
  if(imported&&(!Array.isArray(state.seededUnits)||!state.seededPalette||typeof state.seededPalette!=='object'||Array.isArray(state.seededPalette)))
    error('composition_held_draft_source_invalid','The held continuation is missing its immutable imported score snapshots.');
  const importedReplayUnits=continuationRecoveryHistory?.units??semanticRepairHistory?.units??null;
  const importedReplayComposition=continuationRecoveryHistory?.current??semanticRepairHistory;
  if(imported&&importedReplayUnits&&(!same(importedReplayUnits,canonicalUnits)
    ||!same(importedReplayComposition?.composition,state.composition)||importedReplayComposition?.compositionSha256!==state.compositionSha256))
    error('composition_held_draft_source_invalid','The authenticated imported-score correction history does not end at the retained complete units and composition.');

  const decisions=attachedKeptRecoveryDecisions(state);
  const decisionByOccurrence=new Map();
  for(const decision of decisions){
    const occurrenceId=decision.source?.occurrenceId;
    if(typeof occurrenceId!=='string')error('composition_held_draft_source_invalid','A kept held-source correction has no pinned occurrence identity.');
    const prior=decisionByOccurrence.get(occurrenceId)||[];prior.push(decision);decisionByOccurrence.set(occurrenceId,prior);
  }
  const allAttempts=Array.isArray(state.attempts)?state.attempts:[];
  const wantedAttempts=allAttempts.filter(attempt=>attempt?.id&&((attempt.stage==='shared_palette')||/^occurrence:/.test(attempt.stage||'')));
  const attemptIds=[...new Set(wantedAttempts.map(attempt=>requireUuid(attempt.id,'held provider attempt id')))];
  let events=[];
  if(attemptIds.length){
    const rows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,songId).input('run',Sql.UniqueIdentifier,sourceRun.id)
      .input('attempts',Sql.NVarChar(Sql.MAX),stableJson(attemptIds))
      .query("SELECT AttemptEventId,AttemptId,Stage,AttemptNumber,EventType,PayloadJson FROM dbo.CompositionRunProviderAttemptEvents WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@run AND AttemptId IN (SELECT TRY_CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@attempts)) AND EventType IN ('started','completed','failed','outcome_unknown','validation_failed') ORDER BY EventOrdinal;");
    events=rows.recordset;
  }
  const origins=[];
  let paletteOrigin;
  if(imported){
    if(hash(state.seededPalette)!==hash(state.palette))error('composition_held_draft_source_invalid','The held continuation palette differs from its immutable imported snapshot.');
    paletteOrigin={kind:'authenticated_continuation_seed',seedSourceSha256:hash(seedSource),paletteSha256:hash(state.palette)};
  }else{
    const palettes=allAttempts.filter(attempt=>attempt?.stage==='shared_palette'&&attempt.status==='completed'&&attempt.validationFailed!==true);
    if(palettes.length!==1)error('composition_held_draft_source_invalid','The held source palette must have one uniquely completed provider origin.');
    const receipt=heldProviderEventProof({sourceRun,attempt:palettes[0],events,stage:'shared_palette',outputSha256:hash(state.palette)});
    if(!same(receipt.output,state.palette))error('composition_held_draft_source_invalid','The held source shared palette differs from its exact completed provider output.');
    paletteOrigin={kind:'provider_completion',...Object.fromEntries(Object.entries(receipt).filter(([key])=>key!=='output'))};
  }

  const compiledPrefix=[];
  for(let index=0;index<plan.occurrences.length;index++){
    const occurrence=plan.occurrences[index],expected=expectedUnits[index];
    if(!expected||expected.occurrenceId!==occurrence.id)error('composition_held_draft_source_invalid','The held score baseline does not follow approved occurrence order.');
    if(imported){
      if(!same(expected,canonicalUnits[index])&&(!Array.isArray(importedReplayUnits)||!same(importedReplayUnits[index],canonicalUnits[index])))
        error('composition_held_draft_source_invalid','The imported held score differs from its authenticated complete source snapshot.');
      compiledPrefix.push(expected);
      origins.push({occurrenceId:occurrence.id,kind:'authenticated_continuation_seed',seedSourceSha256:hash(seedSource),unitSha256:hash(expected)});
      continue;
    }

    const correctionAudits=(state.motifReceiptCorrections??[]).filter(item=>item.targetOccurrenceId===occurrence.id);
    const correctionAttempts=allAttempts.filter(attempt=>attempt?.stage?.startsWith(`occurrence:${occurrence.id}:motif_receipts:`));
    if(correctionAudits.length||correctionAttempts.length){
      if(correctionAudits.length!==1||correctionAttempts.length!==1)
        error('composition_held_draft_source_invalid','A corrected held section requires one exact metadata successor and attachment.');
      const audit=correctionAudits[0],correctionAttempt=correctionAttempts[0];
      const sourceAttempts=allAttempts.filter(attempt=>attempt?.id===audit.sourceAttemptId&&attempt.stage===`occurrence:${occurrence.id}`);
      if(sourceAttempts.length!==1||audit.correctionAttemptId!==correctionAttempt.id)
        error('composition_held_draft_source_invalid','The held metadata correction has no exact source and successor identities.');
      const sourceAttempt=sourceAttempts[0];
      const sourceReceipt=heldProviderEventProof({sourceRun,attempt:sourceAttempt,events,stage:sourceAttempt.stage,
        outputSha256:sourceAttempt.outputSha256,validationFailedSource:true,includePayloads:true});
      const correctionReceipt=heldProviderEventProof({sourceRun,attempt:correctionAttempt,events,stage:correctionAttempt.stage,
        outputSha256:correctionAttempt.outputSha256,includePayloads:true});
      try{
        const repair=buildFreshCompositionMotifRepair({run:sourceRun,sourceAttempt,started:sourceReceipt.started,
          completion:sourceReceipt.completion,priorUnits:compiledPrefix});
        const rebuilt=authenticateFreshCompositionMotifCorrection({repair,attempt:correctionAttempt,
          started:correctionReceipt.started,completion:correctionReceipt.completion});
        const keptOrigin=(decisionByOccurrence.get(occurrence.id)||[]).find(decision=>same(decision.baselineUnit,rebuilt.unit)&&same(decision.correctedUnit,expected));
        if(!same(rebuilt.motifReceiptCorrection,audit)||!same(rebuilt.unit,expected)&&!keptOrigin)
          error('composition_held_draft_source_invalid','The held metadata successor cannot reconstruct the exact attached section and audit.');
        compiledPrefix.push(rebuilt.unit);
        origins.push({occurrenceId:occurrence.id,kind:'motif_receipt_correction',sourceAttemptId:sourceAttempt.id,
          correctionAttemptId:correctionAttempt.id,sourceCompletedEventId:sourceReceipt.completedEventId,
          correctionCompletedEventId:correctionReceipt.completedEventId,correctionAuditSha256:hash(audit),unitSha256:hash(rebuilt.unit)});
        continue;
      }catch(caught){error('composition_held_draft_source_invalid',`The held metadata successor failed authenticated replay: ${caught.message}`);}
    }
    const completed=allAttempts.filter(attempt=>attempt?.stage===`occurrence:${occurrence.id}`&&attempt.status==='completed'&&attempt.validationFailed!==true);
    const kept=decisionByOccurrence.get(occurrence.id)||[];
    if(completed.length!==1){
      const decision=kept.find(item=>same(item.baselineUnit,expected)||same(item.correctedUnit,expected));
      if(!decision||!decision.source?.attemptId||!manualRecoveryReceipts.some(item=>item.attemptId.toLowerCase()===decision.source.attemptId.toLowerCase()))
        error('composition_held_draft_source_invalid',`The held section ${occurrence.id} has no unique completed provider origin or attached authenticated correction source.`);
      compiledPrefix.push(expected);
      origins.push({occurrenceId:occurrence.id,kind:'kept_correction_source',decisionId:decision.id,proposalSha256:decision.proposalSha256,
        sourceAttemptId:decision.source.attemptId,baselineUnitSha256:hash(decision.baselineUnit),correctedUnitSha256:hash(decision.correctedUnit)});
      continue;
    }
    const attempt=completed[0];
    const receipt=heldProviderEventProof({sourceRun,attempt,events,stage:`occurrence:${occurrence.id}`,outputSha256:attempt.outputSha256});
    let authored;
    try{
      const canonical=normalizeAuthoredCompositionMotifPlacements(receipt.output,{planDocument,occurrenceId:occurrence.id,
        contractVersion:attempt.authoringContractVersion??1,priorUnits:compiledPrefix});
      authored=expandCompositionPatterns(normalizeCompositionUnitRationals(canonical));
      const identified=compileCompositionEventIdentities({unit:authored,planDocument,priorUnits:compiledPrefix});
      const reordered=reorderCompositionUnitEntryVoiceV3(identified.unit);
      const compiled=compileCompositionBoundaryReceipts({planDocument,units:[...compiledPrefix,reordered.unit]});
      const candidate=validateCompositionUnitV3(compiled.compiledUnits.at(-1),{planDocument,planRevisionId:state.baseRevisionId,
        planSha256:state.planSha256,runId:sourceRun.id,occurrenceId:occurrence.id});
      validateUnitSourceLocks(candidate,plan,state.references,occurrence);
      if(!same(candidate,expected)){
        const decision=kept.find(item=>same(item.baselineUnit,expected)||same(item.correctedUnit,canonicalUnits[index]));
        if(!decision)error('composition_held_draft_source_invalid',`The held section ${occurrence.id} cannot be rebuilt from its exact provider completion and authored compilation steps.`);
        origins.push({occurrenceId:occurrence.id,kind:'kept_correction_source',decisionId:decision.id,proposalSha256:decision.proposalSha256,
          sourceAttemptId:decision.source?.attemptId||null,baselineUnitSha256:hash(decision.baselineUnit),correctedUnitSha256:hash(decision.correctedUnit),
          providerSourceAttemptId:receipt.attemptId,providerOutputSha256:receipt.outputSha256,completedEventId:receipt.completedEventId});
      }else origins.push({occurrenceId:occurrence.id,kind:'provider_completion',attemptId:receipt.attemptId,attemptNumber:receipt.attemptNumber,
        outputSha256:receipt.outputSha256,completedEventId:receipt.completedEventId,completedPayloadSha256:receipt.completedPayloadSha256,
        canonicalUnitSha256:hash(candidate)});
      compiledPrefix.push(candidate);
    }catch(errorValue){
      if(errorValue instanceof HttpError)throw errorValue;
      error('composition_held_draft_source_invalid',`The held section ${occurrence.id} failed exact provider-origin reconstruction: ${errorValue.message}`);
    }
  }
  if(!imported){
    const expectedCurrent=semanticRepairHistory?.units??canonicalUnits;
    // A semantic history starts from expectedUnits and independently replays each later edit.
    if(!same(expectedCurrent,canonicalUnits)||(semanticRepairHistory&&(
      !same(semanticRepairHistory.composition,state.composition)||semanticRepairHistory.compositionSha256!==state.compositionSha256)))
      error('composition_held_draft_source_invalid','The authenticated score-correction history does not end at the retained complete units and composition.');
    const attachmentByOccurrence=new Map();
    for(const decision of decisions){
      const occurrenceId=decision.source.occurrenceId,prior=attachmentByOccurrence.get(occurrenceId)||[];prior.push(decision);attachmentByOccurrence.set(occurrenceId,prior);
    }
    for(let index=0;index<compiledPrefix.length;index++){
      const actual=canonicalUnits[index],baseline=compiledPrefix[index];
      if(same(actual,baseline))continue;
      // SQL replay already authenticated the automatic and later manual edits.
      // Accept only its exact final unit, still bound to the complete score above.
      if(semanticRepairHistory&&same(actual,semanticRepairHistory.units[index]))continue;
      const decision=(attachmentByOccurrence.get(plan.occurrences[index].id)||[]).at(-1);
      if(!decision||!same(actual,decision.correctedUnit))error('composition_held_draft_source_invalid',`The held section ${plan.occurrences[index].id} is neither its authenticated baseline nor its exact kept correction.`);
    }
  }
  const proofCore={schemaVersion:1,sourceRunId:sourceRun.id,sourceRunStateSha256:hash(state),sourceCompositionSha256:state.compositionSha256,
    paletteOrigin,unitOrigins:origins,manualRecoveryReceiptHashes:manualRecoveryReceipts.map(item=>({attemptId:item.attemptId,outputSha256:hash(item.receipt.output),evidenceSha256:hash(item.receipt.evidence)})),
    semanticRepairHistorySha256:semanticRepairHistory?hash({audits:semanticRepairHistory.audits,units:semanticRepairHistory.units,compositionSha256:semanticRepairHistory.compositionSha256}):null,
    ...(continuationRecoveryHistory?.attachments.length?{continuationRecoveryHistorySha256:hash({
      seedSourceSha256:hash(seedSource),decisions:continuationRecoveryHistory.decisions.filter(decision=>decision.status==='kept'),
      attachments:continuationRecoveryHistory.attachments,units:continuationRecoveryHistory.units,
      compositionSha256:continuationRecoveryHistory.current.compositionSha256
    })}:{})};
  return hash(proofCore);
}

async function readCompositionContinuationSourceInTransaction(tx,songId,sourceRunId,Sql=sql,{expectedCompositionSha256=null,expectedStateSha256=null,sourceStack=[],sourceMode='completed_composition'}={}) {
  const song=requireUuid(songId,'songId'),sourceIdentity=requireUuid(sourceRunId,'sourceRunId');
  if(!['completed_composition','held_complete_draft','authenticated_lineage'].includes(sourceMode))error('composition_continuation_source_invalid','The saved-score source mode is unsupported.');
  const runRows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('run',Sql.UniqueIdentifier,sourceIdentity)
    .query(`SELECT ${compositionRunProjection()} FROM dbo.CompositionRuns WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@run;`);
  const row=runRows.recordset[0];
  if(!row)throw new HttpError(404,'not_found','The completed source composition run was not found for this Song.');
  const sourceRun=runRow(row),state=sourceRun.state;
  const heldDraft=sourceMode==='held_complete_draft'||(sourceMode==='authenticated_lineage'&&sourceRun.status==='review_required');
  if(heldDraft){
    if(sourceRun.status!=='review_required'||sourceRun.proposalId!=null)error('composition_held_draft_source_invalid','Only a complete held draft without a published proposal can be continued in this mode.');
    if(state?.requiresPlanConformance!==true)error('composition_held_draft_source_invalid','A held draft must require a full-score Plan-to-score review.');
  }else if(sourceRun.status!=='completed'||!sourceRun.proposalId)error('composition_continuation_source_invalid','Only a completed composition with its linked saved proposal can be continued.');
  if(!state||typeof state!=='object'||Array.isArray(state)||!state.composition||!state.planDocument||!Array.isArray(state.references))error('composition_continuation_source_invalid','The source run is missing its approved Plan, references, or complete score.');
  const sourceRunStateSha256=hash(state);
  if(expectedStateSha256!=null){
    if(typeof expectedStateSha256!=='string'||!SHA256.test(expectedStateSha256))throw new HttpError(400,'invalid_composition_continuation','The selected source run state needs its lowercase SHA-256 hash.');
    if(expectedStateSha256!==sourceRunStateSha256)error('composition_held_draft_source_stale','The held draft changed. Reload its exact saved run state before continuing it.');
  }
  const sourceCompositionSha256=state.compositionSha256;
  if(typeof sourceCompositionSha256!=='string'||!SHA256.test(sourceCompositionSha256)||sha256Hex(stableJson(state.composition))!==sourceCompositionSha256)error('composition_continuation_source_invalid','The complete source composition hash does not match its retained score.');
  if(expectedCompositionSha256!=null){
    if(typeof expectedCompositionSha256!=='string'||!SHA256.test(expectedCompositionSha256))throw new HttpError(400,'invalid_composition_continuation','The selected source composition needs its lowercase SHA-256 hash.');
    if(expectedCompositionSha256!==sourceCompositionSha256)error('composition_continuation_source_stale','The selected source composition changed. Reload the saved source before continuing it.');
  }
  const sourcePlanSha256=state.planSha256,sourceReferenceSetSha256=state.referenceSetSha256;
  if(typeof sourcePlanSha256!=='string'||!SHA256.test(sourcePlanSha256)||planContentHash(state.planDocument)!==sourcePlanSha256
    ||typeof sourceReferenceSetSha256!=='string'||!SHA256.test(sourceReferenceSetSha256)||referenceSetHash(state.references)!==sourceReferenceSetSha256){
    error('composition_continuation_source_invalid','The source run Plan or reference-set pins do not match its retained approved inputs.');
  }

  const reviewRows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('review',Sql.UniqueIdentifier,sourceRun.reviewId)
    .query('SELECT ReviewId,SongId,PlanId,PlanRevisionId,PlanSha256,ReferenceSetSha256 FROM dbo.MusicalPlanReviews WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND ReviewId=@review;');
  const review=reviewRows.recordset[0];
  if(!review||review.PlanRevisionId.toLowerCase()!==requireUuid(state.baseRevisionId,'sourceRun.state.baseRevisionId')
    ||review.PlanSha256!==sourcePlanSha256||review.ReferenceSetSha256!==sourceReferenceSetSha256){
    error('composition_continuation_source_invalid','The original Musical Plan Review does not authenticate the source run’s Plan and reference pins.');
  }
  const planId=requireUuid(review.PlanId,'source review PlanId');
  const revisionRows=await request(tx,Sql).input('plan',Sql.UniqueIdentifier,planId).input('revision',Sql.UniqueIdentifier,review.PlanRevisionId)
    .query('SELECT PlanRevisionId,ParentRevisionId,SchemaVersion,DocumentJson FROM dbo.PlanRevisions WITH(UPDLOCK,HOLDLOCK) WHERE PlanId=@plan AND PlanRevisionId=@revision;');
  const sourceRevision=revisionRows.recordset[0];
  if(!sourceRevision||!same(parseStoredJson(sourceRevision.DocumentJson,'source Plan revision'),state.planDocument)
    ||Number(sourceRevision.SchemaVersion)!==Number(state.planDocument.schemaVersion)){
    error('composition_continuation_source_invalid','The source run Plan snapshot differs from its immutable approved Plan revision.');
  }

  let sourceProposal=null;
  let sourceAppliedPlan=null;
  if(!heldDraft){
    const proposalRows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('proposal',Sql.UniqueIdentifier,sourceRun.proposalId)
      .query('SELECT ProposalId,PlanId,SongId,BasePlanRevisionId,Status,OperationsJson,BeforeDocumentJson,AfterDocumentJson,AppliedPlanRevisionId FROM dbo.CoproducerProposals WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND ProposalId=@proposal;');
    const proposalRowValue=proposalRows.recordset[0];
    if(!proposalRowValue)error('composition_continuation_source_invalid','The source run’s linked Coproducer proposal is unavailable.');
    if(proposalRowValue.PlanId.toLowerCase()!==planId||proposalRowValue.SongId.toLowerCase()!==song
      ||proposalRowValue.BasePlanRevisionId.toLowerCase()!==review.PlanRevisionId.toLowerCase()){
      error('composition_continuation_source_invalid','The source proposal is not linked to this Song and its originally approved Plan revision.');
    }
    sourceProposal={
      id:proposalRowValue.ProposalId.toLowerCase(),songId:proposalRowValue.SongId.toLowerCase(),songPlanId:proposalRowValue.PlanId.toLowerCase(),
      baseRevisionId:proposalRowValue.BasePlanRevisionId.toLowerCase(),status:proposalRowValue.Status,
      operations:parseStoredJson(proposalRowValue.OperationsJson,'source proposal operations'),
      beforeDocument:parseStoredJson(proposalRowValue.BeforeDocumentJson,'source proposal before-document'),
      afterDocument:parseStoredJson(proposalRowValue.AfterDocumentJson,'source proposal after-document'),
      appliedRevisionId:proposalRowValue.AppliedPlanRevisionId?.toLowerCase()||null
    };
  }
  if(sourceProposal?.status==='applied'){
    if(!sourceProposal.appliedRevisionId)error('composition_continuation_source_invalid','The applied source proposal is missing its immutable applied revision.');
    const appliedRows=await request(tx,Sql).input('plan',Sql.UniqueIdentifier,planId).input('revision',Sql.UniqueIdentifier,sourceProposal.appliedRevisionId)
      .query('SELECT PlanRevisionId,ParentRevisionId,DocumentJson FROM dbo.PlanRevisions WITH(UPDLOCK,HOLDLOCK) WHERE PlanId=@plan AND PlanRevisionId=@revision;');
    const applied=appliedRows.recordset[0];
    if(!applied)error('composition_continuation_source_invalid','The historical applied source Plan revision is unavailable.');
    sourceAppliedPlan={songId:song,songPlanId:planId,currentRevision:{
      id:applied.PlanRevisionId.toLowerCase(),parentRevisionId:applied.ParentRevisionId?.toLowerCase()||null,
      document:parseStoredJson(applied.DocumentJson,'applied source Plan revision')
    }};
  } else if(sourceProposal?.appliedRevisionId){
    error('composition_continuation_source_invalid','An unapplied source proposal unexpectedly records an applied Plan revision.');
  }

  const referenceIds=state.references.map((reference,index)=>requireUuid(reference?.id,`sourceRun.state.references[${index}].id`));
  if(new Set(referenceIds).size!==referenceIds.length)error('composition_continuation_source_invalid','The source run repeats a saved reference identity.');
  let storedReferences=[];
  if(referenceIds.length){
    const referenceRows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('ids',Sql.NVarChar(Sql.MAX),stableJson(referenceIds))
      .query('SELECT ReferenceId,ContentHash,SnapshotJson FROM dbo.MusicReferenceSnapshots WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND ReferenceId IN (SELECT TRY_CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@ids));');
    if(referenceRows.recordset.length!==referenceIds.length)error('composition_continuation_source_invalid','One or more original immutable source references are unavailable.');
    storedReferences=referenceRows.recordset.map(reference=>{
      const snapshot=parseStoredJson(reference.SnapshotJson,'source reference snapshot');
      if(sha256Hex(stableJson(snapshot))!==reference.ContentHash)error('composition_continuation_source_invalid','An original immutable source reference has a content-hash mismatch.');
      const normalized={...snapshot,id:reference.ReferenceId.toLowerCase(),contentHash:reference.ContentHash};
      delete normalized.createdAt;
      return normalized;
    }).sort((left,right)=>left.id.localeCompare(right.id));
    const retainedReferences=state.references.map(reference=>{const normalized=structuredClone(reference);delete normalized.createdAt;normalized.id=normalized.id.toLowerCase();return normalized;}).sort((left,right)=>left.id.localeCompare(right.id));
    if(!same(storedReferences,retainedReferences))error('composition_continuation_source_invalid','The source run reference snapshots differ from their immutable SQL records.');
  }
  const recoveryDecisionIds=new Set((state.unitRecoveryAttachments||[]).map(item=>item?.decisionId).filter(Boolean));
  const recoveryAttemptIds=[...new Set((state.unitRecoveryDecisions||[])
    .filter(decision=>decision?.status==='kept'&&recoveryDecisionIds.has(decision.id))
    .map(decision=>state.attempts?.find(attempt=>attempt?.id===decision.source?.attemptId&&attempt.validationFailed===true&&attempt.status==='failed')?.id)
    .filter(Boolean))];
  sourceRun.providerAttemptEvents=[];
  if(recoveryAttemptIds.length){
    const eventRows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('run',Sql.UniqueIdentifier,sourceIdentity)
      .input('attempts',Sql.NVarChar(Sql.MAX),stableJson(recoveryAttemptIds))
      .query("SELECT AttemptEventId,AttemptId,Stage,AttemptNumber,EventType,PayloadJson FROM dbo.CompositionRunProviderAttemptEvents WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@run AND AttemptId IN (SELECT TRY_CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@attempts)) AND EventType IN ('completed','validation_failed') ORDER BY EventOrdinal;");
    sourceRun.providerAttemptEvents=eventRows.recordset.map(event=>({
      id:event.AttemptEventId.toLowerCase(),attemptId:event.AttemptId.toLowerCase(),stage:event.Stage,
      attemptNumber:Number(event.AttemptNumber),eventType:event.EventType,payload:parseStoredJson(event.PayloadJson,'recovered provider attempt event')
    }));
  }
  const normalizedSourceId=sourceRun.id.toLowerCase();
  if(sourceStack.includes(normalizedSourceId))error('composition_continuation_source_invalid','The saved continuation source chain contains a cycle.');
  const nextStack=[...sourceStack,normalizedSourceId];
  sourceRun.manualRecoveryReceipts=await readManualRecoveryReceiptsInTransaction(tx,song,sourceIdentity,state,Sql);
  sourceRun.continuationSourceLineage=[];
  if(state.seedSource?.sourceRunId){
    if(nextStack.length>=16)error('composition_continuation_source_invalid','The saved continuation source chain is deeper than the supported verification limit.');
    const ancestor=await readCompositionContinuationSourceInTransaction(tx,song,state.seedSource.sourceRunId,Sql,{
      sourceStack:nextStack,sourceMode:'authenticated_lineage',expectedStateSha256:state.seedSource.sourceRunStateSha256,
      expectedCompositionSha256:state.seedSource.sourceCompositionSha256
    });
    sourceRun.continuationSourceLineage=[ancestor,...(ancestor.sourceRun.continuationSourceLineage??[])];
  }
  sourceRun.continuationSources=[];
  for(const decision of attachedKeptRecoveryDecisions(state).filter(item=>item.source?.mode==='continuation_source')){
    const sourceId=requireUuid(decision.source.sourceRunId,'continuation recovery sourceRunId');
    const bundle=sourceRun.continuationSourceLineage.find(item=>item.sourceRun.id.toLowerCase()===sourceId.toLowerCase());
    if(!bundle)error('composition_continuation_recovery_invalid','A kept imported-unit correction has no source bundle in the saved continuation ancestry.');
    sourceRun.continuationSources.push({decisionId:decision.id,...bundle});
  }
  const recoverySupport={manualRecoveryReceipts:sourceRun.manualRecoveryReceipts,continuationSources:sourceRun.continuationSources};
  const sourceBundle=sourceRun.continuationSourceLineage[0]??null;
  let continuationRecoveryHistory=await attestCompositionContinuationInTransaction(tx,song,sourceRun.id,sourceRun.reviewId,state,Sql,{runStatus:sourceRun.status,sourceBundle});
  const semanticRepairHistory=await attestCompositionSemanticRepairsInTransaction(tx,song,sourceRun.id,sourceRun.reviewId,state,Sql,{runStatus:sourceRun.status,
    ...recoverySupport,sourceRuns:sourceRun.continuationSourceLineage});
  const checkedRecoverySupport=await attestKeptCompositionRecoveriesInTransaction(tx,{songId:song,runId:sourceRun.id,reviewId:sourceRun.reviewId,
    state,Sql,runStatus:sourceRun.status,...recoverySupport,semanticRepairHistory});
  if(heldDraft&&state.seedSource&&!continuationRecoveryHistory&&!semanticRepairHistory?.audits?.length
    &&attachedKeptRecoveryDecisions(state).some(decision=>decision.source?.mode==='continuation_source')){
    try{
      continuationRecoveryHistory=validateCompositionContinuationRecoveryHistory({run:sourceRun,...sourceBundle,
        semanticRepairHistory,verifyCurrentComposition:false});
    }catch(errorValue){
      error('composition_held_draft_source_invalid',`The imported held-score corrections cannot be authenticated: ${errorValue.message}`);
    }
  }
  const citationRecovery=state.seedSource?.kind==='held_complete_draft_continuation'&&(state.citationRepairRecoveryMode||state.citationRepairRecoveryDecisions!==undefined)
    ?await attestCompletedCitationRecoveryInTransaction(tx,sourceRun,continuationRecoveryHistory,Sql):null;
  if(heldDraft&&state.planConformance?.compositionSha256!==state.compositionSha256){
    // Keep the original assessment immutable. SQL authenticates its historical
    // score separately from the complete current score and every kept edit.
    const correctionLineage=await attestHeldDraftCorrectionLineageInTransaction(tx,sourceRun,continuationRecoveryHistory,citationRecovery,Sql);
    Object.defineProperty(sourceRun,'sqlAttestedHeldCorrectionLineage',{value:correctionLineage,enumerable:false,configurable:false,writable:false});
  }else if(state.requiresPlanConformance)await attestPlanConformance(tx,song,sourceRun.id,state,Sql,{expectedStatus:heldDraft?'review_required':'pass',reviewId:sourceRun.reviewId});
  const plan=state.planDocument.musicalPlan??state.planDocument;
  if(!Array.isArray(state.units)||state.units.length!==plan.occurrences.length)error('composition_continuation_source_invalid','The completed source run does not retain one ordered unit for every approved occurrence.');
  const normalizationResults=state.units.map((unit,index)=>{
    const occurrenceId=plan.occurrences[index].id;
    try{
      const checked=validateCompositionUnitV3(unit,{planDocument:state.planDocument,planRevisionId:state.baseRevisionId,
        planSha256:state.planSha256,runId:sourceRun.id,occurrenceId});
      return normalizeLegacyMotifOccurrenceIds({rawUnit:unit,canonicalUnit:checked,occurrenceId});
    }catch(errorValue){
      error('composition_continuation_source_invalid',`The completed source unit ${occurrenceId} cannot be normalized without changing authored data: ${errorValue.message}`);
    }
  });
  const checkedUnits=normalizationResults.map(item=>item.unit);
  let unitNormalization;
  try{
    unitNormalization=buildLegacyMotifOccurrenceNormalizationProof({sourceRunId:sourceRun.id,sourceRunStateSha256,
      rawUnits:state.units,normalizationResults});
  }catch(errorValue){
    error('composition_continuation_source_invalid',`The completed source unit-normalization proof is invalid: ${errorValue.message}`);
  }
  if(unitNormalization){
    if(hash(state)!==sourceRunStateSha256)error('composition_continuation_source_invalid','The raw completed source state changed while deriving its legacy unit-normalization sidecar.');
    Object.defineProperties(sourceRun,{
      continuationCanonicalUnits:{value:checkedUnits,enumerable:false,configurable:false,writable:false},
      continuationUnitNormalization:{value:unitNormalization,enumerable:false,configurable:false,writable:false}
    });
  }
  const rebuiltComposition=assembleCompositionV3({planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,
    runId:sourceRun.id,planReviewId:sourceRun.reviewId,referenceSetSha256:state.referenceSetSha256,units:checkedUnits,
    title:state.compositionTitle??state.composition?.title,reviewState:state.composition?.reviewState??'review_required'});
  if(!same(rebuiltComposition,state.composition)||hash(rebuiltComposition)!==state.compositionSha256||hash(state)!==sourceRunStateSha256){
    error('composition_continuation_source_invalid','The completed source run’s canonical units do not rebuild its exact saved composition.');
  }
  validateCompositionSourceLocks(state.composition,plan,state.references);
  sourceRun.sqlAttestedScore={schemaVersion:1,sourceRunId:sourceRun.id,sourceRunStateSha256,compositionSha256:state.compositionSha256,
    unitsSha256:hash(state.units),planSha256:state.planSha256,referenceSetSha256:state.referenceSetSha256,
    ...(unitNormalization?{canonicalUnitsSha256:hash(checkedUnits),unitNormalizationSha256:unitNormalization.proofSha256}:{})};
  if(heldDraft){
    const unitOriginProofSha256=await authenticateHeldDraftUnitOriginsInTransaction(tx,song,sourceRun,checkedUnits,Sql,{
      manualRecoveryReceipts:checkedRecoverySupport.manualRecoveryReceipts,semanticRepairHistory,continuationRecoveryHistory
    });
    sourceRun.sqlAttestedHeldDraft=buildHeldCompositionDraftSqlAttestation({sourceRun,unitOriginProofSha256});
  }
  return {sourceRun,sourceProposal,sourceAppliedPlan,semanticRepairHistory,
    sourceRuns:sourceRun.continuationSourceLineage,
    manualRecoveryReceipts:checkedRecoverySupport.manualRecoveryReceipts,
    continuationSources:checkedRecoverySupport.continuationSources};
}

async function readSemanticRepairSourceRunsInTransaction(tx,songId,runState,Sql=sql){
  if(!runState?.seedSource)return [];
  const bundles=[],seen=new Set();
  let sourceRunId=runState.seedSource.sourceRunId;
  for(let depth=0;sourceRunId&&depth<16;depth++){
    const identity=requireUuid(sourceRunId,'semanticRepair.sourceRunId');
    if(seen.has(identity.toLowerCase()))error('composition_semantic_repair_source_invalid','The imported composition source lineage contains a cycle.');
    seen.add(identity.toLowerCase());
    const seed=bundles.length?bundles.at(-1).sourceRun.state?.seedSource:runState.seedSource;
    const bundle=await readCompositionContinuationSourceInTransaction(tx,songId,identity,Sql,{
      sourceMode:'authenticated_lineage',...(seed?{expectedStateSha256:seed.sourceRunStateSha256,expectedCompositionSha256:seed.sourceCompositionSha256}:{})
    });
    bundles.push(bundle);
    sourceRunId=bundle.sourceRun.state?.seedSource?.sourceRunId??null;
  }
  if(sourceRunId)error('composition_semantic_repair_source_invalid','The imported composition source lineage is deeper than the supported verification limit.');
  return bundles;
}

async function readContinuationRecoverySourcesInTransaction(tx,songId,runId,state,Sql=sql,sourceRuns=[]){
  const decisions=attachedKeptRecoveryDecisions(state).filter(decision=>decision.source?.mode==='continuation_source');
  if(!decisions.length)return [];
  const sources=[];
  for(const decision of decisions){
    const sourceId=requireUuid(decision.source.sourceRunId,'continuation recovery sourceRunId');
    let bundle=sourceRuns.find(item=>item.sourceRun?.id?.toLowerCase()===sourceId.toLowerCase());
    if(!bundle){
      const seed=state.seedSource;
      bundle=await readCompositionContinuationSourceInTransaction(tx,songId,sourceId,Sql,{
        sourceMode:'authenticated_lineage',...(seed?.sourceRunId?.toLowerCase()===sourceId.toLowerCase()
          ?{expectedStateSha256:seed.sourceRunStateSha256,expectedCompositionSha256:seed.sourceCompositionSha256}: {})
      });
    }
    sources.push({decisionId:decision.id,...bundle});
  }
  return sources;
}

async function readCompositionSemanticRepairSupportInTransaction(tx,songId,runId,state,Sql=sql){
  const sourceRuns=await readSemanticRepairSourceRunsInTransaction(tx,songId,state,Sql);
  const manualRecoveryReceipts=await readManualRecoveryReceiptsInTransaction(tx,songId,runId,state,Sql);
  const continuationSources=await readContinuationRecoverySourcesInTransaction(tx,songId,runId,state,Sql,sourceRuns);
  return {sourceRuns,manualRecoveryReceipts,continuationSources};
}

async function attestKeptCompositionRecoveriesInTransaction(tx,{songId,runId,reviewId,state,Sql=sql,runStatus='completed',leaseToken=null,
  manualRecoveryReceipts=null,continuationSources=null,sourceRuns=[],semanticRepairHistory=null,allowPending=false}={}){
  const decisions=state.unitRecoveryDecisions??[],attachments=state.unitRecoveryAttachments??[];
  if(!Array.isArray(decisions)||!Array.isArray(attachments))error('composition_recovery_history_invalid','Saved correction decisions and attachments must be arrays.');
  const attachedIds=new Set(attachments.map(item=>item?.decisionId).filter(Boolean));
  if((!allowPending&&decisions.some(decision=>decision?.status==='pending'))||decisions.some(decision=>decision?.status==='kept'&&!attachedIds.has(decision.id))
    ||attachments.some(attachment=>!decisions.some(decision=>decision?.id===attachment?.decisionId&&decision.status==='kept'))){
    error('composition_recovery_history_invalid','Every kept correction needs one saved attachment, and pending or dismissed corrections cannot publish.');
  }
  manualRecoveryReceipts??=await readManualRecoveryReceiptsInTransaction(tx,songId,runId,state,Sql);
  continuationSources??=await readContinuationRecoverySourcesInTransaction(tx,songId,runId,state,Sql,sourceRuns);
  const run={id:runId,songId,reviewId,status:runStatus,...(leaseToken?{leaseToken}:{}),state};
  for(const decision of decisions.filter(item=>item?.status==='kept')){
    try{
      if(decision.source?.mode==='continuation_source'){
        const source=continuationSources.find(item=>item.decisionId===decision.id);
        if(!source)throw new Error('The imported source bundle is missing.');
        validateAcceptedCompositionContinuationRecovery({run,decision,...source,semanticRepairHistory,alreadyAttached:true});
      }else{
        const receipt=manualRecoveryReceipts.find(item=>item.attemptId.toLowerCase()===decision.source?.attemptId?.toLowerCase())?.receipt;
        if(!receipt)throw new Error('The exact original provider receipt is missing.');
        validateAcceptedCompositionUnitRecovery({run,decision,receipt,alreadyAttached:true});
      }
    }catch(errorValue){
      error('composition_recovery_history_invalid',`The saved correction ${decision.id} is not authenticated: ${errorValue.message}`);
    }
  }
  return {manualRecoveryReceipts,continuationSources};
}

function semanticRepairRequestFromIntent(intent){
  return {stage:intent.stage,input:intent.input,instructions:intent.instructions,schema:intent.schema,
    providerRequestSha256:intent.requestSha256,intent};
}

function eventTime(value){
  const time=value instanceof Date?value.getTime():Date.parse(value);
  return Number.isFinite(time)?time:null;
}

/** Rebuild every kept semantic correction against its immutable SQL completion receipt. */
async function attestCompositionSemanticRepairsInTransaction(tx,songId,runId,reviewId,state,Sql=sql,{runStatus='completed',leaseToken=null,manualRecoveryReceipts=null,continuationSources=null,sourceRuns=null}={}){
  const intents=state.semanticRepairIntents??[],audits=state.semanticRepairs??[],failures=state.semanticRepairFailures??[];
  if(!Array.isArray(intents)||!Array.isArray(audits)||!Array.isArray(failures))error('composition_semantic_repair_history_invalid','Semantic repair history must use arrays.');
  if(!audits.length&&!failures.length){
    if((state.attempts??[]).some(attempt=>typeof attempt?.stage==='string'&&attempt.stage.startsWith('semantic_repair:')
      &&(attempt.status==='completed'||attempt.validationFailed===true)))
      error('composition_semantic_repair_history_invalid','A completed semantic provider result has no saved success or failure audit.');
    return null;
  }
  if(!intents.length)error('composition_semantic_repair_history_invalid','Semantic outcomes have no immutable prepared request history.');
  sourceRuns??=await readSemanticRepairSourceRunsInTransaction(tx,songId,state,Sql);
  manualRecoveryReceipts??=await readManualRecoveryReceiptsInTransaction(tx,songId,runId,state,Sql);
  continuationSources??=await readContinuationRecoverySourcesInTransaction(tx,songId,runId,state,Sql,sourceRuns);
  const run={id:runId,songId,reviewId,status:runStatus,...(leaseToken?{leaseToken}:{}),state};
  let history;
  try{history=validateCompositionSemanticRepairHistory({run,sourceRuns,manualRecoveryReceipts,continuationSources});}
  catch(errorValue){error('composition_semantic_repair_history_invalid',`The saved semantic correction history is invalid: ${errorValue.message}`);}
  if(!history||history.audits.length!==audits.length)error('composition_semantic_repair_history_invalid','The full semantic correction history could not be replayed.');

  const firstIntent=intents[0];
  if(!firstIntent?.baselineUnits||!firstIntent?.baselineComposition||!firstIntent?.planConformance)
    error('composition_semantic_repair_history_invalid','The original semantic repair intent is unavailable.');
  const sourceState={...state,units:firstIntent.baselineUnits,composition:firstIntent.baselineComposition,
    compositionSha256:firstIntent.sourceCompositionSha256,planConformance:firstIntent.planConformance,requiresPlanConformance:true};
  const sourceReviewId=firstIntent.planConformance.providerAttemptId;
  const sourceReviews=(state.attempts??[]).filter(attempt=>typeof attempt?.id==='string'&&typeof sourceReviewId==='string'
    &&attempt.id.toLowerCase()===sourceReviewId.toLowerCase());
  // A historical normal-stage receipt predates the current-score V5 selection.
  // Omit only that later active context from this shadow; both receipts still
  // undergo their exact source-stage/SQL authentication, and persisted state is untouched.
  if(sourceReviews.length===1&&sourceReviews[0].status==='completed'
    &&sourceReviews[0].stage===`plan_conformance:${firstIntent.sourceCompositionSha256}`){
    delete sourceState.reviewCurrentMode;
  }
  try{await attestPlanConformance(tx,songId,runId,sourceState,Sql,{expectedStatus:'review_required',reviewId});}
  catch(errorValue){error('composition_semantic_repair_source_invalid',`The original negative Plan-to-score evidence is not authenticated: ${errorValue.message}`);}

  let units=structuredClone(firstIntent.baselineUnits),composition=structuredClone(firstIntent.baselineComposition),compositionSha256=firstIntent.sourceCompositionSha256;
  const replayedAudits=[];let replayedFailures=0;
  const accountedIntentIds=new Set();
  const auditByIntent=new Map(),failureByIntent=new Map();
  for(const audit of audits){
    if(auditByIntent.has(audit?.intentSha256))error('composition_semantic_repair_history_invalid','A semantic repair intent has more than one successful audit.');
    auditByIntent.set(audit?.intentSha256,audit);
  }
  for(const failure of failures){
    if(failureByIntent.has(failure?.intentSha256))error('composition_semantic_repair_history_invalid','A semantic repair intent has more than one failed outcome.');
    failureByIntent.set(failure?.intentSha256,failure);
  }
  const readAttemptEvents=async(stage,attemptId)=>{
    const rows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,songId).input('run',Sql.UniqueIdentifier,runId)
      .input('stage',Sql.NVarChar(200),stage)
      .query("SELECT AttemptEventId,AttemptId,Stage,AttemptNumber,EventType,PayloadJson,CreatedAt FROM dbo.CompositionRunProviderAttemptEvents WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@run AND Stage=@stage AND EventType IN ('started','completed','validation_failed') ORDER BY EventOrdinal;");
    return rows.recordset.filter(event=>String(event.AttemptId).toLowerCase()===String(attemptId).toLowerCase());
  };
  const closeTime=(left,right)=>left!==null&&right!==null&&Math.abs(left-right)<=10*60*1000;
  for(const intent of intents){
    const audit=auditByIntent.get(intent?.intentSha256),failure=failureByIntent.get(intent?.intentSha256);
    if(!audit&&!failure)continue;
    if(audit&&failure)error('composition_semantic_repair_history_invalid','One semantic repair intent cannot have both a successful audit and a failed outcome.');
    accountedIntentIds.add(intent.intentSha256);
    if(intent.stage!==`semantic_repair:${intent.sourceCompositionSha256}:${intent.occurrenceId}`
      ||intent.runId?.toLowerCase()!==runId.toLowerCase()||intent.songId?.toLowerCase()!==songId.toLowerCase())
      error('composition_semantic_repair_history_invalid','A semantic outcome is bound to a different run, Song, or source score.');

    const isFailure=Boolean(failure),outcome=audit??failure;
    const stateAttempts=(state.attempts??[]).filter(attempt=>attempt?.stage===intent.stage&&attempt.id
      &&(isFailure?attempt.status==='failed'&&attempt.validationFailed===true:attempt.status==='completed'));
    if(stateAttempts.length!==1||String(stateAttempts[0].id).toLowerCase()!==String(isFailure?failure.attemptId:stateAttempts[0].id).toLowerCase())
      error('composition_semantic_repair_receipt_invalid','A semantic outcome must identify exactly one matching provider attempt in the saved run.');
    const stateAttempt=stateAttempts[0],attemptId=String(stateAttempt.id).toLowerCase(),events=await readAttemptEvents(intent.stage,attemptId);
    const started=events.filter(event=>event.EventType==='started'),completed=events.filter(event=>event.EventType==='completed'),validationFailed=events.filter(event=>event.EventType==='validation_failed');
    if(started.length!==1||completed.length!==1||events.some(event=>event.Stage!==intent.stage)
      ||(isFailure?validationFailed.length!==1:validationFailed.length!==0)
      ||!Number.isSafeInteger(Number(stateAttempt.attempt))
      ||[...started,...completed,...validationFailed].some(event=>Number(event.AttemptNumber)!==Number(stateAttempt.attempt)))
      error('composition_semantic_repair_receipt_invalid','The semantic outcome’s exact SQL started/completed attempt events are unavailable or inconsistent.');
    const startedAt=eventTime(started[0].CreatedAt),completedAt=eventTime(completed[0].CreatedAt),failedAt=isFailure?eventTime(validationFailed[0].CreatedAt):null;
    if(startedAt===null||completedAt===null||completedAt<startedAt||(isFailure&&(failedAt===null||failedAt<completedAt)))
      error('composition_semantic_repair_receipt_invalid','The semantic outcome’s SQL attempt timestamps are invalid.');
    const startedPayload=parseStoredJson(started[0].PayloadJson,'semantic repair started receipt');
    if(!same(startedPayload.input,intent.input)||startedPayload.instructions!==intent.instructions)
      error('composition_semantic_repair_receipt_invalid','The semantic correction was dispatched with different saved input or instructions.');
    const eventIds=Array.isArray(stateAttempt.evidenceRef?.providerAttemptEventIds)?stateAttempt.evidenceRef.providerAttemptEventIds.map(String).map(value=>value.toLowerCase()):[];
    if(!eventIds.length||[started[0],completed[0],...(isFailure?[validationFailed[0]]:[])].some(event=>!eventIds.includes(String(event.AttemptEventId).toLowerCase())))
      error('composition_semantic_repair_receipt_invalid','The saved semantic attempt does not reference its exact durable SQL events.');
    const completedPayload=parseStoredJson(completed[0].PayloadJson,'semantic repair completed receipt');
    if(!completedPayload||typeof completedPayload!=='object'||Array.isArray(completedPayload)||!completedPayload.evidence||completedPayload.output===undefined)
      error('composition_semantic_repair_receipt_invalid','The semantic correction SQL completion does not retain its original output and provider evidence.');
    const evidenceCompletedAt=eventTime(completedPayload.evidence.completedAt),stateCompletedAt=eventTime(stateAttempt.completedAt);
    if(!closeTime(completedAt,evidenceCompletedAt)||(!isFailure&&!closeTime(completedAt,stateCompletedAt)))
      error('composition_semantic_repair_receipt_invalid','The semantic correction SQL event, provider receipt, and saved attempt times do not agree.');

    const preRepairHistory=firstIntent.recoveryHistorySnapshot??{decisions:[],attachments:[]};
    const prefixState={...state,units,composition,compositionSha256,semanticRepairs:structuredClone(replayedAudits),
      unitRecoveryDecisions:structuredClone(preRepairHistory.decisions??[]),unitRecoveryAttachments:structuredClone(preRepairHistory.attachments??[]),
      planConformance:firstIntent.planConformance,requiresPlanConformance:true};
    const prefixRun={...run,state:prefixState};
    const repairRequest=semanticRepairRequestFromIntent(intent);
    if(isFailure){
      const failureFields=['attemptId','error','evidenceSha256','failedAt','failureSha256','intentSha256','occurrenceId','outputSha256','schemaVersion','stage','unchangedCompositionSha256'].sort();
      const {failureSha256:_ignored,...failureCore}=failure;
      if(Object.keys(failure).sort().join('|')!==failureFields.join('|')||failure.schemaVersion!==1||failure.failureSha256!==hash(failureCore)
        ||failure.stage!==intent.stage||failure.occurrenceId!==intent.occurrenceId||failure.unchangedCompositionSha256!==compositionSha256
        ||!SHA256.test(failure.outputSha256??'')||!SHA256.test(failure.evidenceSha256??'')||!Number.isFinite(Date.parse(failure.failedAt??''))
        ||!['composition_semantic_repair_invalid_unit','composition_semantic_repair_unchanged','composition_semantic_repair_neighbor_changed'].includes(failure.error?.code)
        ||!closeTime(failedAt,eventTime(failure.failedAt)))
        error('composition_semantic_repair_failure_invalid','The saved semantic failure audit does not match its exact unchanged-score rejection.');
      const failedPayload=parseStoredJson(validationFailed[0].PayloadJson,'semantic repair validation-failed receipt');
      if(!failedPayload||!same(failedPayload.output,completedPayload.output)||!same(failedPayload.evidence,completedPayload.evidence)
        ||!same(failedPayload.error,failure.error)||!same(stateAttempt.error,failure.error)
        ||failure.outputSha256!==hash(completedPayload.output)||failure.evidenceSha256!==hash(completedPayload.evidence)
        ||stateAttempt.outputSha256!==failure.outputSha256
        ||(stateAttempt.output!==undefined&&!same(stateAttempt.output,completedPayload.output)))
        error('composition_semantic_repair_failure_invalid','The exact failed semantic response or local validation message differs from the durable SQL receipts.');
      let rejection;
      try{
        validateCompositionSemanticRepairResponse({run:prefixRun,repairRequest,unit:completedPayload.output,evidence:completedPayload.evidence,sourceRuns,manualRecoveryReceipts,continuationSources,currentUnits:units});
      }catch(errorValue){rejection=errorValue;}
      if(!rejection||rejection.code!==failure.error.code||rejection.message!==failure.error.message)
        error('composition_semantic_repair_failure_invalid','The retained provider output no longer reproduces its saved local semantic-repair failure.');
      replayedFailures++;
      continue;
    }

    let rebuilt;
    try{
      rebuilt=validateCompositionSemanticRepairResponse({run:prefixRun,repairRequest,unit:completedPayload.output,evidence:completedPayload.evidence,sourceRuns,manualRecoveryReceipts,continuationSources,currentUnits:units});
    }catch(errorValue){
      error('composition_semantic_repair_receipt_invalid',`The retained provider completion does not reproduce its semantic correction: ${errorValue.message}`);
    }
    if(!same(rebuilt.audit,audit))error('composition_semantic_repair_receipt_invalid','The semantic correction audit differs from its exact completed provider response.');
    replayedAudits.push(audit);
    units=rebuilt.correctedUnits;composition=rebuilt.composition;compositionSha256=rebuilt.compositionSha256;
  }
  const unattestedCompleted= (state.attempts??[]).some(attempt=>typeof attempt?.stage==='string'&&attempt.stage.startsWith('semantic_repair:')
    &&(attempt.status==='completed'||attempt.validationFailed===true)
    &&![...accountedIntentIds].some(intentId=>intents.find(item=>item.intentSha256===intentId)?.stage===attempt.stage));
  const finalUnits=history?.units??units,finalComposition=history?.composition??composition,finalCompositionSha256=history?.compositionSha256??compositionSha256;
  if(unattestedCompleted||auditByIntent.size!==replayedAudits.length||failureByIntent.size!==replayedFailures
    ||!same(replayedAudits,audits)||!same(finalUnits,state.units)||!same(finalComposition,state.composition)||finalCompositionSha256!==state.compositionSha256)
    error('composition_semantic_repair_history_invalid','The SQL-authenticated semantic corrections do not reproduce the saved complete score.');
  return {
    units:structuredClone(finalUnits),composition:structuredClone(finalComposition),compositionSha256:finalCompositionSha256,
    audits:structuredClone(replayedAudits),failures:structuredClone(failures)
  };
}

async function attestCompositionContinuationInTransaction(tx,songId,runId,reviewId,state,Sql=sql,{runStatus='completed',leaseToken=null,sourceBundle=null,allowPendingRecovery=false}={}){
  if(!state.seedSource){
    if(state.seededUnits!==undefined||state.seededPalette!==undefined)error('composition_continuation_seed_invalid','The run contains imported snapshots without their authenticated seed proof.');
    return;
  }
  const proof=state.seedSource;
  if(proof.targetRunId?.toLowerCase()!==runId.toLowerCase()||proof.targetPlanRevisionId?.toLowerCase()!==state.baseRevisionId?.toLowerCase()
    ||proof.targetPlanSha256!==state.planSha256||proof.targetPlanReviewId?.toLowerCase()!==reviewId.toLowerCase()
    ||proof.targetReferenceSetSha256!==state.referenceSetSha256){
    error('composition_continuation_seed_invalid','The imported source proof is bound to a different target run, Plan, approval, or references.');
  }
  const heldSeed=proof.kind==='held_complete_draft_continuation';
  const source=sourceBundle??await readCompositionContinuationSourceInTransaction(tx,songId,proof.sourceRunId,Sql,{
    sourceMode:heldSeed?'held_complete_draft':'completed_composition',expectedStateSha256:proof.sourceRunStateSha256,
    expectedCompositionSha256:proof.sourceCompositionSha256
  });
  try{
    if(heldSeed){
      validateHeldCompositionDraftSeed({sourceRun:source.sourceRun,seedSource:proof,units:state.seededUnits,palette:state.seededPalette,
        composition:state.seededComposition,compositionSha256:state.seededCompositionSha256,planDocument:state.planDocument,references:state.references});
    }else validateCompositionContinuationSeed({
      ...source,seedSource:proof,units:state.seededUnits,palette:state.seededPalette,
      planDocument:state.planDocument,references:state.references
    });
  }catch(errorValue){
    error('composition_continuation_seed_invalid',`The imported source seed no longer matches its authoritative SQL source: ${errorValue.message}`);
  }
  if(heldSeed&&(!Array.isArray(state.seededUnits)||!state.seededPalette||!state.seededComposition||!SHA256.test(state.seededCompositionSha256||'')))
    error('composition_continuation_seed_invalid','The held-draft run is missing its immutable imported score and palette snapshots.');

  if(!Array.isArray(state.units)||state.units.length!==(state.planDocument.musicalPlan??state.planDocument).occurrences?.length){
    error('composition_continuation_units_invalid','The current composition units do not cover the complete approved form.');
  }
  const recoveryDecisions=state.unitRecoveryDecisions??[],recoveryAttachments=state.unitRecoveryAttachments??[];
  if(!Array.isArray(recoveryDecisions)||!Array.isArray(recoveryAttachments)){
    error('composition_continuation_recovery_invalid','The saved imported-section correction history is malformed.');
  }
  if(!allowPendingRecovery&&recoveryDecisions.some(decision=>decision?.status==='pending')){
    error('composition_recovery_pending','Keep or dismiss pending imported-section corrections before publishing this composition.');
  }

  let continuationRecoveryHistory=null;
  if(heldSeed){
    try{
      continuationRecoveryHistory=validateCompositionContinuationRecoveryHistory({
        run:{id:runId,songId,reviewId,status:runStatus,...(leaseToken?{leaseToken}:{}),state},...source,
        semanticRepairHistory:null,verifyCurrentComposition:false
      });
    }catch(errorValue){
      error('composition_continuation_recovery_invalid',`The held-score units do not follow their authenticated seed and exact kept corrections: ${errorValue.message}`);
    }
  }
  try{
    const plan=state.planDocument.musicalPlan??state.planDocument;
    const checkedUnits=state.units.map((unit,index)=>validateCompositionUnitV3(unit,{
      planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,
      runId,occurrenceId:plan.occurrences[index].id
    }));
    const assembled=assembleCompositionV3({
      planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,
      runId,planReviewId:reviewId,referenceSetSha256:state.referenceSetSha256,units:checkedUnits,
      title:state.compositionTitle??state.composition?.title,
      reviewState:state.composition?.reviewState??'review_required'
    });
    const assembledSha256=sha256Hex(stableJson(assembled));
    if(!state.composition||state.compositionSha256!==assembledSha256||!same(state.composition,assembled)){
      error('composition_continuation_units_invalid','The current units do not reproduce the exact saved complete composition.');
    }
    if(continuationRecoveryHistory&&(!same(continuationRecoveryHistory.units,checkedUnits)
      ||!same(continuationRecoveryHistory.current.composition,assembled)||continuationRecoveryHistory.current.compositionSha256!==assembledSha256)){
      error('composition_continuation_recovery_invalid','The held-score correction replay does not reproduce the exact current complete composition.');
    }
    validateCompositionSourceLocks(state.composition,plan,state.references);
  }catch(errorValue){
    if(errorValue instanceof HttpError)throw errorValue;
    error('composition_continuation_units_invalid',`The current composition units are invalid: ${errorValue.message}`);
  }
  return continuationRecoveryHistory;
}

async function readCitationRecoveryProofInTransaction(tx,run,decision,Sql=sql){
  const rows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,run.songId).input('run',Sql.UniqueIdentifier,run.id)
    .input('source',Sql.UniqueIdentifier,decision.sourceAttemptId).input('failed',Sql.UniqueIdentifier,decision.failedRepairAttemptId).input('repair',Sql.UniqueIdentifier,decision.recoveryAttemptId)
    .query('SELECT AttemptId,Stage,AttemptNumber,EventType,PayloadJson FROM dbo.CompositionRunProviderAttemptEvents WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@run AND AttemptId IN (@source,@failed,@repair);');
  const events=rows.recordset;
  const read=(attemptId,eventType)=>{
    const matches=events.filter(row=>row.AttemptId.toLowerCase()===attemptId.toLowerCase()&&row.EventType===eventType);
    if(!matches.length)return null;
    const attempt=run.state.attempts.find(item=>item.id===attemptId);
    if(matches.length!==1||!attempt||matches[0].Stage!==attempt.stage||matches[0].AttemptNumber!==attempt.attempt)
      error('composition_citation_recovery_unavailable','The original citation provider receipt is ambiguous or belongs to another stage.');
    const payload=parseStoredJson(matches[0].PayloadJson,'completed citation handoff receipt');
    return{schemaVersion:1,runId:run.id,attemptId,eventType,payload,payloadSha256:hash(payload)};
  };
  return{
    sourceStartedReceipt:read(decision.sourceAttemptId,'started'),sourceReceipt:read(decision.sourceAttemptId,'completed'),failedStartedReceipt:read(decision.failedRepairAttemptId,'started'),
    failedReceipt:read(decision.failedRepairAttemptId,'failed'),failedCompletedReceipt:read(decision.failedRepairAttemptId,'completed'),
    startedReceipt:read(decision.recoveryAttemptId,'started'),completedReceipt:read(decision.recoveryAttemptId,'completed'),
    sourceTombstones:['failed','outcome_unknown','validation_failed'].map(type=>read(decision.sourceAttemptId,type)),
    failedTombstones:['outcome_unknown','validation_failed'].map(type=>read(decision.failedRepairAttemptId,type)),
    recoveryTombstones:['failed','outcome_unknown','validation_failed'].map(type=>read(decision.recoveryAttemptId,type))};
}

function attestCitationAssessmentStart(run,decision,proof){
  const event=proof.sourceStartedReceipt,payload=event?.payload;
  const sourceAttempt=run.state.attempts.find(item=>item.id===decision.sourceAttemptId);
  const expectedSourceStage=decision.stage===`plan_conformance_citation_repair_v2:${decision.compositionSha256}`
    ?`plan_conformance:${decision.compositionSha256}`
    :decision.stage===`plan_conformance_review_v5_citation_repair_v2:${decision.compositionSha256}`
      ?`plan_conformance_review_v5:${decision.compositionSha256}`:null;
  if(!expectedSourceStage||sourceAttempt?.stage!==expectedSourceStage||sourceAttempt.status!=='completed'
    ||event?.schemaVersion!==1||event.runId!==run.id||event.attemptId!==decision.sourceAttemptId||event.eventType!=='started'
    ||!payload||hash(payload)!==event.payloadSha256
    ||decision.sourceRequest?.compositionSha256!==decision.compositionSha256||decision.sourceRequest?.planSha256!==run.state.planSha256
    ||!same(payload.input,decision.sourceRequest.input)||payload.instructions!==decision.sourceRequest.instructions
    ||typeof payload.leaseToken!=='string'||!payload.leaseToken)
    error('composition_citation_recovery_unavailable','The original assessment start does not match its exact authorized request.');
  const saved=run.state.attempts.find(item=>item.id===decision.sourceAttemptId)?.evidenceRef?.localEvents?.filter(item=>item.eventType==='started')??[];
  if(saved.length>1||saved.length===1&&saved[0].payloadSha256!==event.payloadSha256)
    error('composition_citation_recovery_unavailable','The original assessment start contradicts its immutable receipt.');
}

/** Every spent decision remains independently bound to its original score and SQL receipts. */
async function attestCompletedCitationRecoveryInTransaction(tx,run,continuationRecoveryHistory,Sql=sql,{allowPendingActive=false,activeProof=null}={}){
  const recovery=await import('./composition-citation-repair-recovery.mjs');
  const decisions=recovery.validateCompositionCitationRecoveryDecisionHistory({run}),attestations=[];
  const factualReports=validateCompositionCurrentReviewDecisionHistory({run})
    .filter(selection=>selection.factualReviewSource).map(selection=>selection.sourcePlanConformance);
  for(const decision of decisions){
    const proof=activeProof&&decision===decisions.at(-1)?activeProof:await readCitationRecoveryProofInTransaction(tx,run,decision,Sql);
    attestCitationAssessmentStart(run,decision,proof);
    const attempt=run.state.attempts[decision.attemptSha256s.length];
    const reports=[run.state.planConformance,...(continuationRecoveryHistory?.historicalCompositions??[]).map(frame=>frame.conformanceSnapshot),...factualReports];
    const attached=attempt?.status==='completed'&&attempt.evidenceDurablyReconciled===true&&reports.some(report=>
      report?.compositionSha256===decision.compositionSha256&&report.providerAttemptId===decision.sourceAttemptId
      &&report.citationRepairAttemptId===decision.recoveryAttemptId);
    if(!attached&&allowPendingActive&&decision===decisions.at(-1)&&decision.compositionSha256===run.state.compositionSha256){
      // The newly selected tuple has not consumed a response yet. Authenticate
      // its original assessment/failure without requiring its future completion.
      const checked=recovery.validateCompositionCitationRepairRecovery({run,...proof});
      if(proof.completedReceipt&&!proof.recoveryTombstones.some(Boolean))
        recovery.corroborateCompositionCitationRepairCompletion({run,startedReceipt:proof.startedReceipt,completedReceipt:proof.completedReceipt});
      attestations.push({...checked,pending:true});
      continue;
    }
    if(continuationRecoveryHistory){
      attestations.push(recovery.validateCompletedCompositionCitationRepairRecovery({run,continuationRecoveryHistory,decision,...proof}));
    }else{
      // Legacy single-score recoveries have no correction history to replay.
      if(decisions.length!==1||decision.compositionSha256!==run.state.compositionSha256)
        error('composition_citation_recovery_unavailable','Earlier citation recoveries require their exact authenticated held-score history.');
      const checked=recovery.validateCompositionCitationReceiptReconciliation({run:{...run,status:'review_required',proposalId:null},
        ...recovery.compositionCitationReconciliationCandidate(run),...proof,allowClaimedRun:true});
      if(!checked.attached)error('composition_citation_recovery_unavailable','The exact completed citation result has not been attached to its original score.');
      attestations.push(checked);
    }
  }
  return attestations.length?{...attestations.at(-1),attestations}:null;
}

async function authenticateHeldCompositionCorrectionHistoryInTransaction(tx,run,Sql=sql,{requireNegative=true,requireAssessment=true,allowPendingCitationRecovery=false,activeCitationProof=null}={}){
  const state=run.state,seed=state.seedSource;
  if(seed?.kind!=='held_complete_draft_continuation')error('composition_continuation_recovery_invalid','Only an authenticated held-score continuation can use this correction handoff.');
  const continuationSource=await readCompositionContinuationSourceInTransaction(tx,run.songId,seed.sourceRunId,Sql,{
    sourceMode:'held_complete_draft',expectedStateSha256:seed.sourceRunStateSha256,expectedCompositionSha256:seed.sourceCompositionSha256});
  const continuationRecoveryHistory=await attestCompositionContinuationInTransaction(tx,run.songId,run.id,run.reviewId,state,Sql,{
    runStatus:run.status,leaseToken:run.leaseToken,sourceBundle:continuationSource,allowPendingRecovery:true});
  const citationRecovery=state.citationRepairRecoveryMode||state.citationRepairRecoveryDecisions!==undefined
    ?await attestCompletedCitationRecoveryInTransaction(tx,run,continuationRecoveryHistory,Sql,{allowPendingActive:allowPendingCitationRecovery,activeProof:activeCitationProof}):null;
  const support={run,runStateSha256:hash(state),continuationSource,continuationRecoveryHistory,citationRecovery};
  if(!requireAssessment)return support;
  const report=state.planConformance;
  if(requireNegative?report?.status!=='review_required':!['review_required','pass'].includes(report?.status))
    error('composition_plan_conformance_required','A saved full-score assessment is required before scoped corrections or a final review.');
  const frame=continuationRecoveryHistory.historicalCompositions.find(item=>item.compositionSha256===report.compositionSha256
    &&(same(item.conformanceSnapshot,report)||item.compositionSha256===state.compositionSha256));
  if(!frame)error('composition_plan_conformance_required','The retained negative assessment has no authenticated original score in correction history.');
  const reviewState={...state,units:frame.units,composition:frame.composition,compositionSha256:frame.compositionSha256};
  if(reviewState.reviewCurrentMode?.sourceCompositionSha256!==frame.compositionSha256)delete reviewState.reviewCurrentMode;
  // The exact original V2 view is authenticated above. Later negative reviews
  // retain their own score-bound provider receipts and selection history.
  if(!citationRecovery?.attestations.some(checked=>!checked.pending&&same(checked.report,report))){
    await attestPlanConformance(tx,run.songId,run.id,reviewState,Sql,{expectedStatus:report.status,reviewId:run.reviewId});
  }
  return support;
}

/** Authenticate a retained assessment only in its exact replayed score frame. */
async function attestHeldCorrectionAssessmentInTransaction(tx,run,history,citationRecovery,Sql=sql,{requireNegative=true,report=run.state.planConformance}={}){
  const state=run.state;
  if(requireNegative?report?.status!=='review_required':!['review_required','pass'].includes(report?.status))
    error('composition_plan_conformance_required','A saved full-score assessment is required before scoped corrections or a final review.');
  const frames=(history?.historicalCompositions??[]).filter(item=>item.compositionSha256===report.compositionSha256
    &&(same(item.conformanceSnapshot,report)||item.compositionSha256===state.compositionSha256&&same(state.planConformance,report)));
  if(frames.length!==1)error('composition_plan_conformance_required','The retained assessment needs one exact authenticated original score in correction history.');
  const frame=frames[0];
  const checkedCitations=(citationRecovery?.attestations??[]).filter(checked=>!checked.pending&&same(checked.report,report));
  if(checkedCitations.length){
    if(checkedCitations.length!==1)error('composition_plan_conformance_required','The retained assessment has ambiguous citation-recovery proof.');
    const reviewState=checkedCitations[0].historicalRun?.state;
    if(!reviewState||!same(reviewState.units,frame.units)||!same(reviewState.composition,frame.composition)
      ||reviewState.compositionSha256!==frame.compositionSha256||!same(reviewState.planConformance,report))
      error('composition_plan_conformance_required','The SQL-authenticated citation assessment does not match its exact historical score frame.');
    return {frame,reviewState};
  }
  const reviewState={...state,units:frame.units,composition:frame.composition,compositionSha256:frame.compositionSha256,planConformance:report};
  const reportAttemptIds=[report.providerAttemptId,...(report.citationRepairAttemptId?[report.citationRepairAttemptId]:[])];
  const attemptIndexes=reportAttemptIds.map(id=>state.attempts?.findIndex(attempt=>attempt.id===id)??-1);
  if(attemptIndexes.some(index=>index<0))error('composition_plan_conformance_required','The historical assessment is missing its original completed provider attempts.');
  const prefixLength=Math.max(...attemptIndexes)+1;
  reviewState.attempts=state.attempts.slice(0,prefixLength);
  const citationDecisions=(state.citationRepairRecoveryDecisions??[]).filter(decision=>decision.attemptSha256s.length<prefixLength);
  if(Object.hasOwn(state,'citationRepairRecoveryDecisions'))reviewState.citationRepairRecoveryDecisions=citationDecisions;
  if(citationDecisions.length)reviewState.citationRepairRecoveryMode=citationDecisions.at(-1);
  else delete reviewState.citationRepairRecoveryMode;
  const attachments=history.attachments.slice(0,history.historicalCompositions.indexOf(frame));
  const attachedIds=new Set(attachments.map(attachment=>attachment.decisionId));
  reviewState.unitRecoveryAttachments=attachments;
  reviewState.unitRecoveryDecisions=history.decisions.filter(decision=>attachedIds.has(decision.id));
  delete reviewState.reviewCurrentMode;
  const sourceAttempt=state.attempts?.find(attempt=>attempt.id===report.providerAttemptId);
  if(sourceAttempt?.stage===compositionCurrentReviewStage(frame.compositionSha256)){
    const selections=state.reviewCurrentDecisions??[],matching=selections.flatMap((selection,index)=>
      selection.sourceCompositionSha256===frame.compositionSha256?[{selection,index}]:[]);
    if(matching.length!==1)error('composition_plan_conformance_required','The original current-score review selection is missing or ambiguous.');
    reviewState.reviewCurrentMode=matching[0].selection;
    reviewState.reviewCurrentDecisions=selections.slice(0,matching[0].index+1);
    // attestPlanConformance validates this original selection's exact units,
    // palette, approved Plan, references and score before reading its receipts.
  }
  await attestPlanConformance(tx,run.songId,run.id,reviewState,Sql,{expectedStatus:report.status,reviewId:run.reviewId});
  return {frame,reviewState};
}

/** Repository-only proof for complete held scores changed solely by explicit kept diffs. */
async function attestHeldDraftCorrectionLineageInTransaction(tx,run,history,citationRecovery,Sql=sql){
  const state=run.state,decisions=state.unitRecoveryDecisions??[],attachments=state.unitRecoveryAttachments??[];
  if(state.seedSource?.kind!=='held_complete_draft_continuation'||state.planConformance?.status!=='review_required'
    ||state.planConformance.compositionSha256===state.compositionSha256
    ||(state.semanticRepairs??[]).length||(state.semanticRepairIntents??[]).length||(state.semanticRepairFailures??[]).length
    ||!Array.isArray(decisions)||!Array.isArray(attachments)||!attachments.length
    ||decisions.some(decision=>decision?.status==='pending'||decision?.source?.mode!=='continuation_source')
    ||!history||!same(history.decisions,decisions)||!same(history.attachments,attachments)
    ||!same(history.units,state.units)||!same(history.current?.composition,state.composition)
    ||history.current?.compositionSha256!==state.compositionSha256||hash(state.composition)!==state.compositionSha256)
    error('composition_held_draft_source_invalid','Only the exact complete held seed and fully attached manual correction chain may retain an earlier negative assessment.');
  // Authenticate every distinct original negative assessment used by the kept
  // chain. Completed V2 decisions were each verified against their SQL receipts
  // above and supply their original selection/attempt/citation decision frame.
  const reports=new Map([[hash(state.planConformance),state.planConformance]]);
  for(const frame of history.historicalCompositions)if(frame.conformanceSnapshot)reports.set(hash(frame.conformanceSnapshot),frame.conformanceSnapshot);
  const assessments=[];
  for(const report of reports.values())assessments.push(await attestHeldCorrectionAssessmentInTransaction(tx,run,history,citationRecovery,Sql,{report}));
  const original=assessments[0];
  const core={schemaVersion:1,kind:'held_manual_correction_lineage',sourceRunId:requireUuid(run.id,'sourceRun.id'),
    sourceRunStateSha256:hash(state),sourceSeedSourceSha256:hash(state.seedSource),sourceCompositionSha256:state.compositionSha256,
    sourceUnitsSha256:hash(state.units),sourceReviewedCompositionSha256:original.frame.compositionSha256,
    sourceReviewedUnitsSha256:hash(original.frame.units),sourceConformanceReportSha256:hash(state.planConformance),
    sourceReviewFrameSha256:hash(original.reviewState),sourceCorrectionDecisionsSha256:hash(decisions),sourceCorrectionAttachmentsSha256:hash(attachments),
    sourceCorrectionHistorySha256:hash({seedSource:state.seedSource,decisions,attachments,historicalCompositions:history.historicalCompositions}),
    sourceAssessmentFramesSha256:hash(assessments.map(({frame,reviewState})=>({compositionSha256:frame.compositionSha256,
      unitsSha256:hash(frame.units),reportSha256:hash(reviewState.planConformance),reviewStateSha256:hash(reviewState)}))),
    sourceCitationRecoveryHistorySha256:hash((citationRecovery?.attestations??[]).map(checked=>({decision:checked.decision,
      reportSha256:hash(checked.report),reviewStateSha256:hash(checked.historicalRun.state)})))};
  return {...core,proofSha256:hash(core)};
}

/** Read-only SQL authentication shared by candidate preparation and locked Keep. */
export async function authenticateHeldCompositionCorrectionHistory(songId,runId,expectedStateSha256,options={}){
  const {requireNegative=true,requireAssessment=true,allowPendingCitationRecovery=false,...transactionOptions}=options;
  const song=requireUuid(songId,'songId'),id=requireUuid(runId,'runId');
  if(!SHA256.test(expectedStateSha256||''))error('stale_composition_recovery','Use the exact saved held-score state hash.');
  return transaction(async(tx,Sql)=>{
    const row=(await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('id',Sql.UniqueIdentifier,id)
      .query(`SELECT ${compositionRunProjection()} FROM dbo.CompositionRuns WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@id;`)).recordset[0];
    const run=runRow(row);
    if(!run)throw new HttpError(404,'not_found','Composition run was not found.');
    if(hash(run.state)!==expectedStateSha256)error('stale_composition_recovery','The saved held score changed. Reload before continuing.');
    const authenticatedRun=row.LeaseToken?{...run,leaseToken:row.LeaseToken.toLowerCase()}:run;
    const support=await authenticateHeldCompositionCorrectionHistoryInTransaction(tx,authenticatedRun,Sql,{requireNegative,requireAssessment,allowPendingCitationRecovery});
    return{...support,run};
  },transactionOptions);
}

/** Read-only, exact-state SQL proof before a selected citation worker can run. */
export async function authenticateCompositionCitationRecoveryHistory({songId,runId,expectedStateSha256,allowPendingActive=false},options={}){
  const song=requireUuid(songId,'songId'),id=requireUuid(runId,'runId');
  if(!SHA256.test(expectedStateSha256||''))error('stale_composition_recovery','Use the exact saved citation-recovery state hash.');
  return transaction(async(tx,Sql)=>{
    const row=(await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('id',Sql.UniqueIdentifier,id)
      .query(`SELECT ${compositionRunProjection()} FROM dbo.CompositionRuns WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@id;`)).recordset[0];
    const saved=runRow(row);
    if(!saved)throw new HttpError(404,'not_found','Composition run was not found.');
    if(hash(saved.state)!==expectedStateSha256)error('stale_composition_recovery','The saved citation recovery changed before its receipts were authenticated.');
    const run=row.LeaseToken?{...saved,leaseToken:row.LeaseToken.toLowerCase()}:saved;
    if(run.state.seedSource?.kind==='held_complete_draft_continuation')
      return authenticateHeldCompositionCorrectionHistoryInTransaction(tx,run,Sql,{requireNegative:false,requireAssessment:false,allowPendingCitationRecovery:allowPendingActive});
    return{run,runStateSha256:hash(run.state),citationRecovery:await attestCompletedCitationRecoveryInTransaction(tx,run,null,Sql,{allowPendingActive})};
  },options);
}

export async function getCompositionContinuationSource(songId,sourceRunId,options={}){
  const {database=withDb,Sql=sql,sourceMode='completed_composition',expectedCompositionSha256=null,expectedStateSha256=null,sourceStack=[]}=options;
  return transaction((tx,DatabaseSql)=>readCompositionContinuationSourceInTransaction(tx,songId,sourceRunId,DatabaseSql,
    {sourceMode,expectedCompositionSha256,expectedStateSha256,sourceStack}),{database,Sql});
}

export async function getCompositionHeldDraftSource(songId,sourceRunId,expectedStateSha256,expectedCompositionSha256,options={}){
  if(!SHA256.test(expectedStateSha256||'')||!SHA256.test(expectedCompositionSha256||''))
    throw new HttpError(400,'invalid_composition_continuation','Provide the exact saved run-state and composition hashes for this held draft.');
  return getCompositionContinuationSource(songId,sourceRunId,{...options,sourceMode:'held_complete_draft',expectedStateSha256,expectedCompositionSha256});
}

/**
 * Hydrate the SQL-authenticated semantic-repair history needed to review a
 * correction on a saved continuation. This is an internal repository result;
 * clients provide only the state hash they just read, never history or receipts.
 */
export async function getCompositionSemanticRecoveryHistory(songId,runId,expectedStateSha256,options={}){
  const song=requireUuid(songId,'songId'),identity=requireUuid(runId,'runId');
  if(!SHA256.test(expectedStateSha256||''))throw new HttpError(400,'invalid_composition_recovery','Use the exact saved run-state SHA-256 before loading correction history.');
  return transaction(async(tx,Sql)=>{
    const rows=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('id',Sql.UniqueIdentifier,identity)
      .query(`SELECT ${compositionRunProjection()} FROM dbo.CompositionRuns WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@id;`);
    const run=runRow(rows.recordset[0]);
    if(!run)throw new HttpError(404,'not_found','Composition run was not found.');
    const runStateSha256=hash(run.state);
    if(runStateSha256!==expectedStateSha256)error('stale_composition_recovery','The saved run changed. Reload it before reviewing this correction.');
    if(run.status!=='review_required'||!run.state?.seedSource||run.state.requiresPlanConformance!==true){
      error('composition_semantic_repair_history_unavailable','This run has no stopped, approved continuation score to authenticate.');
    }

    const sourceRuns=await readSemanticRepairSourceRunsInTransaction(tx,song,run.state,Sql);
    const sourceBundle=sourceRuns[0]??null;
    await attestCompositionContinuationInTransaction(tx,song,run.id,run.reviewId,run.state,Sql,{
      runStatus:run.status,sourceBundle,allowPendingRecovery:true
    });
    await attestPlanConformance(tx,song,run.id,run.state,Sql,{expectedStatus:'review_required',reviewId:run.reviewId});
    const manualRecoveryReceipts=await readManualRecoveryReceiptsInTransaction(tx,song,run.id,run.state,Sql);
    const continuationSources=await readContinuationRecoverySourcesInTransaction(tx,song,run.id,run.state,Sql,sourceRuns);
    const semanticRepairHistory=await attestCompositionSemanticRepairsInTransaction(tx,song,run.id,run.reviewId,run.state,Sql,{
      runStatus:run.status,sourceRuns,manualRecoveryReceipts,continuationSources
    });
    await attestKeptCompositionRecoveriesInTransaction(tx,{songId:song,runId:run.id,reviewId:run.reviewId,state:run.state,Sql,
      runStatus:run.status,sourceRuns,manualRecoveryReceipts,continuationSources,semanticRepairHistory,allowPending:true});
    return {runStateSha256,semanticRepairHistory,sourceRuns,manualRecoveryReceipts,continuationSources};
  },options);
}

export async function createCompositionRun({songId,baseRevisionId,reviewId,idempotencyKey,sourceRunId,sourceCompositionSha256,sourceMode,sourceStateSha256},options={}) {
  assertComposerDispatchEnabled();
  return transaction(async(tx,Sql)=>{
    const hasSource=sourceRunId!==undefined||sourceCompositionSha256!==undefined;
    if(hasSource&&(!sourceRunId||typeof sourceCompositionSha256!=='string'||!SHA256.test(sourceCompositionSha256)))throw new HttpError(400,'invalid_composition_continuation','Provide both a source run ID and its lowercase composition SHA-256.');
    if(sourceMode!==undefined&&sourceMode!=='held_complete_draft')throw new HttpError(400,'invalid_composition_continuation','Choose a supported saved-score source mode.');
    const heldDraft=sourceMode==='held_complete_draft';
    if(heldDraft&&(!hasSource||typeof sourceStateSha256!=='string'||!SHA256.test(sourceStateSha256)))
      throw new HttpError(400,'invalid_composition_continuation','Provide the exact held draft state hash before starting a new run.');
    if(!heldDraft&&sourceStateSha256!==undefined)throw new HttpError(400,'invalid_composition_continuation','Run-state hashes are accepted only for a held complete draft.');
    const sourceIdentity=hasSource?requireUuid(sourceRunId,'sourceRunId'):null;
    const requestInput={songId,baseRevisionId,reviewId,...(hasSource?{sourceRunId:sourceIdentity,sourceCompositionSha256}:{}),
      ...(heldDraft?{sourceMode,sourceStateSha256}:{})};
    const hash=sha256Hex(stableJson(requestInput));
    const previous=await request(tx,Sql).input('song',Sql.UniqueIdentifier,songId).input('key',Sql.NVarChar(200),idempotencyKey).query(`SELECT ${compositionRunProjection()} FROM dbo.CompositionRuns WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND IdempotencyKey=@key;`);
    if (previous.recordset[0]) { if (previous.recordset[0].RequestHash!==hash) error('idempotency_conflict','This submission identity already belongs to a different composition request.'); return {run:runRow(previous.recordset[0]),reused:true}; }
    const {p,refs,review}=await approved(tx,songId,reviewId,baseRevisionId,Sql),id=newId(),now=new Date();
    let seed=null;
    if(hasSource){
      try{
        if(heldDraft){
          const source=await readCompositionContinuationSourceInTransaction(tx,songId,sourceIdentity,Sql,{sourceMode:'held_complete_draft',
            expectedStateSha256:sourceStateSha256,expectedCompositionSha256:sourceCompositionSha256});
          seed=buildHeldCompositionDraftSeed({sourceRun:source.sourceRun,sourceStateSha256,sourceCompositionSha256,newRunId:id,planDocument:p.document,
            planRevisionId:p.revisionId,planSha256:review.planSha256,planReviewId:review.id,
            referenceSetSha256:review.referenceSetSha256,references:refs});
        }else{
          const source=await readCompositionContinuationSourceInTransaction(tx,songId,sourceIdentity,Sql,{expectedCompositionSha256:sourceCompositionSha256});
          seed=buildCompositionContinuationSeed({
            ...source,newRunId:id,planDocument:p.document,planRevisionId:p.revisionId,planSha256:review.planSha256,
            planReviewId:review.id,referenceSetSha256:review.referenceSetSha256,references:refs
          });
        }
      }catch(errorValue){
        if(errorValue instanceof HttpError&&['composition_held_draft_source_stale','composition_continuation_source_stale'].includes(errorValue.code))throw errorValue;
        error(heldDraft?'composition_held_draft_source_invalid':'composition_continuation_source_invalid',`The saved score cannot seed this approved Plan: ${errorValue.message}`);
      }
    }
    const state={
      schemaVersion:1,requiresPlanConformance:true,baseRevisionId:p.revisionId,planSha256:review.planSha256,
      referenceSetSha256:review.referenceSetSha256,planDocument:p.document,compositionTitle:p.songName,references:refs,
      palette:seed?structuredClone(seed.palette):null,units:seed?structuredClone(seed.units):[],attempts:[],failure:null,
      ...(seed?{seedSource:seed.seedSource,seededUnits:structuredClone(seed.units),seededPalette:structuredClone(seed.palette)}:{}),
      ...(seed?.composition?{composition:structuredClone(seed.composition),compositionSha256:seed.compositionSha256,
        seededComposition:structuredClone(seed.composition),seededCompositionSha256:seed.compositionSha256}: {})
    };
    await request(tx,Sql).input('id',Sql.UniqueIdentifier,id).input('song',Sql.UniqueIdentifier,songId).input('review',Sql.UniqueIdentifier,reviewId).input('key',Sql.NVarChar(200),idempotencyKey).input('hash',Sql.VarChar(64),hash).input('stateGzip',Sql.VarBinary(Sql.MAX),encodeRunState(state)).input('now',Sql.DateTime2(3),now).query("INSERT dbo.CompositionRuns(RunId,SongId,ReviewId,IdempotencyKey,RequestHash,Status,StateJson,CreatedAt,UpdatedAt) VALUES(@id,@song,@review,@key,@hash,'queued',CAST(DECOMPRESS(@stateGzip) AS NVARCHAR(MAX)),@now,@now);");
    return {run:{id,songId,reviewId,status:'queued',state,proposalId:null,createdAt:now,updatedAt:now},reused:false};
  },options);
}

export async function getCompositionRun(songId,id) {
  return withDb(async pool=>runRow((await pool.request().input('song',sql.UniqueIdentifier,songId).input('id',sql.UniqueIdentifier,id).query(`SELECT ${compositionRunProjection()} FROM dbo.CompositionRuns WHERE SongId=@song AND RunId=@id;`)).recordset[0]));
}
export async function listCompositionRuns(songId) {
  return withDb(async pool=>(await pool.request().input('song',sql.UniqueIdentifier,songId).query(`SELECT TOP(50) ${compositionRunProjection()} FROM dbo.CompositionRuns WHERE SongId=@song ORDER BY CreatedAt DESC;`)).recordset.map(runRow));
}

/** Persist a deliberate unknown-outcome retry decision without changing prior work. */
export async function recordCompositionInterruptionDecision({songId,id,expectedStateSha256,attemptId,startedReceipt,failedReceipt,reason,engineeringDecision=false},options={}) {
  const song=requireUuid(songId,'songId'),runIdentity=requireUuid(id,'runId'),attemptIdentity=requireUuid(attemptId,'attemptId');
  if(!/^[a-f0-9]{64}$/.test(expectedStateSha256||''))throw new HttpError(400,'invalid_composition_interruption_decision','Use the exact saved run state before acknowledging this interruption.');
  return transaction(async(tx,Sql)=>{
    const row=(await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('id',Sql.UniqueIdentifier,runIdentity)
      .query(`SELECT ${compositionRunProjection()} FROM dbo.CompositionRuns WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@id;`)).recordset[0];
    if(!row)throw new HttpError(404,'not_found','Composition run was not found.');
    const run=runRow(row),currentStateSha256=sha256Hex(stableJson(run.state));
    if(!['review_required','cancelled'].includes(run.status))error('composition_interruption_unavailable','Stop the run before acknowledging an interrupted section.');
    await approved(tx,song,run.reviewId,run.state.baseRevisionId,Sql);

    const existing=(run.state.interruptionDecisions||[]).find(decision=>decision?.attemptId===attemptIdentity);
    if(existing){
      validateCompositionInterruptionDecision({run,decision:existing,startedReceipt,failedReceipt,requirePersisted:true});
      if(![currentStateSha256,existing.currentStateSha256].includes(expectedStateSha256)
          ||existing.reason!==reason?.trim?.()||existing.engineeringDecision!==(engineeringDecision===true)) {
        error('stale_composition_interruption','This interruption decision was already saved with different reviewed details.');
      }
      return {...run,state:run.state,decision:existing,stateSha256:currentStateSha256,reused:true};
    }
    if(currentStateSha256!==expectedStateSha256)error('stale_composition_interruption','The saved run changed. Reload its interruption details before acknowledging it.');

    const decision=buildCompositionInterruptionDecision({run,attemptId:attemptIdentity,startedReceipt,failedReceipt,reason,engineeringDecision});
    const prior=run.state.interruptionDecisions||[];
    const state={...structuredClone(run.state),interruptionDecisions:[...structuredClone(prior),decision]};
    validateCompositionInterruptionDecision({run:{...run,state},decision,startedReceipt,failedReceipt,requirePersisted:true});
    const before=structuredClone(run.state),after=structuredClone(state);
    delete before.interruptionDecisions;delete after.interruptionDecisions;
    if(stableJson(before)!==stableJson(after))error('invalid_composition_interruption_decision','An interruption decision may not change saved sections, attempts, or approved run inputs.');

    const updated=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('id',Sql.UniqueIdentifier,runIdentity)
      .input('originalGzip',Sql.VarBinary(Sql.MAX),encodeSqlJsonWireText(runStateJsonText(row))).input('stateGzip',Sql.VarBinary(Sql.MAX),encodeRunState(state))
      .query("UPDATE dbo.CompositionRuns SET StateJson=CAST(DECOMPRESS(@stateGzip) AS NVARCHAR(MAX)),UpdatedAt=SYSUTCDATETIME() WHERE SongId=@song AND RunId=@id AND Status IN ('review_required','cancelled') AND StateJson=CAST(DECOMPRESS(@originalGzip) AS NVARCHAR(MAX)); SELECT @@ROWCOUNT AS Updated;");
    if(updated.recordset[0]?.Updated!==1)error('stale_composition_interruption','The saved run changed before the interruption decision could be recorded.');
    return {...run,state,decision,stateSha256:sha256Hex(stableJson(state)),reused:false};
  },options);
}
export async function recordCompositionUnknownStreamDecision({songId,id,expectedStateSha256,attemptId,startedReceipt,unknownReceipt,reason,engineeringDecision=false,baseRevisionId,reviewId},options={}) {
  const song=requireUuid(songId,'songId'),runIdentity=requireUuid(id,'runId'),attemptIdentity=requireUuid(attemptId,'attemptId');
  const base=requireUuid(baseRevisionId,'baseRevisionId'),review=requireUuid(reviewId,'reviewId');
  if(!/^[a-f0-9]{64}$/.test(expectedStateSha256||''))throw new HttpError(400,'invalid_composition_unknown_stream','Review the exact saved section before acknowledging an unknown response.');
  return transaction(async(tx,Sql)=>{
    const row=(await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('id',Sql.UniqueIdentifier,runIdentity)
      .query(`SELECT ${compositionRunProjection()} FROM dbo.CompositionRuns WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@id;`)).recordset[0];
    if(!row)throw new HttpError(404,'not_found','Composition run was not found.');
    const run=runRow(row),currentStateSha256=sha256Hex(stableJson(run.state));
    if(!['review_required','cancelled'].includes(run.status))error('composition_unknown_stream_unavailable','Stop the run before reviewing an unknown response.');
    if(run.reviewId!==review||requireUuid(run.state.baseRevisionId,'baseRevisionId')!==base)error('stale_composition_recovery','The saved Plan or approval changed.');
    await approved(tx,song,review,base,Sql);
    const recovery=await import('./composition-unknown-stream-recovery.mjs');
    const existing=(run.state.unknownStreamDecisions||[]).find(decision=>decision?.attemptId===attemptIdentity);
    if(existing){
      recovery.validateCompositionUnknownStreamDecision({run,decision:existing,startedReceipt,unknownReceipt,requirePersisted:true});
      if(![currentStateSha256,existing.currentStateSha256].includes(expectedStateSha256)||existing.reason!==reason?.trim?.()||existing.engineeringDecision!==(engineeringDecision===true))
        error('stale_composition_recovery','The unknown response already has a different reviewed decision.');
      return {...run,decision:existing,stateSha256:currentStateSha256,reused:true};
    }
    if(currentStateSha256!==expectedStateSha256)error('stale_composition_recovery','The saved run changed before its unknown response was reviewed.');
    const decision=recovery.buildCompositionUnknownStreamDecision({run,attemptId:attemptIdentity,startedReceipt,unknownReceipt,reason,engineeringDecision});
    const state={...structuredClone(run.state),unknownStreamDecisions:[...structuredClone(run.state.unknownStreamDecisions||[]),decision]};
    recovery.validateCompositionUnknownStreamDecision({run:{...run,state},decision,startedReceipt,unknownReceipt,requirePersisted:true});
    const before=structuredClone(run.state),after=structuredClone(state);delete before.unknownStreamDecisions;delete after.unknownStreamDecisions;
    if(stableJson(before)!==stableJson(after))error('invalid_composition_unknown_stream','A retry decision must preserve every saved section and provider attempt.');
    const result=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('id',Sql.UniqueIdentifier,runIdentity)
      .input('originalGzip',Sql.VarBinary(Sql.MAX),encodeSqlJsonWireText(runStateJsonText(row))).input('stateGzip',Sql.VarBinary(Sql.MAX),encodeRunState(state))
      .query("UPDATE dbo.CompositionRuns SET StateJson=CAST(DECOMPRESS(@stateGzip) AS NVARCHAR(MAX)),UpdatedAt=SYSUTCDATETIME() WHERE SongId=@song AND RunId=@id AND Status IN ('review_required','cancelled') AND StateJson=CAST(DECOMPRESS(@originalGzip) AS NVARCHAR(MAX)); SELECT @@ROWCOUNT AS Updated;");
    if(result.recordset[0]?.Updated!==1)error('stale_composition_recovery','The saved run changed before its retry decision could be recorded.');
    return {...run,state,decision,stateSha256:sha256Hex(stableJson(state)),reused:false};
  },options);
}
/** Reclaim only the same expired, provably unstarted citation selection. No state rewrite or inference. */
export async function claimUnstartedCompositionCitationRecovery({songId,id,expectedStateSha256,baseRevisionId,reviewId,sourceAttemptId,failedRepairAttemptId,resumeSelection,proof},options={}){
  assertComposerDispatchEnabled();
  const song=requireUuid(songId,'songId'),runIdentity=requireUuid(id,'id');
  const candidate={expectedStateSha256,baseRevisionId,reviewId,sourceAttemptId,failedRepairAttemptId,resumeSelection};
  if(!SHA256.test(expectedStateSha256||''))error('stale_composition_recovery','Use the exact saved unstarted citation-selection state.');
  if(!proof||typeof proof!=='object'||Array.isArray(proof))error('composition_citation_recovery_unavailable','Complete read-only source and provider-event absence proof is required.');
  return transaction(async(tx,Sql)=>{
    const selected=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('id',Sql.UniqueIdentifier,runIdentity)
      .query(`SELECT ${compositionRunProjection()},CASE WHEN LeaseToken IS NOT NULL AND LeaseExpiresAt IS NOT NULL AND LeaseExpiresAt<=SYSUTCDATETIME() THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END AS LeaseIsExpired FROM dbo.CompositionRuns WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@id;`);
    const row=selected.recordset[0];
    if(!row)throw new HttpError(404,'not_found','Composition run was not found.');
    if(row.Status!=='running'||!row.LeaseToken||!row.LeaseExpiresAt||![true,1].includes(row.LeaseIsExpired))
      error('composition_running','Only the original running selection with an expired SQL lease can be resumed.');
    const oldToken=requireUuid(row.LeaseToken,'leaseToken'),run={...runRow(row),leaseToken:oldToken};
    const recovery=await import('./composition-citation-repair-recovery.mjs');
    const checked=recovery.validateCompositionCitationUnstartedSelection({...proof,...candidate,run}),decision=checked.decision;
    // Keep both ranges locked until the new lease commits. All SQL event types
    // count, including an unexpected attempt ID recorded against this stage.
    const events=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('run',Sql.UniqueIdentifier,runIdentity)
      .input('repair',Sql.UniqueIdentifier,decision.recoveryAttemptId).input('stage',Sql.NVarChar(200),decision.stage)
      .query('SELECT TOP(1) AttemptEventId FROM dbo.CompositionRunProviderAttemptEvents WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@run AND (AttemptId=@repair OR Stage=@stage);');
    if(events.recordset.length)error('composition_citation_recovery_unavailable','The selected V2 request already has provider evidence and cannot resume as unstarted.');
    const sqlProof=await readCitationRecoveryProofInTransaction(tx,run,decision,Sql);
    attestCitationAssessmentStart(run,decision,sqlProof);
    // The caller supplies only read-only Blob observations. Original request,
    // failure and assessment authority is independently rebuilt from SQL.
    recovery.validateCompositionCitationUnstartedSelection({...sqlProof,recoveryEvidence:proof.recoveryEvidence,...candidate,run});
    if(run.state.seedSource?.kind==='held_complete_draft_continuation'){
      await authenticateHeldCompositionCorrectionHistoryInTransaction(tx,run,Sql,{
        requireNegative:false,requireAssessment:false,allowPendingCitationRecovery:true,activeCitationProof:sqlProof});
    }else{
      await attestCompletedCitationRecoveryInTransaction(tx,run,null,Sql,{allowPendingActive:true,activeProof:sqlProof});
    }
    const approval=await approved(tx,song,run.reviewId,run.state.baseRevisionId,Sql);
    if(approval.review.planSha256!==run.state.planSha256||approval.review.referenceSetSha256!==run.state.referenceSetSha256)
      error('plan_review_required','The unstarted citation selection no longer matches the current Plan and reference approval.');
    const token=newId();
    const updated=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('id',Sql.UniqueIdentifier,runIdentity)
      .input('review',Sql.UniqueIdentifier,run.reviewId).input('oldToken',Sql.UniqueIdentifier,oldToken)
      .input('oldExpiry',Sql.DateTime2(3),row.LeaseExpiresAt).input('token',Sql.UniqueIdentifier,token)
      .query("UPDATE dbo.CompositionRuns SET LeaseToken=@token,LeaseExpiresAt=DATEADD(minute,30,SYSUTCDATETIME()),UpdatedAt=SYSUTCDATETIME() OUTPUT inserted.LeaseToken,inserted.LeaseExpiresAt,inserted.UpdatedAt WHERE SongId=@song AND RunId=@id AND ReviewId=@review AND Status='running' AND ProposalId IS NULL AND LeaseToken=@oldToken AND LeaseExpiresAt=@oldExpiry AND LeaseExpiresAt<=SYSUTCDATETIME();");
    if(updated.recordset.length!==1)error('composition_lease_lost','The original expired citation lease changed before it could be reclaimed.');
    // StateJson is deliberately absent from UPDATE: preserve its exact stored
    // bytes, original decision, attempt budget and history under the new token.
    return{...run,leaseToken:token,leaseExpiresAt:updated.recordset[0].LeaseExpiresAt,updatedAt:updated.recordset[0].UpdatedAt};
  },options);
}

/**
 * Attach the original completed assessment after exact duplicate-ID cleanup.
 * This transaction cannot dispatch a provider, edit music, select a repair or
 * alter history. Only a genuine passing report obtains a finalization lease.
 */
export async function recoverCompositionAssessmentReceipt({songId,id,expectedStateSha256,baseRevisionId,reviewId,sourceAttemptId},options={}){
  const song=requireUuid(songId,'songId'),runIdentity=requireUuid(id,'id');
  const base=requireUuid(baseRevisionId,'baseRevisionId'),reviewIdentity=requireUuid(reviewId,'reviewId');
  const sourceIdentity=requireUuid(sourceAttemptId,'sourceAttemptId');
  if(!SHA256.test(expectedStateSha256||''))error('stale_composition_recovery','Use the exact saved assessment state hash.');
  return transaction(async(tx,Sql)=>{
    const row=(await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('id',Sql.UniqueIdentifier,runIdentity)
      .query(`SELECT ${compositionRunProjection()} FROM dbo.CompositionRuns WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@id;`)).recordset[0];
    if(!row)throw new HttpError(404,'not_found','Composition run was not found.');
    if(row.Status!=='review_required'||row.ProposalId!=null)
      error('composition_assessment_recovery_unavailable','Only an inactive unpublished score awaiting review can recover a completed assessment.');
    const run=runRow(row);
    if(hash(run.state)!==expectedStateSha256||run.reviewId!==reviewIdentity
      ||requireUuid(run.state.baseRevisionId,'saved baseRevisionId')!==base)
      error('stale_composition_recovery','The saved score, Plan revision or approval changed. Reload before recovering its assessment.');
    const candidate=compositionAssessmentReceiptRecoveryCandidate(run);
    if(!candidate||candidate.sourceAttemptId!==sourceIdentity)
      error('composition_assessment_recovery_unavailable','This is no longer the current completed assessment awaiting attachment or finalization.');
    // Status polling uses inexpensive advisory pins. Admission repeats the full
    // musical reconstruction, immutable selection and correction checks here.
    buildCurrentMusicalPins(run);
    assertNoUnattachedCorrections(run.state);
    validateCompositionCurrentReviewDecisionHistory({run});
    if(run.state.reviewCurrentMode)validateCompositionCurrentReviewSelection({run});
    const approval=await approved(tx,song,reviewIdentity,base,Sql);
    if(approval.review.planSha256!==run.state.planSha256||approval.review.referenceSetSha256!==run.state.referenceSetSha256
      ||!same(approval.p.document,run.state.planDocument))
      error('plan_review_required','The saved assessment no longer matches the current approved Plan and references.');
    const sourceReceipt=await attestCompletedAssessmentReceiptInTransaction(tx,run,sourceIdentity,candidate.stage,Sql,{requireLatest:true});
    const encoding=sourceReceipt.evidence?.input?.promptEncodingVersion??1;
    if(run.state.reviewCurrentMode
      ?encoding!==compositionCurrentReviewPromptEncodingVersion(run)
      :encoding===6)
      error('composition_assessment_recovery_unavailable','The saved assessment does not use its exact selected current-score review prompt.');

    // Keep original negative citation assessments in their authenticated source
    // frames, including an unchanged score's immutable factual-review snapshot.
    const authenticatedRun=row.LeaseToken?{...run,leaseToken:row.LeaseToken.toLowerCase()}:run;
    const support=await readCompositionSemanticRepairSupportInTransaction(tx,song,runIdentity,run.state,Sql);
    const continuationHistory=await attestCompositionContinuationInTransaction(tx,song,runIdentity,reviewIdentity,run.state,Sql,{
      runStatus:run.status,leaseToken:authenticatedRun.leaseToken,sourceBundle:support.sourceRuns[0]??null});
    if(run.state.citationRepairRecoveryMode||run.state.citationRepairRecoveryDecisions!==undefined)
      await attestCompletedCitationRecoveryInTransaction(tx,authenticatedRun,continuationHistory,Sql);
    const semanticHistory=await attestCompositionSemanticRepairsInTransaction(tx,song,runIdentity,reviewIdentity,run.state,Sql,{
      runStatus:run.status,leaseToken:authenticatedRun.leaseToken,...support});
    await attestKeptCompositionRecoveriesInTransaction(tx,{songId:song,runId:runIdentity,reviewId:reviewIdentity,
      state:run.state,Sql,runStatus:run.status,leaseToken:authenticatedRun.leaseToken,...support,semanticRepairHistory:semanticHistory});

    const {reconcileCompositionPlanConformanceReceipt}=await import('./composition-plan-conformance-receipt.mjs');
    const attached=run.state.planConformance?.providerAttemptId?.toLowerCase()===sourceIdentity;
    // Retrying finalization replays the attached version exactly; a previously
    // unattached result uses the versioned context/boundary normalization.
    const citationNormalizationVersion=attached?(run.state.planConformance.citationNormalization?.contractVersion??null):1;
    const report=reconcileCompositionPlanConformanceReceipt({planDocument:run.state.planDocument,composition:run.state.composition,
      sourceReceipt,providerAttemptId:sourceIdentity,citationNormalizationVersion});
    const normalized=report.citationNormalization?.contractVersion===1;
    const legacyDedup=report.citationSanitization?.deduplicated?.length>0&&report.citationSanitization?.removed?.length===0;
    if(!normalized&&!legacyDedup||report.citationRepairAttemptId!=null||report.status!==sourceReceipt.output.status
      ||report.planSha256!==run.state.planSha256||report.compositionSha256!==candidate.compositionSha256)
      error('composition_assessment_recovery_unavailable','Saved-review recovery must retain every original finding and distinct citation, with only authenticated context, duplicate or exact outgoing-boundary normalization.');
    if(run.state.planConformance?.providerAttemptId?.toLowerCase()===sourceIdentity&&!same(run.state.planConformance,report))
      error('composition_assessment_recovery_unavailable','The attached assessment differs from its exact canonical saved response.');
    const state=structuredClone(run.state);
    state.planConformance=report;
    state.failure=report.status==='pass'?null:{code:'composition_plan_conformance_required',
      message:`The complete score needs a correction to match its approved plan: ${(report.assessment?.issues||[]).join('; ')||'Review the saved requirement assessments.'}`.slice(0,640),
      at:new Date().toISOString()};
    // Reauthenticate the new report against its source stage and immutable SQL
    // completion before it can replace the active view of the prior assessment.
    await attestPlanConformance(tx,song,runIdentity,state,Sql,{expectedStatus:report.status,reviewId:reviewIdentity});
    const status=report.status==='pass'?'running':'review_required',token=status==='running'?newId():null;
    const updated=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('id',Sql.UniqueIdentifier,runIdentity)
      .input('review',Sql.UniqueIdentifier,reviewIdentity).input('stateGzip',Sql.VarBinary(Sql.MAX),encodeRunState(state))
      .input('status',Sql.VarChar(24),status).input('token',Sql.UniqueIdentifier,token)
      .query("UPDATE dbo.CompositionRuns SET StateJson=CAST(DECOMPRESS(@stateGzip) AS NVARCHAR(MAX)),Status=@status,LeaseToken=@token,LeaseExpiresAt=CASE WHEN @status='running' THEN DATEADD(minute,30,SYSUTCDATETIME()) ELSE NULL END,UpdatedAt=SYSUTCDATETIME() OUTPUT inserted.LeaseExpiresAt,inserted.UpdatedAt WHERE SongId=@song AND RunId=@id AND ReviewId=@review AND Status='review_required' AND ProposalId IS NULL;");
    if(updated.recordset.length!==1)error('stale_composition_recovery','The saved assessment changed before its report could be attached.');
    return{...run,status,state,leaseToken:token,leaseExpiresAt:updated.recordset[0].LeaseExpiresAt,updatedAt:updated.recordset[0].UpdatedAt};
  },options);
}

export async function claimCompositionRun({songId,id,resume=false,acknowledgeUnknownOutcome=false,manualRecoveryOnly,recoveryStateSha256,reviewCurrentOnly,reviewReason,factualReviewSource,citationRepairOnly,citationRepairSelection,citationReceiptReconciliation,baseRevisionId,reviewId,unknownStreamDecisionId,unknownStreamStartedReceipt,unknownStreamUnknownReceipt,unknownStreamRecoveryAttemptId,unknownStreamCompletedReceipt,unknownStreamRetryStartedReceipt},options={}) {
  if(factualReviewSource!==undefined&&(reviewCurrentOnly!==true||resume!==true
    ||citationRepairOnly!==undefined||citationRepairSelection!==undefined||citationReceiptReconciliation!==undefined
    ||manualRecoveryOnly!==undefined||acknowledgeUnknownOutcome||unknownStreamDecisionId!==undefined||unknownStreamRecoveryAttemptId!==undefined))
    error('invalid_composition_current_review','Select a factual source only through the explicit current-score review action.');
  if (!composerDispatchEnabled()) {
    // Only the existing, fully authenticated zero-call receipt-recovery branch
    // may reach its transaction while dispatch is disabled. Durable hashes and
    // receipts are revalidated below before its lease/state update.
    const savedRecovery = resume === true && unknownStreamRecoveryAttemptId !== undefined
      && [unknownStreamStartedReceipt, unknownStreamUnknownReceipt, unknownStreamRetryStartedReceipt, unknownStreamCompletedReceipt].every(value => value && typeof value === 'object')
      && unknownStreamDecisionId === undefined && reviewCurrentOnly === undefined && citationRepairOnly === undefined
      && manualRecoveryOnly === undefined && acknowledgeUnknownOutcome === false;
    const citationReceiptRecovery=resume===true&&citationReceiptReconciliation&&typeof citationReceiptReconciliation==='object'
      &&citationRepairOnly===undefined&&reviewCurrentOnly===undefined&&unknownStreamDecisionId===undefined&&unknownStreamRecoveryAttemptId===undefined
      &&manualRecoveryOnly===undefined&&acknowledgeUnknownOutcome===false;
    if (!savedRecovery&&!citationReceiptRecovery) assertComposerDispatchEnabled();
  }
  return transaction(async(tx,Sql)=>{
    const r=(await request(tx,Sql).input('song',Sql.UniqueIdentifier,songId).input('id',Sql.UniqueIdentifier,id).query(`SELECT ${compositionRunProjection()} FROM dbo.CompositionRuns WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@id;`)).recordset[0];
    if (!r) throw new HttpError(404,'not_found','Composition run was not found.');
    if (r.Status==='completed' || (r.Status==='stale' && !resume)) return null;
    if (r.Status==='running' && r.LeaseExpiresAt>new Date()) error('composition_running','This composition is still running.');
    if (r.Status!=='queued' && !resume) return null;
    const run=runRow(r);
    if(reviewCurrentOnly!==undefined&&typeof reviewCurrentOnly!=='boolean')error('invalid_composition_current_review','Choose a valid current-score review mode.');
    const factualRequested=factualReviewSource!==undefined,factualSelected=isCompositionFactualReviewSelection(run);
    const factualSourceTransition=factualSelected
      &&run.state.reviewCurrentMode.factualReviewSource.sourceCitationDecisionId===run.state.citationRepairRecoveryMode?.id;
    if(factualRequested){
      const candidate=compositionFactualReviewCandidate(run);
      if(!candidate||!same(candidate,factualReviewSource))
        error('composition_factual_review_unavailable','The saved held score no longer has this unused, completed initial-assessment factual-review source.');
    }
    let state,unknown=false;
    const authorizedUnknownSources=new Set();
    if(unknownStreamRecoveryAttemptId!==undefined){
      if(unknownStreamDecisionId!==undefined||reviewCurrentOnly!==undefined||manualRecoveryOnly!==undefined||acknowledgeUnknownOutcome===true)
        error('invalid_composition_unknown_stream','Recover the retained response separately from a new section retry.');
      if(sha256Hex(stableJson(run.state))!==recoveryStateSha256)error('stale_composition_recovery','The saved response changed before recovery could be claimed.');
      if(requireUuid(baseRevisionId,'baseRevisionId')!==requireUuid(run.state.baseRevisionId,'baseRevisionId')||requireUuid(reviewId,'reviewId')!==run.reviewId)
        error('stale_composition_recovery','Recover the response against its exact current approved Plan.');
      const retryId=requireUuid(unknownStreamRecoveryAttemptId,'attemptId');
      const attachment=(run.state.unknownStreamAttachments||[]).find(item=>item.retryAttemptId===retryId);
      if(!attachment)error('composition_unknown_stream_unavailable','The saved response does not belong to this run recovery.');
      const recovery=await import('./composition-unknown-stream-recovery.mjs');
      const checked=recovery.validateCompositionUnknownStreamCompletedReceipt({run,attachment,sourceStartedReceipt:unknownStreamStartedReceipt,sourceUnknownReceipt:unknownStreamUnknownReceipt,retryStartedReceipt:unknownStreamRetryStartedReceipt,completedReceipt:unknownStreamCompletedReceipt});
      authorizedUnknownSources.add(checked.sourceAttemptId);authorizedUnknownSources.add(checked.retryAttemptId);
    }
    if(unknownStreamDecisionId!==undefined){
      if(reviewCurrentOnly!==undefined||manualRecoveryOnly!==undefined||acknowledgeUnknownOutcome!==true)
        error('invalid_composition_unknown_stream','An unknown response requires its own deliberate retry decision.');
      if(sha256Hex(stableJson(run.state))!==recoveryStateSha256)error('stale_composition_recovery','The saved response changed before its retry could be claimed.');
      const decision=(run.state.unknownStreamDecisions||[]).find(item=>item.id===requireUuid(unknownStreamDecisionId,'unknownStreamDecisionId'));
      if(!decision)error('composition_unknown_stream_unavailable','The exact retry decision is not saved in this run.');
      const recovery=await import('./composition-unknown-stream-recovery.mjs');
      recovery.validateCompositionUnknownStreamDecision({run,decision,startedReceipt:unknownStreamStartedReceipt,unknownReceipt:unknownStreamUnknownReceipt,requirePersisted:true});
      authorizedUnknownSources.add(decision.attemptId);
    }
    if(citationRepairOnly!==undefined&&citationRepairOnly!==true)error('invalid_composition_citation_recovery','Use the explicit citation-only repair action.');
    let completedCitationReviewTransition=false;
    if((run.state.citationRepairRecoveryMode||run.state.citationRepairRecoveryDecisions!==undefined)
      &&run.state.seedSource?.kind==='held_complete_draft_continuation'
      &&citationRepairOnly===undefined&&citationReceiptReconciliation===undefined&&manualRecoveryOnly===undefined
      &&unknownStreamDecisionId===undefined&&unknownStreamRecoveryAttemptId===undefined&&!acknowledgeUnknownOutcome
      &&(!factualSelected||factualSourceTransition)
      &&(reviewCurrentOnly===true||resume&&run.state.reviewCurrentMode)){
      const authenticatedRun=r.LeaseToken?{...run,leaseToken:r.LeaseToken.toLowerCase()}:run;
      await authenticateHeldCompositionCorrectionHistoryInTransaction(tx,authenticatedRun,Sql,{requireNegative:reviewCurrentOnly===true});
      if(!factualRequested&&!factualSourceTransition
        &&(!run.state.unitRecoveryAttachments?.length||run.state.compositionSha256===run.state.citationRepairRecoveryMode.compositionSha256))
        error('composition_citation_recovery_unavailable','A later full-score review requires exact kept section edits after the completed citation recovery.');
      if(reviewCurrentOnly!==true)validateCompositionCurrentReviewSelection({run});
      completedCitationReviewTransition=true;
    }
    if(citationRepairOnly===true||citationReceiptReconciliation!==undefined
      ||!completedCitationReviewTransition&&(run.state.citationRepairRecoveryMode||run.state.citationRepairRecoveryDecisions!==undefined)){
      if(reviewCurrentOnly!==undefined||manualRecoveryOnly!==undefined||acknowledgeUnknownOutcome||unknownStreamDecisionId!==undefined||unknownStreamRecoveryAttemptId!==undefined)
        error('invalid_composition_citation_recovery','A selected citation recovery cannot authorize other work.');
      const recovery=await import('./composition-citation-repair-recovery.mjs');
      const authenticatedRun=r.LeaseToken?{...run,leaseToken:r.LeaseToken.toLowerCase()}:run;
      if(run.state.seedSource?.kind==='held_complete_draft_continuation'){
        await authenticateHeldCompositionCorrectionHistoryInTransaction(tx,authenticatedRun,Sql,{
          requireNegative:false,requireAssessment:false,allowPendingCitationRecovery:citationReceiptReconciliation!==undefined});
      }else if(run.state.citationRepairRecoveryMode||run.state.citationRepairRecoveryDecisions!==undefined){
        await attestCompletedCitationRecoveryInTransaction(tx,authenticatedRun,null,Sql,{allowPendingActive:citationReceiptReconciliation!==undefined});
      }
      if(citationReceiptReconciliation!==undefined){
        if(citationRepairOnly!==undefined||!resume)error('invalid_composition_citation_recovery','Recover a saved citation result separately from selecting a new request.');
        const decision=run.state.citationRepairRecoveryMode;
        const proof=await readCitationRecoveryProofInTransaction(tx,run,decision,Sql);
        attestCitationAssessmentStart(run,decision,proof);
        const checked=recovery.validateCompositionCitationReceiptReconciliation({run,...citationReceiptReconciliation,...proof,expectedStateSha256:recoveryStateSha256,baseRevisionId,reviewId});
        const needsFinalization=checked.attached&&checked.report.status==='pass'&&!run.proposalId&&run.status!=='completed';
        if(checked.attached&&!needsFinalization)error('composition_citation_recovery_selected','The saved citation result is already attached.');
        state=structuredClone(run.state);
      }else if(citationRepairOnly===true){
        state=recovery.selectCompositionCitationRepairRecovery({run,expectedStateSha256:recoveryStateSha256,baseRevisionId,reviewId,...citationRepairSelection});
        const selectedRun={...run,state},decision=state.citationRepairRecoveryMode;
        const proof=await readCitationRecoveryProofInTransaction(tx,selectedRun,decision,Sql);
        attestCitationAssessmentStart(selectedRun,decision,proof);
        recovery.validateCompositionCitationRepairRecovery({run:selectedRun,...proof});
        if(proof.startedReceipt||proof.completedReceipt||proof.recoveryTombstones.some(Boolean))
          error('composition_citation_recovery_selected','The selected assessment-bound citation request already has a provider receipt.');
      }else{
        error('composition_citation_recovery_unavailable','Use the explicit saved citation result recovery action. The one provider request cannot be resumed or repeated.');
      }
    }else if(reviewCurrentOnly===true){
      if(manualRecoveryOnly!==undefined)error('invalid_composition_current_review','Current-score review cannot be combined with a manual section-recovery mode.');
      const requestedBase=requireUuid(baseRevisionId,'baseRevisionId'),requestedReview=requireUuid(reviewId,'reviewId');
      if(requestedReview!==run.reviewId||requestedBase!==requireUuid(run.state.baseRevisionId,'baseRevisionId'))
        error('stale_composition_recovery','The saved run no longer matches the selected Plan revision and review. Reload before reviewing its current score.');
      if(factualRequested){
        if(!completedCitationReviewTransition)
          error('composition_factual_review_unavailable','The original completed citation report and complete held-score chain must be authenticated before factual review.');
        const score=run.state.compositionSha256;
        const used=await request(tx,Sql).input('song',Sql.UniqueIdentifier,songId).input('run',Sql.UniqueIdentifier,id)
          .input('reviewStage',Sql.NVarChar(256),compositionCurrentReviewStage(score))
          .input('repairStage',Sql.NVarChar(256),`plan_conformance_review_v5_citation_repair:${score}`)
          .input('recoveryStage',Sql.NVarChar(256),`plan_conformance_review_v5_citation_repair_v2:${score}`)
          .query('SELECT TOP(1) AttemptId FROM dbo.CompositionRunProviderAttemptEvents WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@run AND Stage IN (@reviewStage,@repairStage,@recoveryStage);');
        if(used.recordset.length)error('composition_factual_review_unavailable','The one current-score review stage already has an immutable provider event.');
      }
      state=selectCompositionCurrentReview({run,expectedStateSha256:recoveryStateSha256,reason:reviewReason,selectedAt:new Date().toISOString(),factualReviewSource});
      validateCompositionCurrentReviewSelection({run:{...run,state}});
      // A fresh V5 review uses the complete score already saved in this run. Older
      // unknown composition stages remain untouched and are never retried here.
    }else if(completedCitationReviewTransition&&factualSelected){
      // Resume only the already selected factual stage. The original completed
      // citation decision remains spent and cannot dispatch another request.
      validateCompositionCurrentReviewSelection({run});
      state=structuredClone(run.state);
    }else{
      state=selectCompositionRecoveryMode({run,manualRecoveryOnly,recoveryStateSha256});
      if((state.unknownStreamAttachments||[]).length){
        const recovery=await import('./composition-unknown-stream-recovery.mjs');
        for(const attachment of state.unknownStreamAttachments){
          const checked=recovery.validateCompositionUnknownStreamAttachment({run:{...run,state},attachment});
          if(checked.consumed===true)authorizedUnknownSources.add(attachment.sourceAttemptId);
        }
      }
      if(state.attempts.some(a=>a.status==='outcome_unknown'&&!authorizedUnknownSources.has(a.id)))
        error('composition_unknown_acknowledgment_required','Review the exact unknown response before choosing a single section retry.');
      unknown=state.attempts.some(a=>a.status==='started'&&!authorizedUnknownSources.has(a.id));
      if(state.unitRecoveryDecisions?.some(decision=>decision.status==='pending'))error('composition_recovery_pending','Keep or dismiss the pending section correction before continuing.');
      if (unknown && !acknowledgeUnknownOutcome) error('composition_outcome_unknown','A previous request was interrupted. Review its saved work before deliberately retrying that unit.');
    }
    const currentApproval=await approved(tx,songId,r.ReviewId.toLowerCase(),state.baseRevisionId,Sql);
    if((citationRepairOnly||citationReceiptReconciliation||reviewCurrentOnly||factualSelected)&&
      (currentApproval.review.planSha256!==state.planSha256||currentApproval.review.referenceSetSha256!==state.referenceSetSha256))
      error('plan_review_required','The score review or citation recovery no longer matches the current Plan and reference approval.');
    if (!reviewCurrentOnly&&unknown) for (const a of state.attempts.filter(a=>a.status==='started'&&!authorizedUnknownSources.has(a.id))) a.status='acknowledged_interruption';
    const token=newId();
    await request(tx,Sql).input('id',Sql.UniqueIdentifier,id).input('token',Sql.UniqueIdentifier,token).input('stateGzip',Sql.VarBinary(Sql.MAX),encodeRunState(state)).query("UPDATE dbo.CompositionRuns SET Status='running',LeaseToken=@token,LeaseExpiresAt=DATEADD(minute,30,SYSUTCDATETIME()),StateJson=CAST(DECOMPRESS(@stateGzip) AS NVARCHAR(MAX)),UpdatedAt=SYSUTCDATETIME() WHERE RunId=@id;");
    return {...runRow(r),status:'running',state,leaseToken:token};
  },options);
}

/** A correction decision changes only saved run work; it never publishes a Plan. */
export async function updateCompositionRunRecovery({songId,id,expectedStateSha256,transform},options={}) {
  if(typeof transform!=='function'||!/^[a-f0-9]{64}$/.test(expectedStateSha256||''))throw new HttpError(400,'invalid_composition_recovery','Use the exact saved run state when reviewing a section correction.');
  return transaction(async(tx,Sql)=>{
    const row=(await request(tx,Sql).input('song',Sql.UniqueIdentifier,songId).input('id',Sql.UniqueIdentifier,id).query(`SELECT ${compositionRunProjection()} FROM dbo.CompositionRuns WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@id;`)).recordset[0];
    if(!row)throw new HttpError(404,'not_found','Composition run was not found.');
    if(!['review_required','cancelled'].includes(row.Status))error('composition_recovery_unavailable','Stop the run and review its saved work before editing a failed section.');
    const run=runRow(row);
    if(sha256Hex(stableJson(run.state))!==expectedStateSha256)error('stale_composition_recovery','The saved run changed. Reload the section correction before keeping it.');
    await approved(tx,songId,run.reviewId,run.state.baseRevisionId,Sql);
    const held=run.state.seedSource?.kind==='held_complete_draft_continuation';
    const lockedSupport=held?await authenticateHeldCompositionCorrectionHistoryInTransaction(tx,run,Sql):null;
    const state=await transform(structuredClone(run),lockedSupport);
    if(!state||typeof state!=='object'||Array.isArray(state))error('invalid_composition_recovery','A correction must return one complete saved run state.');
    const prior=run.state.unitRecoveryDecisions||[],next=state.unitRecoveryDecisions||[];
    if(!Array.isArray(prior)||!Array.isArray(next)||next.length<prior.length||next.length>prior.length+1)error('invalid_composition_recovery','Saved correction history cannot be removed or replaced.');
    let transitions=0,keptTransition=null;
    for(let index=0;index<prior.length;index++){
      if(stableJson(prior[index])===stableJson(next[index]))continue;
      const old=structuredClone(prior[index]),updated=structuredClone(next[index]);
      if(old.status!=='pending'||!['kept','dismissed'].includes(updated?.status)||typeof updated.reviewedAt!=='string'||!Number.isFinite(Date.parse(updated.reviewedAt)))error('invalid_composition_recovery','Only a pending correction can receive a Keep or Dismiss decision.');
      delete old.status;delete old.reviewedAt;delete updated.status;delete updated.reviewedAt;
      if(stableJson(old)!==stableJson(updated))error('invalid_composition_recovery','The reviewed correction content is immutable.');
      transitions++;
      if(next[index].status==='kept')keptTransition=next[index];
    }
    if(transitions>1||(transitions&&next.length!==prior.length))error('invalid_composition_recovery','Review one correction decision at a time.');
    if(next.length>prior.length){const added=next.at(-1);if(added?.status!=='pending'||!added.id||prior.some(decision=>decision.id===added.id))error('invalid_composition_recovery','A new correction must be a distinct pending suggestion.');}
    const expected=structuredClone(run.state);
    if(Object.hasOwn(state,'unitRecoveryDecisions'))expected.unitRecoveryDecisions=structuredClone(state.unitRecoveryDecisions);
    else delete expected.unitRecoveryDecisions;
    if(held&&keptTransition){
      const checked=validateAcceptedCompositionContinuationRecovery({run:{...run,state:expected},decision:keptTransition,
        ...lockedSupport.continuationSource,semanticRepairHistory:null,alreadyAttached:false});
      const attachment=state.unitRecoveryAttachments?.at(-1);
      if(!attachment)error('invalid_composition_recovery','Keep must attach the exact held-score correction atomically.');
      const canonical=buildCompositionContinuationRecoveryAttachment({decision:keptTransition,attachedAt:attachment.attachedAt});
      expected.units[checked.targetUnitIndex]=checked.correctedUnit;
      expected.unitRecoveryAttachments=[...(expected.unitRecoveryAttachments??[]),canonical];
      delete expected.reviewCurrentMode;
      const replay=validateCompositionContinuationRecoveryHistory({run:{...run,state:expected},...lockedSupport.continuationSource,
        semanticRepairHistory:null,verifyCurrentComposition:false});
      expected.composition=replay.current.composition;expected.compositionSha256=replay.current.compositionSha256;
    }
    if(!same(expected,state))error('invalid_composition_recovery','A correction may change only its exact decision and, on held Keep, its authenticated section attachment. Plan, provider evidence, citation history, and prior assessment must remain unchanged.');
    await request(tx,Sql).input('id',Sql.UniqueIdentifier,id).input('stateGzip',Sql.VarBinary(Sql.MAX),encodeRunState(state)).query("UPDATE dbo.CompositionRuns SET StateJson=CAST(DECOMPRESS(@stateGzip) AS NVARCHAR(MAX)),Status='review_required',LeaseToken=NULL,LeaseExpiresAt=NULL,UpdatedAt=SYSUTCDATETIME() WHERE RunId=@id;");
    return {...run,status:'review_required',state,leaseExpiresAt:null};
  },options);
}
export const restoreCompositionRunCorrectionProof=(input,options={})=>restoreCompositionRunSourceProof({...input,kind:'continuation'},options);
export const restoreCompositionRunManualSelectionProof=(input,options={})=>restoreCompositionRunSourceProof({...input,kind:'manual_selection'},options);
async function restoreCompositionRunSourceProof({songId,id,decisionId,expectedStateSha256,sourceState,kind},options={}) {
  if(!/^[a-f0-9]{64}$/.test(expectedStateSha256||''))throw new HttpError(400,'invalid_correction_source_frame','Use the exact saved run hash before restoring its correction proof.');
  return transaction(async(tx,Sql)=>{
    const row=(await request(tx,Sql).input('song',Sql.UniqueIdentifier,songId).input('id',Sql.UniqueIdentifier,id).query(`SELECT ${compositionRunProjection()} FROM dbo.CompositionRuns WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@id;`)).recordset[0];
    if(!row)throw new HttpError(404,'not_found','Composition run was not found.');
    if(!['review_required','cancelled'].includes(row.Status))error('composition_recovery_unavailable','Stop the run before restoring its saved correction proof.');
    const run=runRow(row);
    if(sha256Hex(stableJson(run.state))!==expectedStateSha256)error('stale_composition_recovery','The saved run changed. Reload before restoring its correction proof.');
    await approved(tx,songId,run.reviewId,run.state.baseRevisionId,Sql);
    const recovery=await import('./composition-continuation-recovery.mjs');
    const restore=kind==='manual_selection'?recovery.restoreCompositionManualSelectionSourceFrame:recovery.restoreCompositionContinuationRecoverySourceFrame;
    const {state,reused}=restore({run,decisionId,expectedStateSha256,sourceState});
    if(reused)return run;
    await request(tx,Sql).input('id',Sql.UniqueIdentifier,id).input('stateGzip',Sql.VarBinary(Sql.MAX),encodeRunState(state)).query("UPDATE dbo.CompositionRuns SET StateJson=CAST(DECOMPRESS(@stateGzip) AS NVARCHAR(MAX)),UpdatedAt=SYSUTCDATETIME() WHERE RunId=@id;");
    return {...run,state};
  },options);
}
export async function checkpointCompositionRun({id,leaseToken,state,status='running',proposalId=null},{database=withDb,Sql=sql}={}) {
  return database(async pool=>{
    const result=await new Sql.Request(pool).input('id',Sql.UniqueIdentifier,id).input('token',Sql.UniqueIdentifier,leaseToken).input('stateGzip',Sql.VarBinary(Sql.MAX),encodeRunState(state)).input('status',Sql.VarChar(24),status).input('proposal',Sql.UniqueIdentifier,proposalId).query("UPDATE dbo.CompositionRuns SET StateJson=CAST(DECOMPRESS(@stateGzip) AS NVARCHAR(MAX)),Status=@status,ProposalId=COALESCE(@proposal,ProposalId),LeaseExpiresAt=DATEADD(minute,30,SYSUTCDATETIME()),UpdatedAt=SYSUTCDATETIME() WHERE RunId=@id AND LeaseToken=@token AND Status='running' AND LeaseExpiresAt>SYSUTCDATETIME(); SELECT @@ROWCOUNT AS Updated;");
    return result.recordset[0].Updated===1;
  });
}
/** Persist an escaped local executor failure without replaying its old state.
 * This is terminal bookkeeping only, never proof that provider work stopped. */
export async function recordCompositionExecutionFailure({songId,id,leaseToken,failure},options={}) {
  const {database=withDb,Sql=sql}=options;
  const song=requireUuid(songId,'songId'),run=requireUuid(id,'id'),token=requireUuid(leaseToken,'leaseToken');
  const bounded=(value,limit,fallback)=>typeof value==='string'&&value.trim()?value.slice(0,limit).toWellFormed():fallback;
  const failureAt=typeof failure?.at==='string'&&failure.at.length<=40?Date.parse(failure.at):NaN;
  const failureJson=JSON.stringify({
    code:bounded(failure?.code,160,'composition_execution_failed'),
    message:bounded(failure?.message,640,'The local composition executor ended unexpectedly. Review saved provider evidence before recovery.'),
    at:Number.isFinite(failureAt)?new Date(failureAt).toISOString():new Date().toISOString()
  });
  // Deliberately bypass transaction()'s deadlock retries: an unconfirmed write
  // must propagate to the detached caller rather than retry terminal fallback.
  return database(async pool=>{
    const tx=new Sql.Transaction(pool);
    await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      const row=(await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('id',Sql.UniqueIdentifier,run)
        .query(`SELECT ${compositionRunProjection()} FROM dbo.CompositionRuns WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@id;`)).recordset[0];
      let outcome;
      if(!row)outcome={recorded:false,reason:'not_found'};
      else if(row.Status!=='running')outcome={recorded:false,reason:'not_running'};
      else if(String(row.LeaseToken??'').toLowerCase()!==token)outcome={recorded:false,reason:'lease_superseded'};
      else{
        const state=parseRunState(row);
        if(!state||typeof state!=='object'||Array.isArray(state))throw new Error('Composition run state is not a JSON object; execution failure was not recorded.');
        // Use the locked SQL document itself. No music, attempts, receipts,
        // review/protection proofs or other fields are supplied by the executor.
        // An expired matching token can finish bookkeeping until a new claim wins.
        const updated=await request(tx,Sql).input('song',Sql.UniqueIdentifier,song).input('id',Sql.UniqueIdentifier,run)
          .input('token',Sql.UniqueIdentifier,token).input('failureJson',Sql.NVarChar(Sql.MAX),failureJson)
          .query("UPDATE dbo.CompositionRuns SET StateJson=JSON_MODIFY(StateJson,'$.failure',JSON_QUERY(@failureJson)),Status='review_required',LeaseToken=NULL,LeaseExpiresAt=NULL,UpdatedAt=SYSUTCDATETIME() WHERE SongId=@song AND RunId=@id AND LeaseToken=@token AND Status='running'; SELECT @@ROWCOUNT AS Updated;");
        const count=updated.recordset?.[0]?.Updated;
        if(count!==0&&count!==1)throw new Error('Composition execution failure update was not confirmed.');
        outcome=count===1?{recorded:true}:{recorded:false,reason:'lease_changed'};
      }
      await tx.commit();
      return outcome;
    }catch(error){await tx.rollback().catch(()=>{});throw error;}
  });
}
export async function cancelCompositionRun(songId,id) {
  return withDb(async pool=>{
    await pool.request().input('song',sql.UniqueIdentifier,songId).input('id',sql.UniqueIdentifier,id).query("UPDATE dbo.CompositionRuns SET Status='cancelled',UpdatedAt=SYSUTCDATETIME() WHERE SongId=@song AND RunId=@id AND Status IN ('queued','running','review_required');");
    return getCompositionRun(songId,id);
  });
}

const providerAttemptEventTypes=new Set(['started','completed','failed','outcome_unknown','validation_failed','acknowledged_interruption']);
function providerAttemptEventRow(row) {
  if(!row)return null;
  const payloadJson=Object.hasOwn(row,'PayloadJsonGzip')?decodeSqlJsonWireText(row.PayloadJsonGzip):row.PayloadJson;
  if(typeof payloadJson!=='string')throw new Error('Composition provider event has no serialized payload.');
  return {id:row.AttemptEventId.toLowerCase(),songId:row.SongId.toLowerCase(),runId:row.RunId.toLowerCase(),attemptId:row.AttemptId.toLowerCase(),stage:row.Stage,attemptNumber:Number(row.AttemptNumber),eventType:row.EventType,payload:JSON.parse(payloadJson),createdAt:row.CreatedAt};
}

/** Append durable provider evidence without requiring the worker's mutable run lease. */
export async function recordCompositionProviderAttempt({songId,runId,attemptId,stage,attemptNumber,eventType,payload={},createdAt=new Date()},{database=withDb,Sql=sql}={}) {
  const song=requireUuid(songId,'songId'),run=requireUuid(runId,'runId'),attempt=requireUuid(attemptId,'attemptId');
  if(typeof stage!=='string'||!stage.trim()||stage.length>200||!Number.isSafeInteger(attemptNumber)||attemptNumber<0||!providerAttemptEventTypes.has(eventType))throw new HttpError(400,'invalid_composition_attempt','Provider attempt evidence needs a stage, attempt number, and supported event type.');
  if(!payload||typeof payload!=='object'||Array.isArray(payload)||!(createdAt instanceof Date)||!Number.isFinite(createdAt.getTime()))throw new HttpError(400,'invalid_composition_attempt','Provider attempt evidence needs a JSON object and valid timestamp.');
  const payloadJson=stableJson(payload),eventId=newId();
  return transaction(async(tx,TxSql)=>{
    const existing=await request(tx,TxSql).input('run',TxSql.UniqueIdentifier,run).input('attempt',TxSql.UniqueIdentifier,attempt).input('type',TxSql.VarChar(32),eventType).query('SELECT * FROM dbo.CompositionRunProviderAttemptEvents WITH(UPDLOCK,HOLDLOCK) WHERE RunId=@run AND AttemptId=@attempt AND EventType=@type;');
    if(existing.recordset[0]){
      const row=existing.recordset[0];
      if(row.SongId.toLowerCase()!==song.toLowerCase()||row.Stage!==stage||Number(row.AttemptNumber)!==attemptNumber||row.PayloadJson!==payloadJson)error('composition_attempt_conflict','This provider attempt event already exists with different evidence.');
      return {...providerAttemptEventRow(row),reused:true};
    }
    const owner=await request(tx,TxSql).input('song',TxSql.UniqueIdentifier,song).input('run',TxSql.UniqueIdentifier,run).query('SELECT RunId FROM dbo.CompositionRuns WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@run;');
    if(!owner.recordset.length)throw new HttpError(404,'not_found','Composition run was not found for provider attempt evidence.');
    const inserted=await request(tx,TxSql).input('id',TxSql.UniqueIdentifier,eventId).input('song',TxSql.UniqueIdentifier,song).input('run',TxSql.UniqueIdentifier,run).input('attempt',TxSql.UniqueIdentifier,attempt).input('stage',TxSql.NVarChar(200),stage).input('number',TxSql.Int,attemptNumber).input('type',TxSql.VarChar(32),eventType).input('payload',TxSql.NVarChar(TxSql.MAX),payloadJson).input('created',TxSql.DateTime2(3),createdAt).query(`INSERT dbo.CompositionRunProviderAttemptEvents(AttemptEventId,SongId,RunId,AttemptId,Stage,AttemptNumber,EventType,PayloadJson,CreatedAt) OUTPUT inserted.* VALUES(@id,@song,@run,@attempt,@stage,@number,@type,@payload,@created);`);
    if(!inserted.recordset.length)throw new HttpError(409,'composition_attempt_write_failed','Provider attempt evidence was not stored.');
    return {...providerAttemptEventRow(inserted.recordset[0]),reused:false};
  },{database,Sql});
}

export async function listCompositionProviderAttempts({songId,runId},{database=withDb,RequestClass=sql.Request,Sql=sql}={}) {
  const song=requireUuid(songId,'songId'),run=requireUuid(runId,'runId');
  return database(async pool=>{
    const rows=await new RequestClass(pool).input('song',Sql.UniqueIdentifier,song).input('run',Sql.UniqueIdentifier,run).query('SELECT AttemptEventId,SongId,RunId,AttemptId,Stage,AttemptNumber,EventType,COMPRESS(PayloadJson) AS PayloadJsonGzip,CreatedAt FROM dbo.CompositionRunProviderAttemptEvents WHERE SongId=@song AND RunId=@run ORDER BY EventOrdinal;');
    return rows.recordset.map(providerAttemptEventRow);
  });
}

const providerEvidenceReceiptTypes=new Set(['started','completed','failed','outcome_unknown','validation_failed']);
const providerEvidencePayloadMaxBytes=64*1024*1024;
const providerEvidenceInvalid=message=>error('composition_provider_evidence_invalid',message);
function providerEvidenceUuid(value,label){
  try{return requireUuid(value,label);}
  catch{providerEvidenceInvalid(`The saved provider evidence has an invalid ${label}.`);}
}
function providerEvidenceJson(bytes,label,options={}){
  let value,text;
  try{text=decodeSqlJsonWireText(bytes,options);value=JSON.parse(text);}
  catch{providerEvidenceInvalid(`The saved provider ${label} is not valid bounded JSON.`);}
  if(!value||typeof value!=='object'||Array.isArray(value))providerEvidenceInvalid(`The saved provider ${label} must be a JSON object.`);
  return {value,text};
}

/**
 * Read one immutable SQL attempt in a single snapshot, including its tombstones.
 * SQL's unique (RunId,AttemptId,EventType), Song/run FK and append-only trigger
 * authenticate the payload; a run-state digest is additional corroboration, not
 * the source of authority. In particular, completion may commit before its next
 * run checkpoint. Never require that later event to appear in an older checkpoint.
 * This only restores historical evidence; it neither validates nor approves output.
 */
export async function readCompositionProviderEvidenceEvents({runId,attemptId},{database=withDb,Sql=sql}={}){
  const run=requireUuid(runId,'runId'),attemptIdValue=requireUuid(attemptId,'attemptId');
  return transaction(async(tx,TxSql)=>{
    const owners=await request(tx,TxSql).input('run',TxSql.UniqueIdentifier,run)
      .input('maxStateBytes',TxSql.Int,SQL_JSON_WIRE_MAX_BYTES)
      .query('SELECT TOP(2) RunId,SongId,CASE WHEN DATALENGTH(StateJson)<=@maxStateBytes THEN COMPRESS(StateJson) ELSE NULL END AS StateJsonGzip FROM dbo.CompositionRuns WITH(HOLDLOCK) WHERE RunId=@run;');
    if(!owners.recordset.length)return [];
    if(owners.recordset.length!==1)providerEvidenceInvalid('The provider evidence run identity is ambiguous.');
    const owner=owners.recordset[0],song=providerEvidenceUuid(owner.SongId,'Song ID');
    if(providerEvidenceUuid(owner.RunId,'run ID')!==run)providerEvidenceInvalid('The provider evidence belongs to a different run.');
    // Six schema-defined event types are possible. A seventh row signals a
    // broken uniqueness/schema invariant without allowing an unbounded read.
    const result=await request(tx,TxSql).input('run',TxSql.UniqueIdentifier,run).input('attempt',TxSql.UniqueIdentifier,attemptIdValue)
      .input('maxPayloadBytes',TxSql.Int,providerEvidencePayloadMaxBytes)
      .query('SELECT TOP(7) AttemptEventId,SongId,RunId,AttemptId,Stage,AttemptNumber,EventType,CASE WHEN DATALENGTH(PayloadJson)<=@maxPayloadBytes THEN COMPRESS(PayloadJson) ELSE NULL END AS PayloadJsonGzip FROM dbo.CompositionRunProviderAttemptEvents WITH(HOLDLOCK) WHERE RunId=@run AND AttemptId=@attempt ORDER BY EventOrdinal;');
    if(!result.recordset.length)return [];
    if(result.recordset.length>providerAttemptEventTypes.size)providerEvidenceInvalid('The provider attempt event identities are ambiguous.');
    const {value:state}=providerEvidenceJson(owner.StateJsonGzip,'run state');
    if(!Array.isArray(state.attempts))providerEvidenceInvalid('The saved run has no provider attempt history.');
    const attempts=state.attempts.filter(item=>typeof item?.id==='string'&&item.id.toLowerCase()===attemptIdValue);
    if(attempts.length!==1)providerEvidenceInvalid('The SQL evidence must identify exactly one retained provider attempt.');
    const attempt=attempts[0];
    if(typeof attempt.stage!=='string'||!attempt.stage.trim()||attempt.stage.length>200
      ||!Number.isSafeInteger(attempt.attempt)||attempt.attempt<0)providerEvidenceInvalid('The retained provider stage or attempt number is invalid.');
    const events=new Map(),eventIds=new Set();
    for(const row of result.recordset){
      const eventId=providerEvidenceUuid(row.AttemptEventId,'event ID');
      if(providerEvidenceUuid(row.SongId,'event Song ID')!==song||providerEvidenceUuid(row.RunId,'event run ID')!==run
        ||providerEvidenceUuid(row.AttemptId,'event attempt ID')!==attemptIdValue
        ||row.Stage!==attempt.stage||row.AttemptNumber!==attempt.attempt){
        providerEvidenceInvalid('The SQL provider event does not match its retained run, Song, stage and attempt.');
      }
      if(!providerAttemptEventTypes.has(row.EventType)||events.has(row.EventType)||eventIds.has(eventId)){
        providerEvidenceInvalid('The SQL provider event type or identity is invalid or ambiguous.');
      }
      const {value:payload,text}=providerEvidenceJson(row.PayloadJsonGzip,'event payload',{maxBytes:providerEvidencePayloadMaxBytes});
      if(stableJson(payload)!==text)providerEvidenceInvalid('The SQL provider payload is not the canonical immutable JSON.');
      eventIds.add(eventId);
      events.set(row.EventType,{schemaVersion:1,runId:run,attemptId:attemptIdValue,eventType:row.EventType,payload,payloadSha256:sha256Hex(text)});
    }
    const completion=events.get('completed')?.payload;
    if(completion){
      // These are raw provider fields. Unit normalization changes the saved
      // musical unit, never this retained output or its compacted digest.
      if(Object.hasOwn(attempt,'outputSha256')
        &&(typeof attempt.outputSha256!=='string'||!SHA256.test(attempt.outputSha256)
          ||!Object.hasOwn(completion,'output')||attempt.outputSha256!==hash(completion.output))){
        providerEvidenceInvalid('The SQL completion differs from its retained provider output hash.');
      }
      for(const field of ['output','evidence']){
        if(Object.hasOwn(attempt,field)&&(!Object.hasOwn(completion,field)||!same(attempt[field],completion[field]))){
          providerEvidenceInvalid(`The SQL completion differs from its retained provider ${field}.`);
        }
      }
    }
    if(attempt.evidenceRef!==undefined){
      const proof=attempt.evidenceRef;
      if(!proof||typeof proof!=='object'||Array.isArray(proof)||proof.store!=='composition-provider-evidence'
        ||providerEvidenceUuid(proof.runId,'proof run ID')!==run||providerEvidenceUuid(proof.attemptId,'proof attempt ID')!==attemptIdValue){
        providerEvidenceInvalid('The retained provider evidence reference belongs to a different store, run or attempt.');
      }
      if(proof.localEvents!==undefined){
        if(!Array.isArray(proof.localEvents)||proof.localEvents.length>providerAttemptEventTypes.size)providerEvidenceInvalid('The retained provider payload proofs are malformed.');
        const provenTypes=new Set();
        for(const saved of proof.localEvents){
          if(!saved||!providerAttemptEventTypes.has(saved.eventType)||provenTypes.has(saved.eventType)
            ||typeof saved.payloadSha256!=='string'||!SHA256.test(saved.payloadSha256))providerEvidenceInvalid('The retained provider payload proof is invalid or ambiguous.');
          provenTypes.add(saved.eventType);
          const receipt=events.get(saved.eventType);
          if(receipt&&receipt.payloadSha256!==saved.payloadSha256)providerEvidenceInvalid('The immutable SQL payload differs from its retained provider proof.');
        }
      }
      if(proof.providerAttemptEventIds!==undefined){
        if(!Array.isArray(proof.providerAttemptEventIds)||proof.providerAttemptEventIds.length>providerAttemptEventTypes.size)providerEvidenceInvalid('The retained SQL event references are malformed.');
        const referenced=new Set();
        for(const value of proof.providerAttemptEventIds){
          const id=providerEvidenceUuid(value,'referenced event ID');
          if(referenced.has(id)||!eventIds.has(id))providerEvidenceInvalid('The retained SQL event reference is ambiguous or belongs to different evidence.');
          referenced.add(id);
        }
      }
    }
    // A local tombstone can have been checkpointed even if its SQL append
    // failed. Never hydrate completion alone when that retained rejection is
    // known: the original tombstone must be available before output is exposed.
    if(events.has('completed')&&!events.has('validation_failed')
      &&(attempt.validationFailed===true||attempt.evidenceRef?.localEvents?.some(event=>event.eventType==='validation_failed'))){
      providerEvidenceInvalid('The retained validation failure has no immutable SQL tombstone.');
    }
    // SQL-only acknowledgements can corroborate references but never become
    // provider receipts: the evidence store has no such receipt event type.
    return [...events.values()].filter(event=>providerEvidenceReceiptTypes.has(event.eventType));
  },{database,Sql});
}

/** Return an authenticated historical event envelope, or null when absent. */
export async function readCompositionProviderEvidence({runId,attemptId,eventType},options={}){
  // Keep the domain's exact UUID validation even when the event type is invalid.
  const run=requireUuid(runId,'runId'),attempt=requireUuid(attemptId,'attemptId');
  if(!providerEvidenceReceiptTypes.has(eventType))throw new HttpError(400,'invalid_composition_attempt','Choose a supported provider evidence event type.');
  const events=await readCompositionProviderEvidenceEvents({runId:run,attemptId:attempt},options);
  return events.find(event=>event.eventType===eventType)??null;
}

/** Also checked inside the existing Apply transaction; reference changes cannot bypass review. */
export async function attestReviewedCompositionInTransaction(tx,songId,operation,{Sql=sql}={}) {
  const {review,p,refs}=await approved(tx,songId,operation.reviewId,null,Sql);
  const rows=await request(tx,Sql).input('id',Sql.UniqueIdentifier,operation.runId).input('song',Sql.UniqueIdentifier,songId).query(`SELECT ${compositionRunProjection()} FROM dbo.CompositionRuns WITH(UPDLOCK,HOLDLOCK) WHERE RunId=@id AND SongId=@song;`);
  const run=runRow(rows.recordset[0]);
  if (!run || run.reviewId!==review.id || run.status!=='completed' || run.state.compositionSha256!==operation.compositionSha256 || review.planSha256!==operation.planSha256 || review.referenceSetSha256!==operation.referenceSetSha256) error('invalid_composition_run','This proposal is not the completed composition of its approved plan.');
  const recoverySupport=await readCompositionSemanticRepairSupportInTransaction(tx,songId,run.id,run.state,Sql);
  const continuationRecoveryHistory=await attestCompositionContinuationInTransaction(tx,songId,run.id,review.id,run.state,Sql,{runStatus:run.status,leaseToken:run.leaseToken,sourceBundle:recoverySupport.sourceRuns[0]??null});
  if(run.state.seedSource?.kind==='held_complete_draft_continuation'&&(run.state.citationRepairRecoveryMode||run.state.citationRepairRecoveryDecisions!==undefined))
    await attestCompletedCitationRecoveryInTransaction(tx,run,continuationRecoveryHistory,Sql);
  const semanticRepairHistory=await attestCompositionSemanticRepairsInTransaction(tx,songId,run.id,run.reviewId,run.state,Sql,{runStatus:run.status,leaseToken:run.leaseToken,...recoverySupport});
  await attestKeptCompositionRecoveriesInTransaction(tx,{songId,runId:run.id,reviewId:run.reviewId,state:run.state,Sql,runStatus:run.status,
    leaseToken:run.leaseToken,...recoverySupport,semanticRepairHistory});
  await attestPlanConformance(tx,songId,run.id,run.state,Sql,{reviewId:run.reviewId});
  validateCompositionSourceLocks(operation.composition,p.document.musicalPlan,refs);
}

export async function validateV3SourceLocksInTransaction({tx,songId,document,RequestClass=sql.Request}) {
  if(document.composition?.schemaVersion!==3)return;
  const sourcePlan=compositionSourcePlan(document.composition),plan=sourcePlan.musicalPlan??sourcePlan;
  const ids=plan.referenceUses.filter(u=>u.exact).map(u=>u.referenceId);
  if(!ids.length)return;
  const rows=await new RequestClass(tx).input('song',sql.UniqueIdentifier,songId).input('ids',sql.NVarChar(sql.MAX),stableJson(ids)).query(`SELECT ReferenceId,SnapshotJson FROM dbo.MusicReferenceSnapshots WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND ReferenceId IN (SELECT TRY_CONVERT(uniqueidentifier,value) FROM OPENJSON(@ids));`);
  validateCompositionSourceLocks(document.composition,plan,rows.recordset.map(r=>({...JSON.parse(r.SnapshotJson),id:r.ReferenceId.toLowerCase()})));
}
