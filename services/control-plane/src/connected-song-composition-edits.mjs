import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { renderConnectedCompositionRange } from './connected-song.mjs';

const clone = value => structuredClone(value);
const digest = value => sha256Hex(stableJson(value));
const sameId = (left, right) => typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const operationFields = ['type', 'basePlanRevisionId', 'baseCompositionSha256', 'sectionInstanceId', 'partId', 'firstBar', 'barCount', 'changes', 'requestMessageId', 'explanation'];
const receiptFields = [...operationFields, 'eventIds', 'authorship', 'applicationState', 'proposalId', 'appliedPlanRevisionId'];
const rhythmFields = ['type', 'basePlanRevisionId', 'baseCompositionSha256', 'sectionInstanceId', 'partId', 'firstBar', 'barCount', 'changes', 'requestMessageId', 'explanation', 'eventIds', 'authorship', 'applicationState', 'proposalId', 'appliedPlanRevisionId'];

function invalid(message, status = 400) {
  throw new HttpError(status, status === 409 ? 'stale_plan_revision' : 'invalid_connected_song_composition', message);
}

function assert(condition, message, status = 400) {
  if (!condition) invalid(message, status);
}

function abcTitle(abc, fallback) {
  return abc.split(/\r?\n/).find(line => line.startsWith('T:'))?.slice(2) || fallback;
}

/** Rebuild every audition cache from the edited canonical v2 event graph. */
export function deriveConnectedCompositionRehearsal(composition) {
  const fullTitle = abcTitle(composition.rehearsal.abc, `${composition.title} · full connected draft`);
  const full = renderConnectedCompositionRange(composition, {
    firstBar: 1,
    barCount: composition.barCount,
    title: fullTitle
  });
  const sectionTunes = composition.sections.map(section => {
    const previous = composition.rehearsal.sectionTunes.find(item => sameId(item.sectionInstanceId, section.sectionInstanceId));
    const title = abcTitle(previous?.abc ?? '', `${composition.title} · ${section.name}`);
    const rendered = renderConnectedCompositionRange(composition, { firstBar: section.firstBar, barCount: section.barCount, title });
    return { sectionInstanceId: section.sectionInstanceId, abc: rendered.text, sha256: rendered.sha256 };
  });
  const transitions = composition.rehearsal.transitions.map(transition => {
    const title = abcTitle(transition.abc, transition.label);
    const rendered = renderConnectedCompositionRange(composition, { firstBar: transition.firstBar, barCount: transition.barCount, title });
    return { ...transition, abc: rendered.text, sha256: rendered.sha256 };
  });
  return { ...composition.rehearsal, abc: full.text, sha256: full.sha256, sectionTunes, transitions };
}

