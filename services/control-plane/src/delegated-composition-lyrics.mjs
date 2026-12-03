import { compileExtensionPlanningProposal } from './composition-extension-planning.mjs';
import { HttpError, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { withDb, sql } from './sql.mjs';
import { validateDelegatedCompositionAuthority, validateDelegatedPlanningReceipt } from './composition-authority.mjs';
import { resolvePlanLyricPlacements } from './musical-plan-lyrics.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = message => { throw new HttpError(409, 'delegated_composition_lyrics_invalid', message); };
const text = value => {
  if (typeof value !== 'string' || !value.trim() || value.length > 40000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) fail('Retain exact nonempty lyric text within the existing 40000-character bound.');
  return value;
};

/** Deterministic immutable reference save. A lost acknowledgment reads the same
 * ID before another insert; generated references never rewrite admission refs. */
async function retainReference({ authority, origin, lyrics, planningReceipt = null, observeOnly = false }, { database = withDb, Sql = sql } = {}) {
  validateDelegatedCompositionAuthority(authority); text(lyrics);
  const sha256 = sha256Hex(lyrics);
  if (origin === 'supplied') {
    if (authority.lyricIntent?.suppliedLyricsSha256 !== sha256) fail('Supplied lyrics differ from the admitted exact source.');
  } else {
    validateDelegatedPlanningReceipt(planningReceipt);
    if (origin !== 'requested_draft' || !authority.lyricIntent?.writeOriginalLyrics || planningReceipt.kind !== 'provider_planning') fail('Original lyric writing needs its explicit owner request and retained planning response.');
  }
  const referenceId = stableUuid(`delegated-composition-lyrics:v1:${authority.actionId}:${origin}:${origin === 'supplied' ? 'source' : planningReceipt.attemptId}`);
  const snapshot = { schemaVersion: 1, songId: authority.songId, kind: 'lyrics', origin, text: lyrics, sha256,
    intendedRole: 'vocal lyrics', reviewState: 'needs_review',
    provenance: { source: 'delegated_composition_lyrics', requestMessageId: authority.requestMessageId,
      actionId: authority.actionId, authoritySha256: authority.authoritySha256, exactSuppliedText: origin === 'supplied',
      requestedExplicitly: origin === 'requested_draft', planningReceipt } };
  const contentHash = hash(snapshot);
  const readback = row => {
    if (!row || !same(row.SongId, authority.songId) || row.ContentHash !== contentHash
      || stableJson(JSON.parse(row.SnapshotJson)) !== stableJson(snapshot)) fail('The deterministic lyric reference belongs to different retained text or request evidence.');
    return { ...snapshot, id: referenceId, contentHash };
  };
  return database(async pool => {
    const tx = new Sql.Transaction(pool); await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const prior = await new Sql.Request(tx).input('id', Sql.UniqueIdentifier, referenceId)
        .query('SELECT SongId,ContentHash,SnapshotJson FROM dbo.MusicReferenceSnapshots WITH(UPDLOCK,HOLDLOCK) WHERE ReferenceId=@id;');
      if (prior.recordset[0]) { const result = readback(prior.recordset[0]); await tx.commit(); return result; }
      if (observeOnly) { await tx.commit(); return null; }
      const owner = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, authority.songId)
        .input('message', Sql.UniqueIdentifier, authority.requestMessageId)
        .query('SELECT ThreadId,Role,Kind,Content,ContextJson FROM dbo.CoproducerMessages WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND MessageId=@message;');
      const row = owner.recordset[0], context = row?.ContextJson ? JSON.parse(row.ContextJson) : null;
      if (!row || row.Role !== 'user' || row.Kind !== 'request' || !same(row.ThreadId, authority.threadId)
        || hash({ content: row.Content, context }) !== authority.requestContentSha256) fail('The lyric reference has no exact same-Song owner request.');
      await new Sql.Request(tx).input('id', Sql.UniqueIdentifier, referenceId).input('song', Sql.UniqueIdentifier, authority.songId)
        .input('hash', Sql.VarChar(64), contentHash).input('json', Sql.NVarChar(Sql.MAX), stableJson(snapshot)).input('now', Sql.DateTime2(3), new Date())
        .query('INSERT dbo.MusicReferenceSnapshots(ReferenceId,SongId,AssetId,SupersedesReferenceId,ContentHash,SnapshotJson,CreatedAt) VALUES(@id,@song,NULL,NULL,@hash,@json,@now);');
      await tx.commit();
      return { ...snapshot, id: referenceId, contentHash };
    } catch (error) { await tx.rollback().catch(() => {}); throw error; }
  });
}

