import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { applyArrangementOperations } from './arrangement.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { assertSongRevisionPreservation } from './song-revision-guards.mjs';
import { rebindSongRootDependencies } from './song-root-dependencies.mjs';
import { supersedeAppliedProduction } from './production-archive.mjs';
import { appendSongPlanRevision, getSongPlan, getSongPlanPublication } from './song-plan-repository.mjs';
import { createSongPlanPublication } from './song-plan-publication.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = message => { throw new HttpError(409, 'conversation_arrangement_invalid', message); };
export const conversationMixEditSchema = { type: 'object', additionalProperties: false,
  properties: { targetKind: { type: 'string', enum: ['track', 'clip'] }, targetId: { type: 'string' },
    gainDb: { type: ['number', 'null'] }, pan: { type: ['number', 'null'] }, muted: { type: ['boolean', 'null'] }, timelineStartSeconds: { type: ['number', 'null'] } },
  required: ['targetKind', 'targetId', 'gainDb', 'pan', 'muted', 'timelineStartSeconds'] };

export function compileConversationArrangementAction({ raw, action, revision, audioContext }) {
  if (!revision.document.arrangement) fail('Add a real recording before changing its mix or position.');
  if (!Array.isArray(raw.mixEdits) || !raw.mixEdits.length || raw.mixEdits.length > 128) fail('A mix edit needs 1–128 exact clip or track changes.');
  const before = validateSongPlanDocument(revision.document), arrangement = before.arrangement, operations = [];
  const selected = audioContext?.selectedContext;
  const selectedAsset = selected?.kind === 'audio_asset' ? selected.id
    : ['audio_region', 'inspiration'].includes(selected?.kind) ? audioContext.regions.find(item => same(item.id, selected.id))?.sourceAssetId : null;
  for (const [index, edit] of raw.mixEdits.entries()) {
    if (!edit || Object.keys(edit).some(key => !conversationMixEditSchema.required.includes(key)) || !conversationMixEditSchema.required.every(key => Object.hasOwn(edit, key))) fail('The requested mix edit fields are incomplete.');
    const id = requireUuid(edit.targetId, 'mixEdit.targetId'), clip = arrangement.clips.find(item => same(item.id, id)), track = arrangement.tracks.find(item => same(item.id, id));
    if (edit.targetKind === 'clip' ? !clip : edit.targetKind !== 'track' || !track) fail('The requested mix target is not in this saved Song.');
    if (selectedAsset) {
      const targets = clip ? [clip] : arrangement.clips.filter(item => same(item.trackId, id));
      if (!targets.length || targets.some(item => !same(item.source.assetId, selectedAsset))) fail('The mix edit would affect recordings outside the selected source.');
    }
    const patch = {};
    for (const key of ['gainDb', 'pan', 'muted']) if (edit[key] !== null) patch[key] = edit[key];
    if (Object.keys(patch).length) operations.push({ id: stableUuid(`conversation-mix:${action.id}:${index}:levels`),
      type: edit.targetKind === 'clip' ? 'set_clip' : 'set_track', [edit.targetKind === 'clip' ? 'clipId' : 'trackId']: id, patch });
    if (edit.timelineStartSeconds !== null) {
      if (edit.targetKind !== 'clip' || typeof edit.timelineStartSeconds !== 'number' || !Number.isFinite(edit.timelineStartSeconds)
          || edit.timelineStartSeconds < 0 || edit.timelineStartSeconds > 1800) fail('Only an exact clip can move to a bounded timeline position.');
      operations.push({ id: stableUuid(`conversation-mix:${action.id}:${index}:position`), type: 'move_clip', clipId: id,
        timelineStartFrame: Math.round(edit.timelineStartSeconds * arrangement.renderSampleRateHz) });
    }
  }
  if (!operations.length || operations.length > 128) fail('The request must produce a bounded nonempty mix edit.');
  const document = structuredClone(before);
  document.arrangement = applyArrangementOperations(arrangement, operations);
  supersedeAppliedProduction(before, document, { baseRevisionId: revision.id });
  if (before.rootDependencies) document.rootDependencies = rebindSongRootDependencies(before, document);
  validateSongPlanDocument(document); assertSongRevisionPreservation(before, document);
  const publication = createSongPlanPublication({ songId: action.songId, operationId: action.id, baseRevisionId: action.baseRevisionId,
    candidateManifestHash: hash({ operations, document }), purpose: 'conversation_arrangement_edit' });
  return { ...action, input: { type: 'arrangement_edit', operations, document, publication },
    limitations: ['This changes the saved recording mix or placement. Original waveform assets are preserved; no performance is regenerated. Render the saved arrangement to audition the updated mix.'] };
}
export async function observeConversationArrangementAction(action, dependencies = {}) {
  const deps = { getSongPlanPublication, ...dependencies };
  const saved = await deps.getSongPlanPublication({ songId: action.songId, publication: action.input.publication });
  if (!saved) return { status: 'prepared' };
  if (hash(saved.publishedRevision?.document) !== hash(action.input.document)) fail('The edit publication differs from its saved command.');
  return { status: 'kept', keptRevisionId: saved.publishedRevision.id,
    presentInCurrentRevision: hash(saved.currentRevision?.document) === hash(action.input.document) };
}
export async function executeConversationArrangementAction(action, dependencies = {}) {
  const deps = { getSongPlanPublication, getSongPlan, appendSongPlanRevision, ...dependencies };
  const prior = await observeConversationArrangementAction(action, deps);
  if (prior.status === 'kept') return prior;
  const current = await deps.getSongPlan(action.songId);
  if (!same(current?.currentRevision?.id, action.baseRevisionId) || hash(current.currentRevision.document) !== action.sourceDocumentSha256) throw new HttpError(409, 'stale_plan_revision', 'The Song changed before this exact mix edit could be saved.');
  const result = await deps.appendSongPlanRevision({ songId: action.songId, baseRevisionId: action.baseRevisionId, document: action.input.document,
    origin: 'user_edit', summary: action.label, restoreFromRevisionId: null }, { publication: action.input.publication });
  if (result?.stale) {
    const recovered = await observeConversationArrangementAction(action, deps); if (recovered.status === 'kept') return recovered;
    throw new HttpError(409, 'stale_plan_revision', 'The Song changed before the mix edit was saved.');
  }
  if (!result?.publishedRevision?.id || result.invalidPlanAsset || result.invalidPlanContext) fail('The mix edit did not return its exact valid Song publication.');
  return observeConversationArrangementAction(action, deps);
}