function normalizedReceipt(source) {
  assert(source && typeof source === 'object' && !Array.isArray(source), 'Connected-song composition edit receipt must be an object.');
  const rhythm = source.type === 'edit_connected_song_rhythm';
  assert(stableJson(Object.keys(source).sort()) === stableJson([...(rhythm ? rhythmFields : receiptFields)].sort()), 'Connected-song composition edit receipt has missing or unsupported fields.');
  assert(source.type === 'edit_connected_song_pitches' || rhythm, 'Unsupported connected-song composition edit operation.');
  const noun = rhythm ? 'rhythm edit' : 'pitch edit';
  for (const field of ['basePlanRevisionId', 'sectionInstanceId', 'partId', 'requestMessageId']) {
    assert(typeof source[field] === 'string' && uuidPattern.test(source[field]), `Connected-song ${noun} ${field} must be a UUID.`);
  }
  assert(typeof source.baseCompositionSha256 === 'string' && /^[a-f0-9]{64}$/.test(source.baseCompositionSha256), `Connected-song ${noun} must bind the exact base composition.`);
  assert(Number.isSafeInteger(source.firstBar) && source.firstBar >= 1
    && Number.isSafeInteger(source.barCount) && source.barCount >= 1, 'Connected-song pitch edit must name a positive whole-bar range.');
  assert(Array.isArray(source.changes) && source.changes.length >= 1 && source.changes.length <= 128, `Connected-song ${noun} must contain 1 through 128 changes.`);
  const ids = new Set();
  const changes = source.changes.map((change, index) => {
    const expectedFields = rhythm ? ['eventId', 'beforeStart16th', 'beforeDuration16ths', 'afterStart16th', 'afterDuration16ths'] : ['eventId', 'beforeMidi', 'afterMidi'];
    assert(change && typeof change === 'object' && !Array.isArray(change)
      && stableJson(Object.keys(change).sort()) === stableJson(expectedFields.sort()), `Connected-song ${noun} change ${index + 1} has missing or unsupported fields.`);
    assert(typeof change.eventId === 'string' && uuidPattern.test(change.eventId), `Connected-song pitch edit change ${index + 1} must target a stable event UUID.`);
    const key = change.eventId.toLowerCase();
    assert(!ids.has(key), 'A connected-song pitch edit may change each event only once.');
    ids.add(key);
    if (!rhythm) {
      assert(Number.isSafeInteger(change.beforeMidi) && change.beforeMidi >= 24 && change.beforeMidi <= 96
        && Number.isSafeInteger(change.afterMidi) && change.afterMidi >= 24 && change.afterMidi <= 96
        && change.beforeMidi !== change.afterMidi, `Connected-song pitch edit change ${index + 1} must be a real MIDI pitch change in 24–96.`);
      return { eventId: change.eventId.toLowerCase(), beforeMidi: change.beforeMidi, afterMidi: change.afterMidi };
    }
    assert(Number.isSafeInteger(change.beforeStart16th) && change.beforeStart16th >= 0
      && Number.isSafeInteger(change.beforeDuration16ths) && change.beforeDuration16ths >= 1
      && Number.isSafeInteger(change.afterStart16th) && change.afterStart16th >= 0
      && Number.isSafeInteger(change.afterDuration16ths) && change.afterDuration16ths >= 1
      && (change.afterStart16th !== change.beforeStart16th || change.afterDuration16ths !== change.beforeDuration16ths), `Connected-song rhythm edit change ${index + 1} must record original and changed within-bar timing.`);
    return { ...clone(change), eventId: change.eventId.toLowerCase() };
  });
  assert(Array.isArray(source.eventIds) && source.eventIds.length === changes.length
    && stableJson(source.eventIds.map(id => id.toLowerCase()).sort()) === stableJson(changes.map(change => change.eventId).sort()), 'Connected-song pitch edit event IDs must enumerate each changed event exactly once.');
  assert(source.authorship === 'model_assisted', `Connected-song ${noun} must retain model-assisted authorship.`);
  assert(['proposal', 'applied'].includes(source.applicationState), 'Connected-song pitch edit disposition is invalid.');
  if (source.applicationState === 'proposal') assert(source.proposalId === null && source.appliedPlanRevisionId === null, 'A proposed pitch edit cannot claim an Apply receipt.');
  else assert(typeof source.proposalId === 'string' && uuidPattern.test(source.proposalId)
    && typeof source.appliedPlanRevisionId === 'string' && uuidPattern.test(source.appliedPlanRevisionId), 'An applied pitch edit must identify its proposal and Plan revision.');
  assert(typeof source.explanation === 'string' && source.explanation.trim().length > 0 && source.explanation.length <= 500, `Connected-song ${noun} explanation is invalid.`);
  return {
    ...clone(source),
    basePlanRevisionId: source.basePlanRevisionId.toLowerCase(),
    sectionInstanceId: source.sectionInstanceId.toLowerCase(),
    partId: source.partId.toLowerCase(),
    requestMessageId: source.requestMessageId.toLowerCase(),
    changes,
    eventIds: changes.map(change => change.eventId)
  };
}