const receiptFor = (reference, authority, planningReceipt) => ({ referenceId: reference.id, contentHash: reference.contentHash,
  origin: reference.origin, sourceRequestMessageId: authority.requestMessageId,
  planningResponseSha256: planningReceipt?.responseSha256 ?? null });
const addReference = (references, reference) => {
  const prior = references.find(item => same(item.id, reference.id));
  if (prior && prior.contentHash !== reference.contentHash) fail('A retained lyric reference changed.');
  return prior ? references : [...references, reference];
};
const addReceipt = (receipts, receipt) => {
  const prior = receipts.find(item => same(item.referenceId, receipt.referenceId));
  if (prior && stableJson(prior) !== stableJson(receipt)) fail('A derived lyric receipt changed across recovery.');
  return prior ? receipts : [...receipts, receipt];
};

/** Read-only lost-ACK reconciliation, after the worker authenticates admission.
 * Only exact deterministic references from this saved request/completion may
 * join the expected set; an unrelated reference change still makes it stale. */
export async function reconcileDelegatedLyricReferences({ action, admission, planningReceipt = null, plannerResponse = null,
  references = admission?.references ?? [] }, dependencies = {}) {
  const authority = validateDelegatedCompositionAuthority(structuredClone(admission?.authority));
  if (!same(action?.id, authority.actionId) || !same(action.songId, authority.songId)) fail('Lyric reconciliation must use the admitted action.');
  let saved = structuredClone(references), receipts = [];
  const candidates = [];
  const supplied = admission.requestedMaterial?.materials?.lyrics;
  if (typeof supplied === 'string' && supplied.length) candidates.push({ origin: 'supplied', lyrics: supplied, planningReceipt: null });
  if (plannerResponse?.draftLyrics != null && plannerResponse.draftLyrics !== '') {
    validateDelegatedPlanningReceipt(planningReceipt);
    if (planningReceipt.kind !== 'provider_planning' || planningReceipt.responseSha256 !== hash(plannerResponse)
      || authority.lyricIntent.suppliedLyricsSha256) fail('A recovered lyric draft must bind the exact authorized planning completion.');
    candidates.push({ origin: 'requested_draft', lyrics: text(plannerResponse.draftLyrics), planningReceipt });
  }
  for (const candidate of candidates) {
    const reference = await (dependencies.retainReference ?? retainReference)({ authority, ...candidate, observeOnly: true }, dependencies);
    if (reference) { saved = addReference(saved, reference); receipts = addReceipt(receipts, receiptFor(reference, authority, candidate.planningReceipt)); }
  }
  return { references: saved, derivedReferenceReceipts: receipts };
}

export async function prepareDelegatedLyricReferences({ action, admission, references = admission?.references ?? [] }, dependencies = {}) {
  const authority = validateDelegatedCompositionAuthority(structuredClone(admission?.authority));
  if (!same(action?.id, authority.actionId) || !same(action.songId, authority.songId)) fail('Lyric preparation must use the admitted action.');
  const lyrics = admission.requestedMaterial?.materials?.lyrics;
  if (typeof lyrics !== 'string' || !lyrics.length) {
    if (authority.lyricIntent?.suppliedLyricsSha256) fail('The admitted supplied lyrics are missing from retained request material.');
    return { references: structuredClone(references), derivedReferenceReceipts: [] };
  }
  const reference = await (dependencies.retainReference ?? retainReference)({ authority, origin: 'supplied', lyrics }, dependencies);
  return { references: addReference(structuredClone(references), reference), derivedReferenceReceipts: [receiptFor(reference, authority, null)] };
}

