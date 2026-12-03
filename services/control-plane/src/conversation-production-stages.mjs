import { HttpError, requireUuid, stableUuid } from './domain.mjs';
import { conversationAudioHash as hash, compileConversationAudioAction } from './conversation-audio-contract.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { assertSongRevisionPreservation } from './song-revision-guards.mjs';
import { publicConversationScoreCoverage } from './conversation-score-coverage.mjs';

const clone = value => structuredClone(value);
const fail = message => { throw new HttpError(409, 'conversation_production_invalid', message); };
const bounded = document => {
  const checked = validateSongPlanDocument(clone(document));
  if (Buffer.byteLength(JSON.stringify(checked)) > 512 * 1024) fail('Narrow this request to a smaller staged Song change.');
  return checked;
};
const fullSongRole = role => typeof role === 'string'
  && !/\b(?:only|isolated|stem|part|audition|riff|solo)\b/i.test(role)
  && (/^(?:song|whole song|full song|complete song)$/i.test(role.trim())
    || /\b(?:complete|full|whole)\b[\s\S]{0,120}\b(?:song|mix)\b/i.test(role));

/** Compile the ordinary producer response into the existing staged-production
 * service. The validated Song commands, not prose or a parallel composer, own
 * the document stage. Child requests are all revision-pinned before dispatch.
 * New sibling audio is deliberately not invented as an available source.
 */