function applyReceiptToComposition(composition, receipt) {
  const operation = normalizedReceipt(receipt);
  assert(operation.baseCompositionSha256 === digest(composition), 'Connected-song pitch edit is stale against its exact base composition.', 409);
  const section = composition.sections.find(item => sameId(item.sectionInstanceId, operation.sectionInstanceId));
  assert(section && operation.firstBar === section.firstBar && operation.barCount === section.barCount, 'Connected-song pitch edit must stay inside its exact selected Plan occurrence.');
  const part = composition.parts.find(item => sameId(item.id, operation.partId));
  assert(part && section.partIds.some(id => sameId(id, part.id)), 'Connected-song pitch edit targets a part outside the selected section occurrence.');
  const lastBar = operation.firstBar + operation.barCount - 1;
  const tracks = composition.score.tracks.filter(track => sameId(track.partId, part.id));
  assert(tracks.length === 1, 'Connected-song pitch edit part does not map to exactly one score track.');
  const byId = new Map(composition.score.events.map(event => [event.eventId.toLowerCase(), event]));
  for (const change of operation.changes) {
    const event = byId.get(change.eventId);
    assert(event && (operation.type === 'edit_connected_song_rhythm' ? ['note', 'rest'].includes(event.kind) : event.kind === 'note'), `Edit target ${change.eventId} has an unsupported event kind.`);
    assert(sameId(event.sectionInstanceId, section.sectionInstanceId) && sameId(event.partId, part.id)
      && event.bar >= operation.firstBar && event.bar <= lastBar, `Pitch edit target ${change.eventId} is outside the selected part and occurrence range.`);
    if (operation.type === 'edit_connected_song_rhythm') {
      assert(event.start16th === change.beforeStart16th && event.duration16ths === change.beforeDuration16ths,
      `Rhythm edit target ${change.eventId} no longer matches its immutable source event receipt.`, 409);
    } else assert(event.midi === change.beforeMidi, `Pitch edit target ${change.eventId} no longer has its recorded source pitch.`, 409);
  }
  if (operation.type === 'edit_connected_song_rhythm') {
    const changes = new Map(operation.changes.map(item => [item.eventId, item]));
    const grid = composition.score.ticksPerBar;
    assert(Number.isSafeInteger(grid) && grid > 0, 'Rhythm edit requires the canonical score ticksPerBar bound.');
    for (const change of operation.changes) assert(change.afterStart16th + change.afterDuration16ths <= grid, 'Rhythm edit timing must stay inside the bar meter grid.');
    const candidates = composition.score.events.filter(event => sameId(event.partId, part.id) && sameId(event.sectionInstanceId, section.sectionInstanceId) && event.bar >= operation.firstBar && event.bar <= lastBar)
      .map(event => changes.has(event.eventId.toLowerCase()) ? { ...event, start16th: changes.get(event.eventId.toLowerCase()).afterStart16th, duration16ths: changes.get(event.eventId.toLowerCase()).afterDuration16ths } : event)
      .sort((a, b) => a.bar - b.bar || a.start16th - b.start16th);
    for (let index = 1; index < candidates.length; index += 1) {
      const previous = candidates[index - 1]; const current = candidates[index];
      assert(previous.bar !== current.bar || previous.start16th + previous.duration16ths <= current.start16th, 'Rhythm edit creates overlapping events in the selected part.');
    }
  }
  const changed = clone(composition);
  const edits = new Map(operation.changes.map(item => [item.eventId, item]));
  changed.score.events = changed.score.events.map(event => {
    const edit = edits.get(event.eventId.toLowerCase());
    return !edit ? event : operation.type === 'edit_connected_song_rhythm'
      ? { ...event, start16th: edit.afterStart16th, duration16ths: edit.afterDuration16ths }
      : { ...event, midi: edit.afterMidi };
  });
  changed.score.editProvenance.push(clone(receipt));
  changed.reviewState = 'review_required';
  changed.rehearsal = deriveConnectedCompositionRehearsal(changed);
  return changed;
}

/** Replay import and every immutable event edit for ordinary Plan validation. */
export function replayConnectedSongCompositionEdits(importedComposition, receipts) {
  assert(Array.isArray(receipts) && receipts.length <= 256, 'Connected-song composition edit history must contain at most 256 entries.');
  const seenMessages = new Set();
  let current = clone(importedComposition);
  for (const receiptValue of receipts) {
    const receipt = normalizedReceipt(receiptValue);
    assert(!seenMessages.has(receipt.requestMessageId), 'A connected-song composition edit request may appear only once.');
    seenMessages.add(receipt.requestMessageId);
    current = applyReceiptToComposition(current, receipt);
  }
  return current;
}