export async function finalizeDelegatedLyricReferences({ action, admission, planningReceipt, plannerResponse, references,
  derivedReferenceReceipts = [], extensionPlanningVersion = 0, observeOnly = false }, dependencies = {}) {
  const authority = validateDelegatedCompositionAuthority(structuredClone(admission?.authority));
  if (!same(action?.id, authority.actionId) || !same(action.songId, authority.songId)) fail('Lyric finalization must use the admitted action.');
  validateDelegatedPlanningReceipt(planningReceipt);
  if (planningReceipt.kind !== 'provider_planning' || planningReceipt.responseSha256 !== hash(plannerResponse)) fail('Lyric finalization requires the exact parsed planning response retained by this attempt.');
  const extending = ['append_occurrence', 'add_occurrence_parts'].includes(admission.scope.kind);
  const projected = extending ? compileExtensionPlanningProposal({ sourceDocument: admission.sourceDocument, scope: admission.scope, plannerResponse, contractVersion: extensionPlanningVersion }) : null;
  let musicalPlan = projected?.musicalPlan ?? structuredClone(plannerResponse?.musicalPlan), saved = structuredClone(references ?? []), receipts = structuredClone(derivedReferenceReceipts);
  if (!musicalPlan || typeof musicalPlan !== 'object') fail('Retain the complete planner response before binding its lyric references.');
  if (plannerResponse.draftLyrics != null && plannerResponse.draftLyrics !== '') {
    if (authority.lyricIntent?.suppliedLyricsSha256) fail('Supplied lyric text cannot be replaced by an unscoped new lyric draft.');
    const lyrics = text(plannerResponse.draftLyrics);
    const reference = await (dependencies.retainReference ?? retainReference)({ authority, origin: 'requested_draft', lyrics, planningReceipt, observeOnly }, dependencies);
    if (!reference) fail('The exact requested lyric reference is not retained yet; observation cannot create it.');
    saved = addReference(saved, reference); receipts = addReceipt(receipts, receiptFor(reference, authority, planningReceipt));
    let bound = false;
    for (const lyric of musicalPlan.lyrics ?? []) if (lyric.referenceId === 'new_lyrics') {
      Object.assign(lyric, { referenceId: reference.id, text: lyrics, sha256: reference.sha256, origin: 'requested_draft' }); bound = true;
    }
    if (!bound) fail('The requested lyric draft has no explicit placement binding in the retained Plan.');
  }
  musicalPlan = resolvePlanLyricPlacements(musicalPlan);
  for (const lyric of musicalPlan.lyrics ?? []) {
    const reference = saved.find(item => same(item.id, lyric.referenceId));
    if (!reference || reference.kind !== 'lyrics' || lyric.text !== reference.text || lyric.sha256 !== reference.sha256 || lyric.origin !== reference.origin) fail('Plan lyrics must match an actual immutable source reference byte for byte.');
  }
  if (authority.lyricIntent?.suppliedLyricsSha256 && musicalPlan.parts?.some(part => part.kind === 'vocal')
    && !musicalPlan.lyrics?.some(lyric => lyric.sha256 === authority.lyricIntent.suppliedLyricsSha256 && lyric.origin === 'supplied')) fail('A vocal Plan cannot silently omit the supplied lyric source.');
  return { musicalPlan, references: saved, derivedReferenceReceipts: receipts, ...(projected?.audit ? { extensionPlanningAudit: projected.audit } : {}) };
}