export function compileConversationProductionStages({ raw, compiled, compilation, song, revision, request,
  requestMessageId, createdAt, identity = null, audioContext, references = [], providerUsage = null, providerDeployment = null }) {
  const list = Array.isArray(raw) ? raw : [raw];
  if (!list.length || list.length > 4) fail('Combine one to four supported audio actions in a request.');
  if (!compiled || hash(compiled.beforeDocument) !== hash(validateSongPlanDocument(clone(revision.document)))) fail('The musical edit must be compiled against this exact saved Song.');
  const id = stableUuid(`conversation-audio-action:${requestMessageId}`), baseRevisionId = requireUuid(revision.id, 'baseRevisionId');
  const source = { songId: requireUuid(song.id, 'songId'), projectId: requireUuid(song.projectId, 'projectId'), baseRevisionId,
    document: clone(revision.document), references: clone(references), executionIdentity: identity?.subject ? { subject: String(identity.subject) } : null };
  if (source.executionIdentity && (source.executionIdentity.subject.length > 512 || /[\u0000-\u001f\u007f]/.test(source.executionIdentity.subject))) fail('The authenticated owner identity is invalid.');
  let document = bounded(compiled.afterDocument);
  assertSongRevisionPreservation(source.document, document);
  const nodes = [{ operationId: stableUuid(`production-document-stage:${id}`), kind: 'edit_song_document',
    dependencies: [], mandatory: true, inputDocumentHash: hash(source.document), expectedDocumentHash: hash(document),
    command: { compiler: 'coproducer', compilation: clone(compilation), operations: clone(compiled.operations), summary: compiled.summary, document: clone(document) } }];
  const blockers = [], limitations = [];
  // Only server-compiled commands can establish that these notes are a new
  // delegated draft. This is not a model field, approval flag, or client input.
  // The score adapter independently checks the exact blank source, operation
  // hashes/provenance and current staged composition before interpreting it.
  const scoreRealizationContext = { sourceDocument: clone(source.document), operations: clone(compiled.operations),
    requestMessageId: requireUuid(requestMessageId, 'requestMessageId') };
  const initialScoreDraft = compiled.operations.length === 1 && compiled.operations[0].type === 'draft_song_composition';
  for (const [index, item] of list.entries()) {
    const context = { ...audioContext, arrangement: clone(document.arrangement ?? audioContext.arrangement ?? null) };
    // An initial written draft and its requested recording are the same musical
    // work. Do not let an old/provider-selected text route quietly ignore those
    // notes. Unsupported score coverage blocks here; it never falls back to text.
    const useDraftScore = initialScoreDraft && item?.kind === 'generate_recording';
    const normalizeFullRole = initialScoreDraft && ['generate_recording', 'generate_score_recording'].includes(item?.kind)
      && fullSongRole(item.requestedRole);
    const effectiveRaw = useDraftScore || normalizeFullRole ? { ...item,
      ...(useDraftScore ? { kind: 'generate_score_recording' } : {}), ...(normalizeFullRole ? { requestedRole: 'whole song' } : {}) } : item;
    const child = compileConversationAudioAction({ raw: effectiveRaw,
      song, revision: { ...revision, document }, request,
      requestMessageId: stableUuid(`production-child-request:${id}:${index}`), audioContext: context, references,
      providerUsage: null, providerDeployment: null, scoreRealizationContext: clone(scoreRealizationContext) });
    if (useDraftScore || normalizeFullRole) child.realizationContext = { ...(child.realizationContext ?? {}), adapterRouting: {
      requestedKind: item.kind, effectiveKind: 'generate_score_recording', reason: 'initial_draft_canonical_score',
      originalRequestedRole: item.requestedRole, effectiveRequestedRole: effectiveRaw.requestedRole,
      requestMessageId: scoreRealizationContext.requestMessageId, sourceDocumentSha256: hash(source.document),
      operationsSha256: hash(compiled.operations) } };
    child.requestMessageId = requestMessageId;
    child.createdAt = createdAt;
    // This is an explicit two-input binding: the saved root gates execution,
    // and the staged document is the musical input used by the child compiler.
    child.sourceDocumentSha256 = hash(source.document);
    child.compiledDocumentSha256 = hash(document);
    delete child.contentSha256;
    child.contentSha256 = hash(child);
    const operationId = stableUuid(`production-audio-stage:${id}:${index}`), previous = nodes.at(-1).operationId;
    if (child.input?.type === 'arrangement_edit') {
      // Reuse its pure validated command. Never call its independently writing
      // executor from a mixed graph or publish a partial request as completed.
      document = bounded(child.input.document);
      assertSongRevisionPreservation(source.document, document);
      nodes.push({ operationId, kind: 'edit_song_document', dependencies: [previous], mandatory: true,
        inputDocumentHash: child.compiledDocumentSha256, expectedDocumentHash: hash(document),
        command: { compiler: 'arrangement', operations: clone(child.input.operations), summary: child.label, document: clone(document) } });
    } else {
      if (child.kind === 'blocked') blockers.push({ operationId, code: 'child_blocked', message: child.blocker });
      if (child.input?.preparation) blockers.push({ operationId, code: 'source_preparation_required',
        message: 'The source needs a saved transcription before this combined request. Prepare that source first; the musical draft is retained.' });
      if (child.planScope) blockers.push({ operationId, code: 'selected_plan_binding',
        message: 'Use the occurrence-bound Plan audition separately. This combined request cannot discard or silently rebind its section linkage.' });
      if (!['generation', 'waveform', 'transform', 'contextual_part'].includes(child.input?.type) && child.kind !== 'blocked') blockers.push({ operationId, code: 'adapter_unavailable', message: 'This audio operation is not yet connected to mixed publication.' });
      nodes.push({ operationId, kind: child.kind, dependencies: [previous], mandatory: true,
        compiledDocumentHash: hash(document), action: child, actionHash: hash(child) });
    }
    limitations.push(...child.limitations);
  }
  // A command after an audio stage cannot predetermine a document without that
  // new recording. Require all pure edits before audio; never drop an output.
  let audioSeen = false;
  for (const node of nodes) {
    if (node.action) audioSeen = true;
    else if (audioSeen) blockers.push({ operationId: node.operationId, code: 'command_after_audio',
      message: 'Place all existing-recording edits before new audio in this request. Editing a newly generated recording needs its saved result first.' });
  }
  const audioChildren = nodes.filter(node => node.action);
  const scoreCoverage = audioChildren.length === 1 ? publicConversationScoreCoverage(audioChildren[0].action.scoreCoverage) : null;
  const action = { schemaVersion: 1, id, songId: source.songId, requestMessageId, idempotencyKey: request.requestKey,
    baseRevisionId, sourceDocumentSha256: hash(source.document), kind: 'production_stages',
    label: String(compiled.summary || 'Develop this Song').slice(0, 160),
    plan: ['Save the requested musical edits as a reversible draft.', ...list.map(item => item.label).slice(0, 4), 'Keep the complete result together after listening.'],
    requestedRole: 'combined Song work', tempoBpm: null, timelineStartSeconds: 0,
    status: blockers.length ? 'blocked' : 'prepared', ...(blockers.length ? {blocker:blockers[0].message} : {}), accepted: false, createdAt, providerUsage, providerDeployment,
    limitations: [...new Set([...limitations, 'Every required child must save successfully before this combined request can be kept. Saved intermediate material remains available if a later child fails.',
      'Each audio child uses only its stated text, notation or saved waveform inputs. A shared Song, dependency edge or source ID does not prove joint waveform conditioning or exact score adherence.'])],
    ...(scoreCoverage ? { scoreCoverage } : {}),
    children: audioChildren.map(node => ({ operationId: node.operationId, label: node.action.label, kind: node.kind,
      status: node.action.kind === 'blocked' ? 'blocked' : 'pending', blocker: node.action.blocker ?? null,
      ...(publicConversationScoreCoverage(node.action.scoreCoverage) ? { scoreCoverage: publicConversationScoreCoverage(node.action.scoreCoverage) } : {}) })),
    input: { type: 'production_stages', candidateId: id } };
  const specification = { schemaVersion: 1, source, requestHash: hash({ request, raw, operations: compiled.operations }),
    nodes, blockers, action: clone(action) };
  action.contentSha256 = hash({ action, specificationHash: hash(specification) });
  return { action, specification };
}