/** Compile a model pitch suggestion into an exact, proposal-first operation. */
export function compileConnectedSongPitchEdit(document, rawOperation, context, requestMessageId) {
  const composition = document?.composition;
  const selection = context?.compositionSelection;
  const snapshot = context?.compositionContext;
  assert(context?.kind === 'section_instance' && composition?.schemaVersion === 2
    && typeof context.basePlanRevisionId === 'string' && uuidPattern.test(context.basePlanRevisionId), 'Connected-song pitch edits require a selected occurrence and exact base Plan revision.', 409);
  assert(selection && snapshot?.schemaVersion === 2 && snapshot.selectionSha256 === digest(selection)
    && stableJson(snapshot.selection) === stableJson(selection), 'Connected-song pitch edit selection does not match its frozen composition context.', 409);
  assert(snapshot.basePlanRevisionId?.toLowerCase() === context.basePlanRevisionId.toLowerCase()
    && snapshot.baseCompositionSha256 === digest(composition), 'Connected-song pitch edit context is stale against its Plan revision.', 409);
  const { contextSha256, ...unsignedSnapshot } = snapshot;
  assert(contextSha256 === digest(unsignedSnapshot), 'Connected-song pitch edit composition context failed its integrity check.');
  const section = composition.sections.find(item => sameId(item.sectionInstanceId, selection.sectionInstanceId));
  assert(section && section.firstBar === selection.firstBar && section.barCount === selection.barCount
    && section.firstBar === rawOperation.firstBar && section.barCount === rawOperation.barCount
    && sameId(section.sectionInstanceId, rawOperation.sectionInstanceId), 'Connected-song pitch edit must cover exactly the selected Plan occurrence.');
  const part = composition.parts.find(item => sameId(item.id, rawOperation.partId));
  assert(part && section.partIds.some(id => sameId(id, part.id)), 'Connected-song pitch edit part is not present in the selected occurrence.');
  if (selection.partId) assert(sameId(selection.partId, part.id), 'Connected-song pitch edit escaped the selected part.');
  const hardLocked = document.sectionDefinitions.find(item => sameId(item.id, document.sectionInstances.find(instance => sameId(instance.id, section.sectionInstanceId))?.sectionDefinitionId));
  const instance = document.sectionInstances.find(item => sameId(item.id, section.sectionInstanceId));
  assert(hardLocked?.preserveState !== 'hard_lock' && instance?.preserveMelody !== true, 'The selected occurrence is locked against pitch edits.', 409);
  const selectedIds = new Set((snapshot.selectedEvents || snapshot.events || []).map(event => event.eventId.toLowerCase()));
  const changes = rawOperation.changes.map(change => {
    assert(change && uuidPattern.test(change.eventId || ''), 'Connected-song pitch edit must use a stable event ID from the selected composition context.');
    const event = composition.score.events.find(item => sameId(item.eventId, change.eventId));
    assert(event && selectedIds.has(event.eventId.toLowerCase()) && sameId(event.partId, part.id)
      && sameId(event.sectionInstanceId, section.sectionInstanceId), 'Connected-song pitch edit target is outside the selected part and occurrence.');
    assert(event.kind === 'note' && Number.isSafeInteger(change.midi) && change.midi >= 24 && change.midi <= 96 && change.midi !== event.midi,
      'Connected-song pitch edits may change existing note events only, to a different MIDI pitch in 24–96.');
    return { eventId: event.eventId.toLowerCase(), beforeMidi: event.midi, afterMidi: change.midi };
  });
  const operation = {
    type: 'edit_connected_song_pitches',
    basePlanRevisionId: context.basePlanRevisionId.toLowerCase(),
    baseCompositionSha256: digest(composition),
    sectionInstanceId: section.sectionInstanceId.toLowerCase(),
    partId: part.id.toLowerCase(),
    firstBar: section.firstBar,
    barCount: section.barCount,
    changes,
    eventIds: changes.map(change => change.eventId),
    requestMessageId: requestMessageId.toLowerCase(),
    explanation: rawOperation.explanation,
    authorship: 'model_assisted',
    applicationState: 'proposal',
    proposalId: null,
    appliedPlanRevisionId: null
  };
  const afterDocument = clone(document);
  afterDocument.composition = applyReceiptToComposition(composition, operation);
  return { operation, afterDocument };
}

/** Compile a model timing suggestion into an exact, proposal-first receipt. */
export function compileConnectedSongRhythmEdit(document, rawOperation, context, requestMessageId) {
  const composition = document?.composition;
  const selection = context?.compositionSelection;
  const snapshot = context?.compositionContext;
  assert(context?.kind === 'section_instance' && composition?.schemaVersion === 2
    && typeof context.basePlanRevisionId === 'string' && uuidPattern.test(context.basePlanRevisionId), 'Connected-song rhythm edits require a selected occurrence and exact base Plan revision.', 409);
  assert(selection && snapshot?.schemaVersion === 2 && snapshot.selectionSha256 === digest(selection)
    && stableJson(snapshot.selection) === stableJson(selection), 'Connected-song rhythm edit selection does not match its frozen composition context.', 409);
  assert(snapshot.basePlanRevisionId?.toLowerCase() === context.basePlanRevisionId.toLowerCase()
    && snapshot.baseCompositionSha256 === digest(composition), 'Connected-song rhythm edit context is stale against its Plan revision.', 409);
  const { contextSha256, ...unsignedSnapshot } = snapshot;
  assert(contextSha256 === digest(unsignedSnapshot), 'Connected-song rhythm edit composition context failed its integrity check.');
  const section = composition.sections.find(item => sameId(item.sectionInstanceId, selection.sectionInstanceId));
  assert(section && section.firstBar === selection.firstBar && section.barCount === selection.barCount
    && section.firstBar === rawOperation.firstBar && section.barCount === rawOperation.barCount
    && sameId(section.sectionInstanceId, rawOperation.sectionInstanceId), 'Connected-song rhythm edit must cover exactly the selected Plan occurrence.');
  const part = composition.parts.find(item => sameId(item.id, rawOperation.partId));
  assert(part && section.partIds.some(id => sameId(id, part.id)), 'Connected-song rhythm edit part is not present in the selected occurrence.');
  if (selection.partId) assert(sameId(selection.partId, part.id), 'Connected-song rhythm edit escaped the selected part.');
  const instance = document.sectionInstances.find(item => sameId(item.id, section.sectionInstanceId));
  const definition = document.sectionDefinitions.find(item => sameId(item.id, instance?.sectionDefinitionId));
  assert(definition?.preserveState !== 'hard_lock' && instance?.preserveMelody !== true, 'The selected occurrence is locked against rhythm edits.', 409);
  const selectedIds = new Set((snapshot.selectedEvents || snapshot.events || []).map(event => event.eventId.toLowerCase()));
  const grid = composition.score.ticksPerBar;
  assert(Number.isSafeInteger(grid) && grid > 0, 'Rhythm edit requires the canonical score ticksPerBar bound.');
  const changes = rawOperation.changes.map(change => {
    assert(change && uuidPattern.test(change.eventId || ''), 'Connected-song rhythm edit must use a stable event ID from the selected composition context.');
    const event = composition.score.events.find(item => sameId(item.eventId, change.eventId));
    assert(event && selectedIds.has(event.eventId.toLowerCase()) && sameId(event.partId, part.id)
      && sameId(event.sectionInstanceId, section.sectionInstanceId)
      && event.bar >= section.firstBar && event.bar < section.firstBar + section.barCount,
    'Connected-song rhythm edit target is outside the selected part and occurrence.');
    assert(['note', 'rest'].includes(event.kind), 'Connected-song rhythm edits may change note/rest timing only.');
    assert(Number.isSafeInteger(change.start16th) && change.start16th >= 0
      && Number.isSafeInteger(change.duration16ths) && change.duration16ths >= 1
      && change.start16th + change.duration16ths <= grid
      && (change.start16th !== event.start16th || change.duration16ths !== event.duration16ths),
    'Connected-song rhythm edits must change timing within the selected bar meter grid.');
    return { eventId: event.eventId.toLowerCase(), beforeStart16th: event.start16th, beforeDuration16ths: event.duration16ths,
      afterStart16th: change.start16th, afterDuration16ths: change.duration16ths };
  });
  const operation = {
    type: 'edit_connected_song_rhythm', basePlanRevisionId: context.basePlanRevisionId.toLowerCase(),
    baseCompositionSha256: digest(composition), sectionInstanceId: section.sectionInstanceId.toLowerCase(),
    partId: part.id.toLowerCase(), firstBar: section.firstBar, barCount: section.barCount,
    changes, eventIds: changes.map(change => change.eventId), requestMessageId: requestMessageId.toLowerCase(),
    explanation: rawOperation.explanation, authorship: 'model_assisted', applicationState: 'proposal',
    proposalId: null, appliedPlanRevisionId: null
  };
  const afterDocument = clone(document);
  afterDocument.composition = applyReceiptToComposition(composition, operation);
  return { operation, afterDocument };
}