export function conversationProductionStageState(record) {
  const children = record.graph.nodes.filter(node => node.action).map(node => {
    const state = record.nodes[node.operationId];
    const scoreCoverage = publicConversationScoreCoverage(node.action.scoreCoverage);
    return { operationId: node.operationId, label: node.action.label, kind: node.kind, status: state.status,
      ...(scoreCoverage ? { scoreCoverage } : {}),
      ...(state.output?.audio ? { output: clone(state.output.audio) } : {}), blocker: state.error?.message ?? null };
  });
  const saved = children.filter(child => child.output);
  const status = { blocked: 'blocked', pending: 'prepared', running: 'running', editable_ready: 'succeeded',
    failed: 'failed', outcome_unknown: 'outcome_unknown', cancelled: 'cancelled', stale: 'blocked',
    publication_pending: 'outcome_unknown', saved: 'kept' }[record.phase] ?? 'outcome_unknown';
  return { status, stage: record.phase === 'editable_ready' ? 'candidate_saved' : 'production_stages', children,
    outputs: saved.map(child => ({ ...child.output, label: child.label, operationId: child.operationId })),
    // Backward compatibility only for a genuinely single child. Multiple
    // outputs must never masquerade as a chosen single recording.
    ...(saved.length === 1 && children.length === 1 ? { output: saved[0].output } : {}),
    requiredChildren: children.length, completedChildren: saved.length, draftSaved: true,
    canContinue: ['pending', 'running', 'outcome_unknown'].includes(record.phase),
    blocker: record.runtimeBlocker?.message ?? record.graph.blockers[0]?.message ?? children.find(child => child.blocker)?.blocker
      ?? (record.phase === 'stale' ? 'The Song changed. This candidate and its saved recordings remain available; nothing was rebased.' : null),
    ...(record.publication?.revisionId ? { keptRevisionId: record.publication.revisionId } : {}),
    ...(record.presentInCurrentRevision !== undefined ? { presentInCurrentRevision: record.presentInCurrentRevision } : {}) };
}