/** Exact proposal and Apply replay check; no model-supplied afterDocument is trusted. */
export function validateStoredConnectedSongPitchEdit({ beforeDocument, afterDocument, operation, baseRevisionId }) {
  assert(beforeDocument?.composition?.schemaVersion === 2 && afterDocument?.composition?.schemaVersion === 2
    && operation?.type === 'edit_connected_song_pitches', 'Connected-song pitch edit is not bound to a v2 Plan composition.', 409);
  const receipt = normalizedReceipt({
    ...operation,
    eventIds: operation.eventIds,
    authorship: 'model_assisted',
    applicationState: 'proposal',
    proposalId: null,
    appliedPlanRevisionId: null
  });
  assert(baseRevisionId && sameId(receipt.basePlanRevisionId, baseRevisionId), 'Connected-song pitch edit does not match its stored base Plan revision.', 409);
  const expected = clone(beforeDocument);
  expected.composition = applyReceiptToComposition(beforeDocument.composition, receipt);
  assert(stableJson(expected) === stableJson(afterDocument), 'The saved connected-song pitch edit does not replay exactly from its base Plan revision.', 409);
  return true;
}

/** Exact proposal and Apply replay check for a connected-song rhythm receipt. */
export function validateStoredConnectedSongRhythmEdit({ beforeDocument, afterDocument, operation, baseRevisionId }) {
  assert(beforeDocument?.composition?.schemaVersion === 2 && afterDocument?.composition?.schemaVersion === 2
    && operation?.type === 'edit_connected_song_rhythm', 'Connected-song rhythm edit is not bound to a v2 Plan composition.', 409);
  const receipt = normalizedReceipt({ ...operation, eventIds: operation.eventIds, authorship: 'model_assisted',
    applicationState: 'proposal', proposalId: null, appliedPlanRevisionId: null });
  assert(baseRevisionId && sameId(receipt.basePlanRevisionId, baseRevisionId), 'Connected-song rhythm edit does not match its stored base Plan revision.', 409);
  const expected = clone(beforeDocument);
  expected.composition = applyReceiptToComposition(beforeDocument.composition, receipt);
  assert(stableJson(expected) === stableJson(afterDocument), 'The saved connected-song rhythm edit does not replay exactly from its base Plan revision.', 409);
  return true;
}

export function markConnectedSongEditApplied(document, operation, proposalId, revisionId) {
  const entry = document?.composition?.score?.editProvenance?.find(item => sameId(item.requestMessageId, operation?.requestMessageId));
  assert(entry && entry.applicationState === 'proposal' && sameId(entry.basePlanRevisionId, operation.basePlanRevisionId), 'Connected-song edit disposition no longer matches the proposal being applied.', 409);
  entry.applicationState = 'applied';
  entry.proposalId = proposalId;
  entry.appliedPlanRevisionId = revisionId;
}
