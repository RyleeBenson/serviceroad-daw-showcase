import { HttpError, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { deriveCompositionRehearsal, projectVoicingChangesToScore } from './composition-score.mjs';
import { harmonyVoicingMatchesSymbol } from './composition-harmony.mjs';
import { RENDERER_CAPABILITY_POLICY } from './renderer-snapshot.mjs';

export { harmonyVoicingMatchesSymbol };

const musicalOperationTypes = new Set([
  'replace_composition_phrase',
  'change_composition_rhythm',
  'replace_instrument_role_phrase',
  'change_composition_harmony',
  'change_composition_voicing'
]);

function editError(message, status = 502) {
  throw new HttpError(status, status === 409 ? 'composition_context_unavailable' : 'coproducer_response_invalid', message);
}

function contextError(message) {
  editError(message, 409);
}

export function isBoundedCompositionOperation(type) {
  return musicalOperationTypes.has(type);
}

export function isInitialCompositionOperation(type) {
  return type === 'draft_song_composition';
}

/** Keep occurrence-only form edits from separating a saved score from its Plan. */
export function assertScoredOccurrenceReorderSupported(document) {
  if (!document?.composition) return;
  throw new HttpError(409, 'composition_form_edit_unsupported',
    'Reordering a scored section requires moving its notes, harmony, tempo changes, and section anchors together. This occurrence-only operation cannot safely reorder the saved composition.');
}

function draftObject(value, path, allowedFields) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) editError(`${path} must be an object.`);
  const unknown = Object.keys(value).filter(key => !allowedFields.includes(key));
  if (unknown.length) editError(`${path} contains unsupported fields: ${unknown.join(', ')}.`);
  return value;
}

function draftText(value, path, maximum, { allowEmpty = false } = {}) {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim()) || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) {
    editError(`${path} must be plain text no longer than ${maximum} characters.`);
  }
  return value;
}

function draftInteger(value, path, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) editError(`${path} must be an integer from ${minimum} to ${maximum}.`);
  return value;
}

function greatestCommonDivisor(left, right) {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b) [a, b] = [b, a % b];
  return a || 1n;
}

function addRational(left, right) {
  const numerator = left.numerator * right.denominator + right.numerator * left.denominator;
  const denominator = left.denominator * right.denominator;
  const divisor = greatestCommonDivisor(numerator, denominator);
  return { numerator: numerator / divisor, denominator: denominator / divisor };
}

function exactDraftDuration(tempoMap, meter, barCount) {
  let total = { numerator: 0n, denominator: 1n };
  for (let index = 0; index < tempoMap.length; index += 1) {
    const event = tempoMap[index];
    const nextBar = tempoMap[index + 1]?.bar ?? barCount + 1;
    const bars = BigInt(nextBar - event.bar);
    const part = {
      numerator: bars * BigInt(meter.numerator) * 240n,
      denominator: BigInt(meter.denominator) * BigInt(event.bpm)
    };
    const divisor = greatestCommonDivisor(part.numerator, part.denominator);
    total = addRational(total, { numerator: part.numerator / divisor, denominator: part.denominator / divisor });
  }
  if (total.numerator > BigInt(Number.MAX_SAFE_INTEGER) || total.denominator > BigInt(Number.MAX_SAFE_INTEGER)) editError('The initial composition duration exceeds exact Plan storage limits.');
  return { numerator: Number(total.numerator), denominator: Number(total.denominator) };
}

function isSupportedDraftKey(value) {
  return /^(?:C|G|D|A|E|B|F#|C#|F|Bb|Eb|Ab|Db|Gb|Cb|Am|Em|Bm|F#m|C#m|G#m|D#m|A#m|Dm|Gm|Cm|Fm|Bbm|Ebm|Abm)$/.test(value);
}

function draftTrackEventBar(events, bar, ticksPerBar) {
  const selected = events.filter(event => event.bar === bar).sort((left, right) => left.start16th - right.start16th);
  let cursor = 0;
  for (const event of selected) {
    if (event.start16th !== cursor) editError(`Track events in bar ${bar} must cover the entire bar without gaps or overlaps.`);
    cursor += event.duration16ths;
  }
  if (!selected.length || cursor !== ticksPerBar) editError(`Track events in bar ${bar} must total exactly ${ticksPerBar} 16th-note ticks.`);
  return selected;
}

/** Compile the first Song-level draft into the same canonical composition document used by bounded edits. */
export function applyDraftSongComposition(sourceDocument, document, operation, { context, requestMessageId }) {
  if (context?.kind !== 'song' || typeof context.basePlanRevisionId !== 'string'
      || !/^[0-9a-f-]{36}$/i.test(context.basePlanRevisionId)) {
    editError('An initial composition draft requires the exact base Plan revision and a whole-Song context.', 409);
  }
  if (!/^[0-9a-f-]{36}$/i.test(requestMessageId || '')) editError('An initial composition draft requires the persisted user-message UUID.');
  if (sourceDocument.schemaVersion !== 1 || Object.hasOwn(sourceDocument, 'composition')
      || sourceDocument.sectionDefinitions.length !== 0 || sourceDocument.sectionInstances.length !== 0
      || Object.hasOwn(sourceDocument, 'conversationDraft') || sourceDocument.notes !== ''
      || Object.keys(sourceDocument).some(key => !['schemaVersion', 'sectionDefinitions', 'sectionInstances', 'notes'].includes(key))) {
    editError('A first-composition proposal is available only for an empty Song Plan.');
  }
  const allowedFields = ['type', 'title', 'key', 'meter', 'tempoMap', 'sections', 'tracks', 'harmony', 'explanation'];
  draftObject(operation, 'draft_song_composition', allowedFields);
  if (operation.type !== 'draft_song_composition') editError('Unsupported initial composition operation.');
  const title = draftText(operation.title, 'draft_song_composition.title', 120);
  const key = draftText(operation.key, 'draft_song_composition.key', 4);
  if (!isSupportedDraftKey(key)) editError('The initial composition key is outside the supported symbolic score keys.');
  const meterInput = draftObject(operation.meter, 'draft_song_composition.meter', ['numerator', 'denominator']);
  const meter = {
    numerator: draftInteger(meterInput.numerator, 'draft_song_composition.meter.numerator', 1, 32),
    denominator: draftInteger(meterInput.denominator, 'draft_song_composition.meter.denominator', 1, 32),
    unit: 'quarter-note'
  };
  const ticksPerBar = meter.numerator * 16 / meter.denominator;
  if (!Number.isInteger(ticksPerBar) || ticksPerBar < 1 || ticksPerBar > 16) editError('The initial composition meter must fit the canonical 16th-note bar grid of at most sixteen ticks.');
  if (!Array.isArray(operation.sections) || operation.sections.length < 2 || operation.sections.length > 4) editError('A short initial composition must contain two through four section occurrences.');
  let barCount = 0;
  const sectionInputs = operation.sections.map((raw, index) => {
    const section = draftObject(raw, `draft_song_composition.sections[${index}]`, ['name', 'kind', 'purpose', 'barCount', 'roles']);
    const normalized = {
      name: draftText(section.name, `draft_song_composition.sections[${index}].name`, 120),
      kind: draftText(section.kind, `draft_song_composition.sections[${index}].kind`, 80),
      purpose: draftText(section.purpose, `draft_song_composition.sections[${index}].purpose`, 300),
      barCount: draftInteger(section.barCount, `draft_song_composition.sections[${index}].barCount`, 1, 8),
      roles: section.roles
    };
    if (!Array.isArray(normalized.roles) || normalized.roles.length < 1 || normalized.roles.length > 8
        || normalized.roles.some(role => typeof role !== 'string' || !role.trim() || role.length > 80 || /[\u0000-\u001f\u007f]/.test(role))) {
      editError(`draft_song_composition.sections[${index}].roles must contain one through eight instrument roles.`);
    }
    if (new Set(normalized.roles.map(normalizeRole)).size !== normalized.roles.length) editError(`draft_song_composition.sections[${index}].roles must be unique.`);
    barCount += normalized.barCount;
    return normalized;
  });
  if (barCount < 8 || barCount > 16) editError('The initial composition must total eight through sixteen bars.');

  if (!Array.isArray(operation.tempoMap) || operation.tempoMap.length < 1 || operation.tempoMap.length > 8) editError('The initial composition tempo map must contain one through eight tempo events.');
  let previousTempoBar = 0;
  const tempoMap = operation.tempoMap.map((raw, index) => {
    const event = draftObject(raw, `draft_song_composition.tempoMap[${index}]`, ['bar', 'bpm', 'feltPulse']);
    const bar = draftInteger(event.bar, `draft_song_composition.tempoMap[${index}].bar`, 1, barCount);
    const bpm = draftInteger(event.bpm, `draft_song_composition.tempoMap[${index}].bpm`, 30, 300);
    if (bar <= previousTempoBar || (index === 0 && bar !== 1)) editError('The tempo map must start at bar one and use strictly increasing bars.');
    previousTempoBar = bar;
    return { bar, bpm, unit: 'quarter-note', feltPulse: draftText(event.feltPulse, `draft_song_composition.tempoMap[${index}].feltPulse`, 120), source: 'coproducer_draft' };
  });
  const durationSeconds = exactDraftDuration(tempoMap, meter, barCount);
  const semanticFrames = {
    numerator: durationSeconds.numerator * RENDERER_CAPABILITY_POLICY.renderer.outputFramesPerSecond,
    denominator: durationSeconds.denominator
  };
  const frameDivisor = greatestCommonDivisor(BigInt(semanticFrames.numerator), BigInt(semanticFrames.denominator));
  semanticFrames.numerator = Number(BigInt(semanticFrames.numerator) / frameDivisor);
  semanticFrames.denominator = Number(BigInt(semanticFrames.denominator) / frameDivisor);
  const roundedFrames = Math.round(semanticFrames.numerator / semanticFrames.denominator);
  if (!Number.isSafeInteger(roundedFrames) || roundedFrames < 1
      || roundedFrames > RENDERER_CAPABILITY_POLICY.applicationLimits.generationSemanticMaxTokens) {
    editError('The short initial composition exceeds the bounded semantic-frame allowance.');
  }

  if (!Array.isArray(operation.tracks) || operation.tracks.length < 1 || operation.tracks.length > 8) editError('The initial composition must contain one through eight symbolic score parts.');
  const partIds = new Set();
  let totalVoiceEvents = 0;
  const tracks = operation.tracks.map((raw, index) => {
    const track = draftObject(raw, `draft_song_composition.tracks[${index}]`, ['id', 'name', 'role', 'behavior', 'events']);
    const id = draftText(track.id, `draft_song_composition.tracks[${index}].id`, 24);
    if (!/^[a-z][a-z0-9_-]{0,23}$/.test(id) || id === 'harmony' || partIds.has(id)) editError(`draft_song_composition.tracks[${index}].id must be a unique lowercase score-part ID; harmony is reserved for the authored chord voice.`);
    partIds.add(id);
    const name = draftText(track.name, `draft_song_composition.tracks[${index}].name`, 80);
    if (/['"\\]/.test(name)) editError(`draft_song_composition.tracks[${index}].name contains unsupported score-header punctuation.`);
    const role = draftText(track.role, `draft_song_composition.tracks[${index}].role`, 80);
    const behavior = draftText(track.behavior, `draft_song_composition.tracks[${index}].behavior`, 500);
    if (!Array.isArray(track.events) || track.events.length < barCount || track.events.length > barCount * ticksPerBar) editError(`draft_song_composition.tracks[${index}].events exceeds the bounded full-song grid.`);
    const events = track.events.map((rawEvent, eventIndex) => {
      const event = draftObject(rawEvent, `draft_song_composition.tracks[${index}].events[${eventIndex}]`, ['bar', 'start16th', 'duration16ths', 'kind', 'midi']);
      const normalized = {
        bar: draftInteger(event.bar, `draft_song_composition.tracks[${index}].events[${eventIndex}].bar`, 1, barCount),
        start16th: draftInteger(event.start16th, `draft_song_composition.tracks[${index}].events[${eventIndex}].start16th`, 0, ticksPerBar - 1),
        duration16ths: draftInteger(event.duration16ths, `draft_song_composition.tracks[${index}].events[${eventIndex}].duration16ths`, 1, ticksPerBar),
        kind: event.kind,
        midi: event.midi
      };
      if (!['note', 'rest'].includes(normalized.kind) || normalized.start16th + normalized.duration16ths > ticksPerBar) editError(`Track event ${eventIndex} in ${id} has unsupported timing or kind.`);
      if (normalized.kind === 'note') draftInteger(normalized.midi, `track ${id} note MIDI`, 24, 96);
      else if (normalized.midi !== null) editError(`Track rest ${eventIndex} in ${id} must use midi:null.`);
      return normalized;
    });
    totalVoiceEvents += events.length;
    if (events.filter(event => event.kind === 'note').length === 0) editError(`Score part ${id} must contain actual pitched events.`);
    for (let bar = 1; bar <= barCount; bar += 1) draftTrackEventBar(events, bar, ticksPerBar);
    return { id, name, role, behavior, events };
  });
  if (totalVoiceEvents > 1024) editError('The initial symbolic score exceeds 1,024 note/rest events.');
  const roleBehaviors = new Map();
  for (const track of tracks) {
    const keyName = normalizeRole(track.role);
    if (roleBehaviors.has(keyName)
        && (roleBehaviors.get(keyName).name !== track.role || roleBehaviors.get(keyName).behavior !== track.behavior)) {
      editError('Repeated instrument roles must use the same name and behavior across score parts.');
    }
    roleBehaviors.set(keyName, { name: track.role, behavior: track.behavior });
  }
  if (!Array.isArray(operation.harmony) || operation.harmony.length < barCount || operation.harmony.length > 128) editError('The initial composition must contain one through 128 actual timed harmony events.');
  const harmonyByBar = new Map(Array.from({ length: barCount }, (_, index) => [index + 1, []]));
  const harmony = operation.harmony.map((raw, index) => {
    const chord = draftObject(raw, `draft_song_composition.harmony[${index}]`, ['bar', 'start16th', 'duration16ths', 'symbol', 'bassMidi', 'voicingMidi']);
    const bar = draftInteger(chord.bar, `draft_song_composition.harmony[${index}].bar`, 1, barCount);
    const start16th = draftInteger(chord.start16th, `draft_song_composition.harmony[${index}].start16th`, 0, ticksPerBar - 1);
    const duration16ths = draftInteger(chord.duration16ths, `draft_song_composition.harmony[${index}].duration16ths`, 1, ticksPerBar);
    if (start16th + duration16ths > ticksPerBar) editError(`Harmony event ${index} extends beyond its bar.`);
    const symbol = draftText(chord.symbol, `draft_song_composition.harmony[${index}].symbol`, 24);
    const bassMidi = chord.bassMidi === null ? null : draftInteger(chord.bassMidi, `draft_song_composition.harmony[${index}].bassMidi`, 24, 60);
    if (!Array.isArray(chord.voicingMidi) || chord.voicingMidi.length < 2 || chord.voicingMidi.length > 8
        || chord.voicingMidi.some((note, noteIndex) => !Number.isSafeInteger(note) || note < 24 || note > 88 || (noteIndex > 0 && note <= chord.voicingMidi[noteIndex - 1]))) {
      editError(`Harmony event ${index} must provide an ascending 2–8 note MIDI voicing.`);
    }
    if (!harmonyVoicingMatchesSymbol(symbol, chord.voicingMidi, bassMidi)) editError(`Harmony event ${index} chord symbol ${symbol} does not match its MIDI voicing or bass note.`);
    const normalized = { bar, start16th, duration16ths, symbol, bassMidi, voicingMidi: [...chord.voicingMidi] };
    harmonyByBar.get(bar).push(normalized);
    return normalized;
  });
  for (const [bar, events] of harmonyByBar) {
    if (!events.length) editError(`The initial composition has no chord event in bar ${bar}.`);
    events.sort((left, right) => left.start16th - right.start16th);
    let previousEnd = 0;
    for (const event of events) {
      if (event.start16th !== previousEnd) editError(`Harmony events in bar ${bar} must cover its full 16th-note grid without gaps or overlaps.`);
      previousEnd = event.start16th + event.duration16ths;
    }
    if (previousEnd !== ticksPerBar) editError(`Harmony events in bar ${bar} must total exactly ${ticksPerBar} 16th-note ticks.`);
  }

  const sectionDefinitions = [];
  const sectionInstances = [];
  const compositionSections = [];
  let firstBar = 1;
  for (const [index, section] of sectionInputs.entries()) {
    section.firstBar = firstBar;
    const definitionId = stableUuid(`${requestMessageId}:composition-definition:${index + 1}`);
    const instanceId = stableUuid(`${requestMessageId}:composition-occurrence:${index + 1}`);
    sectionDefinitions.push({
      id: definitionId,
      name: section.name,
      kind: section.kind,
      status: 'open',
      lyricsState: 'open',
      musicalNotes: section.purpose,
      preserveState: 'open',
      abc: { state: 'none' }
    });
    sectionInstances.push({ id: instanceId, sectionDefinitionId: definitionId, order: index + 1, occurrence: 1, treatment: 'Model-drafted occurrence; open for review.' });
    const roleNames = [...new Map(section.roles.map(role => [normalizeRole(role), role])).values()];
    if (!roleNames.some(role => normalizeRole(role) === 'harmony')) roleNames.push('harmony');
    for (const role of roleNames.filter(role => normalizeRole(role) !== 'harmony')) {
      const roleTracks = tracks.filter(track => normalizeRole(track.role) === normalizeRole(role));
      if (!roleTracks.some(track => track.events.some(event => event.bar >= firstBar && event.bar < firstBar + section.barCount && event.kind === 'note'))) {
        editError(`Section ${section.name} lists ${role} without any composed pitched event in its range.`);
      }
    }
    const motifIds = [];
    for (const track of tracks) {
      const motifId = `s${index + 1}_${track.id}`.replace(/[^a-z0-9_]/g, '_').slice(0, 64);
      motifIds.push(motifId);
    }
    compositionSections.push({
      sectionInstanceId: instanceId,
      name: section.name,
      firstBar,
      barCount: section.barCount,
      purpose: section.purpose,
      roles: roleNames,
      motifIds
    });
    firstBar += section.barCount;
  }
  const motifs = [];
  const placements = [];
  for (const [sectionIndex, section] of sectionInputs.entries()) {
    const instanceId = sectionInstances[sectionIndex].id;
    for (const track of tracks) {
      const motifId = `s${sectionIndex + 1}_${track.id}`.replace(/[^a-z0-9_]/g, '_').slice(0, 64);
      const sectionEvents = track.events.filter(event => event.bar >= section.firstBar && event.bar < section.firstBar + section.barCount);
      const events = sectionEvents.map(event => ({
        barOffset: event.bar - section.firstBar,
        start16th: event.start16th,
        duration16ths: event.duration16ths,
        kind: event.kind,
        ...(event.kind === 'note' ? { midi: event.midi } : {}),
        role: track.role,
        articulation: 'plain',
        sourceStatus: 'draft_choice'
      }));
      motifs.push({ id: motifId, name: `${section.name} ${track.name} phrase`.slice(0, 120), lengthBars: section.barCount, role: track.role, sourceStatus: 'draft_choice', events, ending: 'Model-drafted; open for review.' });
      placements.push({ motifId, sectionInstanceId: instanceId, firstBar: section.firstBar, repetitions: 1, exactReturn: false });
    }
  }
  const scoreTracks = tracks.map(track => {
    const bars = [];
    for (let bar = 1; bar <= barCount; bar += 1) {
      const events = draftTrackEventBar(track.events, bar, ticksPerBar);
      const tempo = tempoMap.find(item => item.bar === bar);
      const directive = tempo ? `[Q:1/4=${tempo.bpm}]` : null;
      bars.push([directive, ...events.map(event => event.kind === 'rest' ? `z${event.duration16ths}` : `${midiForOutput(event.midi)}${event.duration16ths}`)].filter(Boolean).join(' '));
    }
    return { id: track.id, declaration: `V:${track.id} name="${track.name}"`, bars };
  });
  scoreTracks.push({
    id: 'harmony',
    declaration: 'V:harmony name="Harmony"',
    bars: Array.from({ length: barCount }, (_, index) => {
      const bar = index + 1;
      const tempo = tempoMap.find(item => item.bar === bar);
      const directive = tempo ? `[Q:1/4=${tempo.bpm}]` : null;
      const chords = harmonyByBar.get(bar).map(event => `[${event.voicingMidi.map(midiForOutput).join('')}]${event.duration16ths}`);
      return [directive, ...chords].filter(Boolean).join(' ');
    })
  });
  const score = {
    format: 'service-road-abc-bar-grid-v1',
    title,
    headerLines: [`M:${meter.numerator}/${meter.denominator}`, 'L:1/16', `K:${key}`],
    sourceRehearsalSha256: '0'.repeat(64),
    tracks: scoreTracks,
    editProvenance: []
  };
  const initialComposition = {
    schemaVersion: 1,
    reviewState: 'review_required',
    sourcePlanRevisionId: context.basePlanRevisionId,
    sourceIntegrity: { planRevisionId: context.basePlanRevisionId, canonicalDocumentSha256: sha256Hex(stableJson(sourceDocument)) },
    key,
    meter,
    barCount,
    durationSeconds,
    semanticFramesAt25Fps: semanticFrames,
    tempoMap,
    sections: compositionSections,
    motifs,
    placements,
    harmony: harmony.map(event => ({
      firstBar: event.bar,
      barCount: 1,
      start16th: event.start16th,
      duration16ths: event.duration16ths,
      symbol: event.symbol,
      ...(event.bassMidi === null ? {} : { bassMidi: event.bassMidi }),
      voicingMidi: event.voicingMidi,
      role: 'harmony',
      sourceStatus: 'draft_choice'
    })),
    roles: [
      ...[...roleBehaviors.values()].map(role => ({ name: role.name, behavior: role.behavior, state: 'composed' })),
      ...(roleBehaviors.has('harmony') ? [] : [{ name: 'harmony', behavior: 'Model-drafted chord symbols and voicings.', state: 'composed' }])
    ],
    rehearsal: {
      format: 'abcjs-composition-sketch', abc: 'pending', sha256: '0'.repeat(64), sectionTunes: [], transitions: [],
      barCount, ticksPerBar, label: 'Model-drafted symbolic composition sketch; not rendered audio.'
    },
    rendererExport: {
      status: 'blocked',
      dialect: 'symbolic-score-v1',
      abc: null,
      adaptedStyle: 'Not prepared; symbolic score only.',
      adaptedLyrics: 'Not prepared; symbolic score only.',
      limitations: ['This model-drafted symbolic score has no qualified native renderer projection or audio result.'],
      stylePolicy: 'No renderer style or lyrics were inferred from this symbolic score.',
      frameBudget: {
        exactFramesNumerator: semanticFrames.numerator,
        exactFramesDenominator: semanticFrames.denominator,
        roundedFrames,
        currentUiDefaultFrames: RENDERER_CAPABILITY_POLICY.applicationLimits.commitPanelDefaultSemanticMaxTokens,
        currentUiDefaultSeconds: RENDERER_CAPABILITY_POLICY.applicationLimits.commitPanelDefaultSemanticMaxTokens / RENDERER_CAPABILITY_POLICY.renderer.outputFramesPerSecond,
        controlPlaneMaxFrames: RENDERER_CAPABILITY_POLICY.applicationLimits.generationSemanticMaxTokens,
        controlPlaneMaxSeconds: RENDERER_CAPABILITY_POLICY.applicationLimits.generationSemanticMaxTokens / RENDERER_CAPABILITY_POLICY.renderer.outputFramesPerSecond,
        upstreamV081DefaultFrames: RENDERER_CAPABILITY_POLICY.renderer.fallbackSemanticMaxTokens,
        upstreamV081DefaultSeconds: RENDERER_CAPABILITY_POLICY.renderer.fallbackSemanticMaxTokens / RENDERER_CAPABILITY_POLICY.renderer.outputFramesPerSecond
      }
    },
    provenance: [{
      kind: 'coproducer_draft',
      source: 'Luna structured composition proposal',
      observation: 'Initial symbolic events and chord voicings generated from the user brief; no listening or musical acceptance is recorded.',
      musicalRole: 'initial Song composition',
      confidence: 'unverified',
      relevance: 'Open model draft for user review.'
    }],
    score
  };
  initialComposition.rehearsal = deriveCompositionRehearsal(initialComposition, score);
  score.sourceRehearsalSha256 = initialComposition.rehearsal.sha256;
  const afterDocument = structuredClone(document);
  afterDocument.schemaVersion = 2;
  afterDocument.sectionDefinitions = [...afterDocument.sectionDefinitions, ...sectionDefinitions];
  afterDocument.sectionInstances = [...afterDocument.sectionInstances, ...sectionInstances];
  afterDocument.composition = initialComposition;
  return {
    operation: {
      type: 'draft_song_composition',
      title,
      key,
      meter: { numerator: meter.numerator, denominator: meter.denominator },
      barCount,
      sectionDefinitionIds: sectionDefinitions.map(item => item.id),
      sectionInstanceIds: sectionInstances.map(item => item.id),
      motifIds: motifs.map(item => item.id),
      eventCount: totalVoiceEvents,
      harmonyEventCount: harmony.length,
      basePlanRevisionId: context.basePlanRevisionId,
      baseDocumentSha256: sha256Hex(stableJson(sourceDocument)),
      compositionSha256: sha256Hex(stableJson(initialComposition)),
      disposition: 'proposal_open',
      explanation: operation.explanation
    },
    afterDocument
  };
}

export function validateInitialCompositionProposal(beforeDocument, afterDocument, operation, context) {
  if (context?.kind !== 'song' || context.basePlanRevisionId?.toLowerCase() !== operation.basePlanRevisionId?.toLowerCase()) {
    editError('The initial composition receipt does not match the exact whole-Song base revision.', 409);
  }
  if (beforeDocument.schemaVersion !== 1 || Object.hasOwn(beforeDocument, 'composition')
      || beforeDocument.sectionDefinitions.length !== 0 || beforeDocument.sectionInstances.length !== 0) {
    editError('The initial composition receipt was compiled from a non-empty Plan.');
  }
  if (operation.baseDocumentSha256 !== sha256Hex(stableJson(beforeDocument))) editError('The initial composition receipt is stale against the source Plan.');
  const composition = afterDocument.composition;
  if (!composition || afterDocument.schemaVersion !== 2 || composition.reviewState !== 'review_required'
      || composition.sourcePlanRevisionId.toLowerCase() !== context.basePlanRevisionId.toLowerCase()
      || composition.sourceIntegrity.planRevisionId.toLowerCase() !== context.basePlanRevisionId.toLowerCase()
      || composition.sourceIntegrity.canonicalDocumentSha256 !== operation.baseDocumentSha256
      || sha256Hex(stableJson(composition)) !== operation.compositionSha256) {
    editError('The initial composition output does not match its open-draft receipt.');
  }
  if (afterDocument.sectionDefinitions.length !== operation.sectionDefinitionIds.length
      || afterDocument.sectionInstances.length !== operation.sectionInstanceIds.length
      || stableJson(afterDocument.sectionDefinitions.map(item => item.id)) !== stableJson(operation.sectionDefinitionIds)
      || stableJson(afterDocument.sectionInstances.map(item => item.id)) !== stableJson(operation.sectionInstanceIds)
      || composition.motifs.length !== operation.motifIds.length
      || stableJson(composition.motifs.map(item => item.id)) !== stableJson(operation.motifIds)) {
    editError('The initial composition receipt does not enumerate the complete generated section and phrase identities.');
  }
  if (afterDocument.sectionDefinitions.some(item => item.status !== 'open' || item.preserveState !== 'open' || item.lyricsState !== 'open' || Object.hasOwn(item, 'lyricsText'))
      || afterDocument.sectionInstances.some(item => item.preserveMelody === true)
      || composition.motifs.some(motif => motif.sourceStatus !== 'draft_choice' || motif.events.some(event => event.sourceStatus !== 'draft_choice'))
      || composition.harmony.some(event => event.sourceStatus !== 'draft_choice')
      || composition.roles.some(role => role.state !== 'composed')
      || composition.provenance.at(-1)?.confidence !== 'unverified'
      || composition.score.editProvenance.length !== 0) {
    editError('All initial model-authored musical material must remain open, draft-choice, and unaccepted.');
  }
  const preservedBefore = structuredClone(beforeDocument);
  const preservedAfter = structuredClone(afterDocument);
  for (const value of [preservedBefore, preservedAfter]) {
    value.schemaVersion = 1;
    value.sectionDefinitions = [];
    value.sectionInstances = [];
    delete value.composition;
  }
  if (stableJson(preservedBefore) !== stableJson(preservedAfter)) editError('The initial composition proposal changed unrelated Song Plan fields.');
  return true;
}

export function normalizeCompositionSelection(value, contextId) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'invalid_coproducer_request', 'context.compositionSelection must be an object.');
  const allowed = ['targetKind', 'sectionInstanceId', 'occurrence', 'firstBar', 'barCount', 'partId', 'role', 'eventIds', 'phraseIds'];
  const unknown = Object.keys(value).filter(key => !allowed.includes(key));
  if (unknown.length) throw new HttpError(400, 'invalid_coproducer_request', `context.compositionSelection contains unsupported field(s): ${unknown.join(', ')}.`);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const sectionInstanceId = typeof value.sectionInstanceId === 'string' && uuid.test(value.sectionInstanceId)
    ? value.sectionInstanceId.toLowerCase()
    : null;
  if (!sectionInstanceId || sectionInstanceId !== contextId.toLowerCase()) throw new HttpError(400, 'invalid_coproducer_request', 'context.compositionSelection.sectionInstanceId must match context.id.');
  if (!['section', 'phrase', 'part'].includes(value.targetKind)) throw new HttpError(400, 'invalid_coproducer_request', 'context.compositionSelection.targetKind must be section, phrase, or part.');
  if (!Number.isSafeInteger(value.occurrence) || value.occurrence < 1 || value.occurrence > 4096) throw new HttpError(400, 'invalid_coproducer_request', 'context.compositionSelection.occurrence must be a positive integer.');
  if (!Number.isSafeInteger(value.firstBar) || value.firstBar < 1 || value.firstBar > 4096
      || !Number.isSafeInteger(value.barCount) || value.barCount < 1 || value.barCount > 1024
      || value.firstBar + value.barCount - 1 > 4096) {
    throw new HttpError(400, 'invalid_coproducer_request', 'context.compositionSelection requires an explicit whole-bar range.');
  }
  const partId = value.partId == null ? null : value.partId;
  if (partId !== null && (typeof partId !== 'string' || (!/^[A-Za-z0-9_-]{1,32}$/.test(partId) && !uuid.test(partId)))) throw new HttpError(400, 'invalid_coproducer_request', 'context.compositionSelection.partId must be a stable score-part ID or null.');
  const role = value.role == null ? null : value.role;
  if (role !== null && (typeof role !== 'string' || !role.trim() || role.length > 80 || /[\u0000-\u001f\u007f]/.test(role))) throw new HttpError(400, 'invalid_coproducer_request', 'context.compositionSelection.role must be plain text no longer than 80 characters or null.');
  const eventIds = value.eventIds ?? [];
  const phraseIds = value.phraseIds ?? [];
  if (!Array.isArray(eventIds) || eventIds.length > 512 || eventIds.some(id => typeof id !== 'string' || !uuid.test(id))) throw new HttpError(400, 'invalid_coproducer_request', 'context.compositionSelection.eventIds must contain at most 512 stable event IDs.');
  if (!Array.isArray(phraseIds) || phraseIds.length > 32 || phraseIds.some(id => typeof id !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(id))) throw new HttpError(400, 'invalid_coproducer_request', 'context.compositionSelection.phraseIds must contain at most 32 stable phrase IDs.');
  if (new Set(eventIds.map(id => id.toLowerCase())).size !== eventIds.length) throw new HttpError(400, 'invalid_coproducer_request', 'context.compositionSelection.eventIds must be unique.');
  if (new Set(phraseIds).size !== phraseIds.length) throw new HttpError(400, 'invalid_coproducer_request', 'context.compositionSelection.phraseIds must be unique.');
  if (value.targetKind === 'section' && (partId !== null || role !== null)) throw new HttpError(400, 'invalid_coproducer_request', 'A section target cannot also pin a part or instrument role.');
  if (value.targetKind === 'phrase' && phraseIds.length === 0) throw new HttpError(400, 'invalid_coproducer_request', 'A phrase target requires at least one stable phrase ID.');
  if (value.targetKind === 'part' && partId === null && role === null) throw new HttpError(400, 'invalid_coproducer_request', 'A part target requires a part ID or instrument role.');
  return {
    targetKind: value.targetKind,
    sectionInstanceId,
    occurrence: value.occurrence,
    firstBar: value.firstBar,
    barCount: value.barCount,
    partId,
    role: role?.trim() ?? null,
    eventIds: eventIds.map(id => id.toLowerCase()),
    phraseIds: [...phraseIds]
  };
}

function scoreFromComposition(composition) {
  if (composition.score) return structuredClone(composition.score);
  const lines = composition.rehearsal.abc.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const firstTrack = lines.findIndex(line => line.startsWith('[V:'));
  if (firstTrack < 0) contextError('The selected composition has no editable symbolic voice tracks.');
  const headerLines = lines.slice(0, firstTrack).filter(line => /^(?:M:|L:|K:)/.test(line));
  const declarations = lines.slice(0, firstTrack).filter(line => line.startsWith('V:'));
  const tracks = lines.slice(firstTrack).map(line => {
    const match = line.match(/^\[V:([A-Za-z0-9_-]+)\]\s*(.*?)\|\]$/);
    if (!match) return null;
    const id = match[1];
    const bars = match[2].split('|');
    if (bars.at(-1) === '') bars.pop();
    const declaration = declarations.find(item => item.slice(2).split(/\s+/, 1)[0] === id) || `V:${id}`;
    return { id, declaration, bars };
  }).filter(Boolean);
  if (tracks.length === 0 || tracks.some(track => track.bars.length !== composition.barCount)) contextError('The selected composition voice grid is incomplete.');
  return {
    format: 'service-road-abc-bar-grid-v1',
    title: lines.find(line => line.startsWith('T:'))?.slice(2).replace(/\s+·\s+full composition sketch$/i, '') || 'Composition sketch',
    headerLines,
    sourceRehearsalSha256: composition.rehearsal.sha256,
    tracks,
    editProvenance: []
  };
}

function keyDefaults(score) {
  const key = score.headerLines.find(line => line.startsWith('K:'))?.slice(2).trim() || 'C';
  const major = {
    C: {}, G: { F: 1 }, D: { F: 1, C: 1 }, A: { F: 1, C: 1, G: 1 }, E: { F: 1, C: 1, G: 1, D: 1 },
    B: { F: 1, C: 1, G: 1, D: 1, A: 1 }, 'F#': { F: 1, C: 1, G: 1, D: 1, A: 1, E: 1 }, 'C#': { F: 1, C: 1, G: 1, D: 1, A: 1, E: 1, B: 1 },
    F: { B: -1 }, Bb: { B: -1, E: -1 }, Eb: { B: -1, E: -1, A: -1 }, Ab: { B: -1, E: -1, A: -1, D: -1 },
    Db: { B: -1, E: -1, A: -1, D: -1, G: -1 }, Gb: { B: -1, E: -1, A: -1, D: -1, G: -1, C: -1 }, Cb: { B: -1, E: -1, A: -1, D: -1, G: -1, C: -1, F: -1 }
  };
  const minorRelative = { Am: 'C', Em: 'G', Bm: 'D', 'F#m': 'A', 'C#m': 'E', 'G#m': 'B', 'D#m': 'F#', 'A#m': 'C#', Dm: 'F', Gm: 'Bb', Cm: 'Eb', Fm: 'Ab', Bbm: 'Db', Ebm: 'Gb', Abm: 'Cb' };
  const minor = /m$/i.test(key);
  const tonic = key.replace(/m$/i, '');
  const sigKey = minor ? minorRelative[`${tonic}m`] : tonic;
  const defaults = major[sigKey] ?? major.C;
  return { key, defaults };
}

function durationTicks(text) {
  if (!text) return 1;
  const match = text.match(/^(\d*)(?:\/(\d*))?$/);
  if (!match) throw new Error('unsupported ABC duration');
  const n = match[1] ? Number(match[1]) : 1;
  const d = text.includes('/') ? (match[2] ? Number(match[2]) : 2) : 1;
  const ticks = n / d;
  if (!Number.isSafeInteger(ticks) || ticks < 1 || ticks > 128) throw new Error('unsupported ABC duration');
  return ticks;
}

function parseAbcMidi(letter, accidental, octaveMarks, keyDefaults, accidentalState) {
  const name = letter.toUpperCase();
  let offset = accidental === '^' ? 1 : accidental === '^^' ? 2 : accidental === '_' ? -1 : accidental === '__' ? -2 : accidental === '=' ? 0 : (accidentalState.has(name) ? accidentalState.get(name) : (keyDefaults[name] || 0));
  if (accidental) accidentalState.set(name, offset);
  const octave = (letter === letter.toLowerCase() ? 5 : 4) - (octaveMarks.match(/,/g) || []).length + (octaveMarks.match(/'/g) || []).length;
  return (octave + 1) * 12 + { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[name] + offset;
}

function parseBar(bar, score, ticksPerBar, trackId, sectionInstanceId, globalBar) {
  const { defaults } = keyDefaults(score);
  const accidentalState = new Map();
  const matches = [...bar.matchAll(/\S+/g)];
  let cursor = 0;
  const events = [];
  for (const match of matches) {
    const token = match[0];
    if (/^\[Q:\d+\/\d+=\d+\]$/.test(token)) continue;
    const rest = token.match(/^(z|x)(\d*(?:\/\d*)?)([-~]?)$/);
    const chord = token.match(/^([.]*)\[([^\]]+)\](\d*(?:\/\d*)?)([-~]?)$/);
    const note = token.match(/^([.]*)((?:\^{1,2}|_{1,2}|=)?)([A-Ga-g])([,']*)(\d*(?:\/\d*)?)([-~]?)$/);
    let shape;
    if (rest) shape = { kind: 'rest', duration16ths: durationTicks(rest[2]), tie: !!rest[3] };
    else if (chord) shape = { kind: 'chord', duration16ths: durationTicks(chord[3]), tie: !!chord[4] };
    else if (note) shape = { kind: 'note', midi: parseAbcMidi(note[3], note[2], note[4], defaults, accidentalState), duration16ths: durationTicks(note[5]), tie: !!note[6] };
    else throw new Error('unsupported ABC event');
    shape.start16th = cursor;
    shape.globalBar = globalBar;
    shape.eventId = stableUuid(`${sectionInstanceId}:score:${trackId}:${globalBar}:${shape.start16th}:${shape.duration16ths}`);
    shape.voiceId = trackId;
    cursor += shape.duration16ths;
    events.push(shape);
  }
  if (cursor > ticksPerBar) throw new Error('ABC bar exceeds its declared meter');
  return events;
}

function trackLabel(track) {
  return track.declaration.match(/\bname="([^"]+)"/)?.[1] ?? track.id;
}

function phraseHarmonyId(index, harmony) {
  return stableUuid(`composition:harmony:${index}:${harmony.firstBar}:${harmony.barCount}:${harmony.start16th ?? 0}:${harmony.duration16ths ?? 16}`);
}

function sectionOccurrence(document, section) {
  return document.sectionInstances.find(item => item.id.toLowerCase() === section.sectionInstanceId.toLowerCase()) ?? null;
}

function normalizeRole(value) {
  return String(value).toLowerCase().replace(/\s*\([^)]*\)\s*$/, '').trim();
}

function partSupportsRole(partId, partName, roleName) {
  const part = `${partId} ${partName}`.toLowerCase().replace(/[_-]+/g, ' ');
  const role = normalizeRole(roleName);
  if (/\b(?:acoustic|picked|steel[- ]string|string)\b/.test(role)) return /\b(?:ac|acoustic|picked|string)\b/.test(part);
  if (/\b(?:bass)\b/.test(role)) return /\bbass\b/.test(part);
  if (/\b(?:drum|percussion|kick|snare|tom|cymbal)\b/.test(role)) return /\b(?:drum|percussion|kick|snare|tom|cymbal)\b/.test(part);
  if (/\b(?:electric|guitar|lead|answer|riff)\b/.test(role)) return /\b(?:electric|el|guitar|lead|riff|answer)\b/.test(part);
  const normalizedPart = part.replace(/\s+/g, ' ').trim();
  if (normalizedPart.includes(role) || role.includes(normalizedPart)) return true;
  const generic = new Set(['ambient', 'slow', 'fast', 'register', 'pulse', 'role', 'instrument', 'part']);
  const roleWords = role.replace(/[^a-z0-9]+/g, ' ').split(/\s+/).filter(word => word && !generic.has(word));
  const partWords = new Set(normalizedPart.split(/\s+/));
  return roleWords.length > 0 && roleWords.every(word => partWords.has(word));
}

function supportedRoles(document, section) {
  const globalRoles = (document.composition.roles || []).map(item => ({ name: item.name, state: item.state, behavior: item.behavior }));
  const names = new Map(globalRoles.map(item => [normalizeRole(item.name), item]));
  const selected = [];
  for (const roleName of section.roles) {
    const match = names.get(normalizeRole(roleName));
    selected.push(match ? { ...match } : { name: roleName, state: 'composed', behavior: '' });
  }
  return selected;
}

function allSectionEvents(composition, score, section, firstBar, lastBar) {
  const ticksPerBar = composition.meter.numerator * 16 / composition.meter.denominator;
  const events = [];
  for (const track of score.tracks) {
    for (let bar = firstBar; bar <= lastBar; bar += 1) {
      let parsed;
      try { parsed = parseBar(track.bars[bar - 1], score, ticksPerBar, track.id, section.sectionInstanceId, bar); }
      catch { contextError(`The selected ${track.id} score part uses a notation event outside the bounded editor.`); }
      events.push(...parsed.map(event => ({ ...event, partId: track.id, partName: trackLabel(track) })));
    }
  }
  return events;
}

function sectionSummary(section) {
  return {
    sectionInstanceId: section.sectionInstanceId,
    name: section.name,
    firstBar: section.firstBar,
    barCount: section.barCount,
    purpose: section.purpose,
    roles: [...section.roles],
    motifIds: [...section.motifIds]
  };
}

function buildConnectedCompositionSelectionContext(document, baseRevisionId, selection) {
  const composition = document?.composition;
  if (composition?.schemaVersion !== 2) contextError('The current Plan revision has no connected-song event-grid composition.');
  const baseCompositionSha256 = sha256Hex(stableJson(composition));
  const section = composition.sections.find(item => item.sectionInstanceId.toLowerCase() === selection.sectionInstanceId.toLowerCase());
  const instance = document.sectionInstances.find(item => item.id.toLowerCase() === selection.sectionInstanceId.toLowerCase());
  if (!section || !instance) contextError('The selected section occurrence is not present in this Plan revision.');
  if (instance.occurrence !== selection.occurrence) contextError('The selected section occurrence number is stale.');
  const definition = document.sectionDefinitions.find(item => item.id.toLowerCase() === instance.sectionDefinitionId.toLowerCase());
  if (!definition) contextError('The selected section has no current section definition.');
  if (definition.preserveState === 'hard_lock' || instance.preserveMelody === true) contextError('The selected section is locked against symbolic pitch edits.');
  if (selection.targetKind === 'phrase') contextError('Phrase-target edits are not supported for this connected-song score yet. Select one occurrence or part.');
  if (selection.firstBar !== section.firstBar || selection.barCount !== section.barCount) contextError('Connected-song pitch edits currently require one complete Plan occurrence.');
  const partIds = new Set(section.partIds.map(id => id.toLowerCase()));
  const parts = composition.parts.filter(part => partIds.has(part.id.toLowerCase())).map(part => {
    const tracks = composition.score.tracks.filter(track => track.partId.toLowerCase() === part.id.toLowerCase());
    if (tracks.length !== 1) contextError('A connected-song part does not map to exactly one canonical score track.');
    return { partId: part.id, trackId: tracks[0].id, name: part.name, role: part.role };
  });
  if (!parts.length) contextError('The selected occurrence contains no connected-song parts.');
  const firstBar = selection.firstBar;
  const lastBar = firstBar + selection.barCount - 1;
  const rawEvents = composition.score.events.filter(event => event.bar >= firstBar && event.bar <= lastBar
    && event.sectionInstanceId.toLowerCase() === section.sectionInstanceId.toLowerCase());
  if (rawEvents.length > 2048) contextError('This complete occurrence has too many events for a bounded pitch edit. Select a single instrument part.');
  let selectedEvents = rawEvents;
  if (selection.partId) selectedEvents = selectedEvents.filter(event => event.partId.toLowerCase() === selection.partId.toLowerCase());
  if (selection.eventIds.length) {
    const requestedIds = new Set(selection.eventIds.map(id => id.toLowerCase()));
    if (requestedIds.size !== selection.eventIds.length || [...requestedIds].some(id => !selectedEvents.some(event => event.eventId.toLowerCase() === id))) {
      contextError('A frozen connected-song event reference is outside the selected part and occurrence.');
    }
    selectedEvents = selectedEvents.filter(event => requestedIds.has(event.eventId.toLowerCase()));
  }
  if (selection.targetKind === 'part') {
    const part = parts.find(item => item.partId.toLowerCase() === selection.partId?.toLowerCase());
    if (!part) contextError('The selected part is outside this Plan occurrence.');
    selectedEvents = selectedEvents.filter(event => event.kind === 'note');
    if (!selectedEvents.length) contextError('The selected part has no pitched note events in this occurrence.');
  }
  const selectedPartIds = new Set(selectedEvents.map(event => event.partId.toLowerCase()));
  const selectedParts = parts.filter(part => selectedPartIds.has(part.partId.toLowerCase()));
  const snapshot = {
    schemaVersion: 2,
    basePlanRevisionId: baseRevisionId,
    baseCompositionSha256,
    selection,
    selectionSha256: sha256Hex(stableJson(selection)),
    selectedSection: { sectionInstanceId: section.sectionInstanceId, sectionDefinitionId: section.sectionDefinitionId, name: section.name, firstBar: section.firstBar, barCount: section.barCount },
    selectedDefinition: { id: definition.id, name: definition.name, kind: definition.kind, preserveState: definition.preserveState },
    selectedInstance: { id: instance.id, occurrence: instance.occurrence, preserveMelody: instance.preserveMelody === true },
    locks: { preserveState: definition.preserveState, preserveMelody: instance.preserveMelody === true },
    range: { firstBar, barCount: selection.barCount, lastBar },
    parts: selectedParts.map(part => ({ partId: part.partId, name: part.name, supportedRoles: [part.role] })),
    instrumentRoles: [...new Set(selectedParts.map(part => part.role))],
    selectedEvents: selectedEvents.map(event => structuredClone(event)),
    events: selectedEvents.map(event => structuredClone(event)),
    harmony: rawEvents.filter(event => event.kind === 'chord').map(event => structuredClone(event)),
    phrases: composition.phrases.filter(phrase => section.phraseIds.some(id => id.toLowerCase() === phrase.id.toLowerCase())
      && (!selection.partId || phrase.partId.toLowerCase() === selection.partId.toLowerCase())),
    adjacent: { previous: null, next: null },
    meter: composition.meter,
    key: composition.key,
    tempoMap: composition.tempoMap.filter(item => item.bar <= lastBar
      && (composition.tempoMap.find(nextTempo => nextTempo.bar > item.bar)?.bar ?? Infinity) >= firstBar),
    lyricsContext: { state: definition.lyricsState, text: null, privateContentOmitted: true },
    symbolicOnly: true,
    constraints: [
      'Only existing note pitches may change; keep event IDs, note count, timing, rests, chords, drums, all other parts, other occurrences, meter, tempo, locks, lyrics, and renderer status fixed.',
      'Use one exact selected part and only event IDs in this frozen context. Return at most 128 changed note IDs.',
      'This is a symbolic proposal, not a claim about rendered tone, audio, listening, or musical acceptance.'
    ]
  };
  return { ...snapshot, contextSha256: sha256Hex(stableJson(snapshot)) };
}

export function buildCompositionSelectionContext(document, baseRevisionId, selection) {
  const composition = document?.composition;
  if (!composition) contextError('The current Plan revision has no composition document.');
  if (composition.schemaVersion === 2) return buildConnectedCompositionSelectionContext(document, baseRevisionId, selection);
  const baseCompositionSha256 = sha256Hex(stableJson(composition));
  const section = composition.sections.find(item => item.sectionInstanceId.toLowerCase() === selection.sectionInstanceId.toLowerCase());
  const instance = document.sectionInstances.find(item => item.id.toLowerCase() === selection.sectionInstanceId.toLowerCase());
  if (!section || !instance) contextError('The selected section occurrence is not present in this Plan revision.');
  if (instance.occurrence !== selection.occurrence) contextError('The selected section occurrence number is stale.');
  const definition = document.sectionDefinitions.find(item => item.id.toLowerCase() === instance.sectionDefinitionId.toLowerCase());
  if (!definition) contextError('The selected section has no current section definition.');
  if (definition.preserveState === 'hard_lock') contextError('The selected section is hard-locked and cannot receive a musical composition edit.');
  const lastBar = selection.firstBar + selection.barCount - 1;
  const sectionLastBar = section.firstBar + section.barCount - 1;
  if (selection.firstBar < section.firstBar || lastBar > sectionLastBar) contextError('The frozen composition selection range falls outside the selected section occurrence.');
  const score = scoreFromComposition(composition);
  const meterHeader = score.headerLines.find(line => line.startsWith('M:'));
  const gridHeader = score.headerLines.find(line => line.startsWith('L:'));
  if (meterHeader !== `M:${composition.meter.numerator}/${composition.meter.denominator}` || gridHeader !== 'L:1/16') {
    contextError('The selected score does not use the composition meter and supported 16th-note event grid.');
  }
  const sectionRoles = supportedRoles(document, section);
  const parts = score.tracks.map(track => ({
    partId: track.id,
    name: trackLabel(track),
    supportedRoles: sectionRoles.filter(role => partSupportsRole(track.id, trackLabel(track), role.name)).map(role => role.name)
  }));
  if (selection.partId && !parts.some(item => item.partId === selection.partId)) contextError('The frozen selection names a score part that does not exist in this Plan revision.');
  if (selection.role && !sectionRoles.some(role => normalizeRole(role.name) === normalizeRole(selection.role))) contextError('The frozen selection names an instrument role that is not supported in this section.');
  if (selection.role) {
    const matchedRole = sectionRoles.find(role => normalizeRole(role.name) === normalizeRole(selection.role));
    if (matchedRole?.state !== 'composed') contextError('The selected instrument role is advisory or deferred and has no editable symbolic phrase.');
    if (!parts.some(part => part.supportedRoles.some(role => normalizeRole(role) === normalizeRole(selection.role)))) contextError('The selected instrument role has no matching symbolic score part in this section.');
  }
  const selectedEvents = allSectionEvents(composition, score, section, selection.firstBar, lastBar);
  const harmony = composition.harmony.map((item, index) => ({ ...item, eventId: phraseHarmonyId(index, item), index }))
    .filter(item => item.firstBar <= lastBar && item.firstBar + item.barCount - 1 >= selection.firstBar);
  const eventById = new Map(selectedEvents.map(event => [event.eventId.toLowerCase(), event]));
  const harmonyById = new Map(harmony.map(item => [item.eventId.toLowerCase(), item]));
  for (const eventId of selection.eventIds) {
    const event = eventById.get(eventId) ?? harmonyById.get(eventId);
    if (!event) contextError('A frozen event reference is outside the selected occurrence or explicit bar range.');
    if (selection.partId && event.partId && event.partId !== selection.partId) contextError('A frozen event reference belongs to a different score part.');
    if (selection.role && event.partId) {
      const part = parts.find(item => item.partId === event.partId);
      if (!part?.supportedRoles.some(role => normalizeRole(role) === normalizeRole(selection.role))) contextError('A frozen event reference does not belong to the selected instrument role.');
    }
  }
  const motifs = composition.motifs.flatMap(motif => {
    if (!section.motifIds.includes(motif.id)) return [];
    const placements = composition.placements.filter(item => item.motifId === motif.id && item.sectionInstanceId.toLowerCase() === section.sectionInstanceId.toLowerCase());
    const overlapping = placements.filter(placement => placement.firstBar <= lastBar && placement.firstBar + motif.lengthBars * placement.repetitions - 1 >= selection.firstBar);
    return overlapping.length ? [{ id: motif.id, name: motif.name, role: motif.role, lengthBars: motif.lengthBars, events: motif.events, ending: motif.ending, placements: overlapping }] : [];
  });
  if (selection.phraseIds.some(phraseId => !motifs.some(motif => motif.id === phraseId))) contextError('A frozen phrase reference does not overlap the selected section occurrence and explicit range.');
  const previous = composition.sections.find(item => item.firstBar + item.barCount === section.firstBar) ?? null;
  const next = composition.sections.find(item => item.firstBar === sectionLastBar + 1) ?? null;
  const boundaryEvents = neighbor => {
    if (!neighbor) return [];
    const bar = neighbor.firstBar < section.firstBar ? neighbor.firstBar + neighbor.barCount - 1 : neighbor.firstBar;
    return allSectionEvents(composition, score, neighbor, bar, bar).map(event => ({ ...event }));
  };
  const adjacent = {
    previous: previous ? { section: sectionSummary(previous), boundaryBar: previous.firstBar + previous.barCount - 1, events: boundaryEvents(previous) } : null,
    next: next ? { section: sectionSummary(next), boundaryBar: next.firstBar, events: boundaryEvents(next) } : null
  };
  const lyricsContext = { state: definition.lyricsState, text: null, privateContentOmitted: true };
  const snapshot = {
    schemaVersion: 1,
    basePlanRevisionId: baseRevisionId,
    baseCompositionSha256,
    selection,
    selectionSha256: sha256Hex(stableJson(selection)),
    selectedSection: sectionSummary(section),
    selectedDefinition: { id: definition.id, name: definition.name, kind: definition.kind, preserveState: definition.preserveState },
    selectedInstance: { id: instance.id, occurrence: instance.occurrence, preserveMelody: instance.preserveMelody === true },
    locks: { preserveState: definition.preserveState, preserveMelody: instance.preserveMelody === true },
    range: { firstBar: selection.firstBar, barCount: selection.barCount, lastBar },
    parts,
    instrumentRoles: sectionRoles,
    selectedEvents: selection.eventIds.length ? selection.eventIds.map(id => eventById.get(id) ?? harmonyById.get(id)) : selectedEvents,
    events: selectedEvents,
    harmony,
    phrases: motifs,
    adjacent,
    meter: composition.meter,
    key: composition.key,
    tempoMap: composition.tempoMap.filter(item => item.bar <= lastBar && (composition.tempoMap.find(nextTempo => nextTempo.bar > item.bar)?.bar ?? Infinity) >= selection.firstBar),
    lyricsContext,
    symbolicOnly: true,
    constraints: [
      'Use only the frozen section occurrence, explicit bar range, selected part/role, selected event IDs, and selected phrase IDs.',
      'Do not change section identity, occurrence order, bar totals, meter, tempo, shared phrases, neighboring boundary events, locks, lyrics, or native renderer projection.',
      'Return changed symbolic events or harmony only; if the request is unclear or unsupported, return no operations and ask a concise question.',
      'This is a symbolic proposal, not a claim about rendered tone, audio, listening, or musical acceptance.'
    ]
  };
  return { ...snapshot, contextSha256: sha256Hex(stableJson(snapshot)) };
}

/** Bind a user-facing part or role selection to one exact score part and its in-range event IDs. */
export function resolveCompositionSelection(document, baseRevisionId, selection) {
  const initial = buildCompositionSelectionContext(document, baseRevisionId, selection);
  if (document?.composition?.schemaVersion === 2) {
    if (selection.targetKind === 'section') return { selection, compositionContext: initial };
    const parts = initial.parts.filter(part => (!selection.partId || part.partId.toLowerCase() === selection.partId.toLowerCase())
      && (!selection.role || part.supportedRoles.some(role => normalizeRole(role) === normalizeRole(selection.role))));
    if (parts.length !== 1) contextError(parts.length ? 'The selected role maps to more than one connected-song part; choose one stable part.' : 'The selected role has no pitched events in this occurrence.');
    const part = parts[0];
    const eventIds = selection.eventIds.length ? selection.eventIds
      : initial.events.filter(event => event.partId.toLowerCase() === part.partId.toLowerCase() && event.kind === 'note').map(event => event.eventId.toLowerCase());
    if (!eventIds.length) contextError('The selected connected-song part has no pitched note events in this occurrence.');
    const resolvedSelection = { ...selection, partId: part.partId.toLowerCase(), role: null, eventIds };
    return { selection: resolvedSelection, compositionContext: buildCompositionSelectionContext(document, baseRevisionId, resolvedSelection) };
  }
  if (selection.targetKind !== 'part' && !selection.partId && !selection.role) {
    return { selection, compositionContext: initial };
  }

  const matchingParts = initial.parts.filter(part => {
    if (selection.partId && part.partId !== selection.partId) return false;
    return !selection.role || part.supportedRoles.some(role => normalizeRole(role) === normalizeRole(selection.role));
  });
  if (matchingParts.length !== 1) {
    contextError(matchingParts.length
      ? 'The selected instrument role maps to more than one score part; choose one explicit part.'
      : 'The selected instrument role has no supported score part in this section.');
  }

  const part = matchingParts[0];
  const eventIds = selection.eventIds.length
    ? selection.eventIds
    : initial.events.filter(event => event.partId === part.partId).map(event => event.eventId);
  if (!eventIds.length) contextError('The selected score part has no events in the frozen range.');
  const resolvedSelection = { ...selection, partId: part.partId, eventIds };
  return {
    selection: resolvedSelection,
    compositionContext: buildCompositionSelectionContext(document, baseRevisionId, resolvedSelection)
  };
}

function validateSelectionSnapshot(sourceDocument, context) {
  const composition = sourceDocument.composition;
  const snapshot = context?.compositionContext;
  const selection = context?.compositionSelection;
  if (!composition || !snapshot || !selection) editError('Bounded composition edits require a resolved frozen composition selection.');
  if (snapshot.selectionSha256 !== sha256Hex(stableJson(selection)) || stableJson(snapshot.selection) !== stableJson(selection)) editError('The resolved composition selection does not match the frozen request selection.');
  if (typeof context.basePlanRevisionId !== 'string'
      || snapshot.basePlanRevisionId?.toLowerCase() !== context.basePlanRevisionId.toLowerCase()) editError('The composition selection is bound to a different base Plan revision.', 409);
  if (snapshot.baseCompositionSha256 !== sha256Hex(stableJson(composition))) editError('The composition selection became stale before proposal compilation.', 409);
  const { contextSha256, ...unsigned } = snapshot;
  if (contextSha256 !== sha256Hex(stableJson(unsigned))) editError('The resolved composition selection context failed its integrity check.');
  return { composition, snapshot, selection, score: scoreFromComposition(composition) };
}

function midiForOutput(midi) {
  const pitch = midi % 12;
  const names = ['C', null, 'D', null, 'E', 'F', null, 'G', null, 'A', null, 'B'];
  const sharpNames = { 1: '^C', 3: '^D', 6: '^F', 8: '^G', 10: '^A' };
  const octave = Math.floor(midi / 12) - 1;
  const letter = names[pitch] || sharpNames[pitch];
  const naturalName = names[pitch] || sharpNames[pitch].slice(1);
  const accidental = names[pitch] ? '' : '^';
  const note = `${accidental}${naturalName}`;
  return octave <= 4 ? `${note}${','.repeat(4 - octave)}` : `${note.toLowerCase()}${"'".repeat(octave - 5)}`;
}

function validateReplacementEvents(events, operation, ticksPerBar) {
  if (!Array.isArray(events) || events.length < 1 || events.length > 512) editError('A bounded musical replacement must contain 1 through 512 timed events.');
  const firstBar = operation.firstBar;
  const lastBar = firstBar + operation.barCount - 1;
  const byBar = new Map(Array.from({ length: operation.barCount }, (_, index) => [firstBar + index, []]));
  for (const [index, event] of events.entries()) {
    if (!event || Object.keys(event).some(key => !['sourceEventId', 'bar', 'start16th', 'duration16ths', 'kind', 'midi'].includes(key))) editError(`Replacement event ${index} contains unsupported fields.`);
    if (event.sourceEventId !== null && (typeof event.sourceEventId !== 'string' || !/^[0-9a-f-]{36}$/i.test(event.sourceEventId))) editError(`Replacement event ${index} has an invalid sourceEventId.`);
    if (!Number.isSafeInteger(event.bar) || event.bar < firstBar || event.bar > lastBar) editError(`Replacement event ${index} falls outside the explicit bar range.`);
    if (!Number.isSafeInteger(event.start16th) || event.start16th < 0 || !Number.isSafeInteger(event.duration16ths) || event.duration16ths < 1 || event.start16th + event.duration16ths > ticksPerBar) editError(`Replacement event ${index} has invalid timing for the selected meter.`);
    if (!['note', 'rest'].includes(event.kind)) editError(`Replacement event ${index} must be a note or rest in the supported voice grid.`);
    if (event.kind === 'note' && (!Number.isSafeInteger(event.midi) || event.midi < 24 || event.midi > 96)) editError(`Replacement note ${index} must use MIDI 24–96.`);
    if (event.kind === 'rest' && event.midi !== null && event.midi !== undefined) editError(`Replacement rest ${index} must use midi:null or omit MIDI pitch.`);
    byBar.get(event.bar).push({ ...event, midi: event.kind === 'note' ? event.midi : null });
  }
  for (const [bar, items] of byBar) {
    items.sort((a, b) => a.start16th - b.start16th);
    let cursor = 0;
    for (const event of items) {
      if (event.start16th !== cursor) editError(`Replacement events in bar ${bar} must cover the complete 16th-note bar without overlaps or gaps.`);
      cursor += event.duration16ths;
    }
    if (cursor !== ticksPerBar) editError(`Replacement events in bar ${bar} must total exactly ${ticksPerBar} 16th-note ticks.`);
  }
  return [...byBar.entries()].flatMap(([bar, items]) => items.map(event => ({ ...event, bar })));
}

function serializeReplacementBar(events, ticksPerBar) {
  const tokens = events.map(event => event.kind === 'rest'
    ? `z${event.duration16ths}`
    : `${midiForOutput(event.midi)}${event.duration16ths}`);
  if (events.reduce((sum, event) => sum + event.duration16ths, 0) !== ticksPerBar) editError('The compiled voice bar does not preserve its declared total duration.');
  return tokens.join(' ');
}

function roleAndPartForOperation(selection, snapshot, operation) {
  const part = snapshot.parts.find(item => item.partId === operation.partId);
  if (!part) editError('The operation names a score part outside the selected composition context.');
  const roles = snapshot.instrumentRoles || [];
  const role = roles.find(item => normalizeRole(item.name) === normalizeRole(operation.role));
  if (!role || role.state !== 'composed') editError('The operation names an unsupported, advisory, or deferred instrument role.');
  if (!part.supportedRoles.some(item => normalizeRole(item) === normalizeRole(operation.role))) editError('The selected score part does not implement the requested instrument role.');
  if (selection.targetKind === 'part') {
    if (selection.partId && selection.partId !== operation.partId) editError('The operation part does not match the frozen part selection.');
    if (selection.role && normalizeRole(selection.role) !== normalizeRole(operation.role)) editError('The operation role does not match the frozen instrument-role selection.');
  }
  if (selection.role && normalizeRole(selection.role) !== normalizeRole(operation.role)) editError('The operation role is outside the frozen composition selection.');
  return role;
}

function phraseBinding(composition, snapshot, selection, section, operation) {
  const phraseId = operation.phraseId;
  if (typeof phraseId !== 'string' || !snapshot.phrases.some(item => item.id === phraseId)
      || (selection.targetKind === 'phrase' && !selection.phraseIds.includes(phraseId))) editError('The phrase operation must use a stable phrase ID from the frozen selection context.');
  const motif = composition.motifs.find(item => item.id === phraseId);
  if (!motif || !section.motifIds.includes(phraseId)) editError('The phrase ID does not identify a phrase in the selected section occurrence.');
  if (operation.firstBar < selection.firstBar || operation.firstBar + operation.barCount - 1 > selection.firstBar + selection.barCount - 1) editError('Phrase replacement falls outside the frozen bar range.');
  const selectedPlacement = composition.placements.filter(item => item.motifId === phraseId && item.sectionInstanceId.toLowerCase() === section.sectionInstanceId.toLowerCase());
  if (selectedPlacement.length !== 1 || selectedPlacement[0].repetitions !== 1
      || selectedPlacement[0].firstBar !== operation.firstBar || motif.lengthBars !== operation.barCount) {
    editError('This phrase is repeated, shared, or only partly selected; a local phrase edit cannot preserve its identity safely.');
  }
  if (composition.placements.some(item => item.motifId === phraseId && item.sectionInstanceId.toLowerCase() !== section.sectionInstanceId.toLowerCase())) {
    editError('This phrase is shared with another section occurrence and cannot be rewritten as a local edit.');
  }
  return motif;
}

function validateOperationRange(selection, operation, { wholeSelection = false } = {}) {
  if (typeof operation.sectionInstanceId !== 'string'
      || operation.sectionInstanceId.toLowerCase() !== selection.sectionInstanceId) editError('The operation must use the exact frozen section occurrence identity.');
  if (!Number.isSafeInteger(operation.firstBar) || operation.firstBar < selection.firstBar
      || !Number.isSafeInteger(operation.barCount) || operation.barCount < 1
      || operation.firstBar + operation.barCount - 1 > selection.firstBar + selection.barCount - 1) {
    editError('The operation must use an explicit whole-bar range inside the frozen selection.');
  }
  if (wholeSelection && (operation.firstBar !== selection.firstBar || operation.barCount !== selection.barCount)) {
    editError('This phrase operation must cover the complete frozen phrase range.');
  }
}

function rolePreservesMelody(role) {
  return /\b(?:melody|melodic|lead|vocal|topline)\b/i.test(role);
}

function phraseRoleEvents(motif, baseEvents, partId, partName, role, firstBar) {
  const groupedRoles = [...new Set(motif.events.map(event => event.role))]
    .filter(motifRole => partSupportsRole(partId, partName, motifRole));
  const matches = groupedRoles.map(motifRole => {
    const entries = motif.events.filter(event => event.role === motifRole);
    const matched = entries.map(entry => {
      const globalBar = firstBar + entry.barOffset;
      return baseEvents.find(event => event.partId === partId
        && event.globalBar === globalBar
        && event.start16th === entry.start16th
        && event.duration16ths === entry.duration16ths
        && event.kind === entry.kind
        && (event.kind === 'note' ? event.midi === entry.midi : true));
    });
    return { motifRole, entries, matched };
  }).filter(item => item.entries.length && item.matched.every(Boolean));
  if (matches.length !== 1) editError(`The selected phrase does not identify one unambiguous ${role} event group in ${partId}.`);
  return matches[0];
}

function updatePhraseEvents(motif, phraseRole, mappedEvents, eventIdentityMap, firstBar, roleName) {
  const originalIds = new Set(phraseRole.matched.map(event => event.eventId.toLowerCase()));
  const retained = motif.events.filter(event => event.role !== phraseRole.motifRole);
  const replacement = mappedEvents.filter(event => event.sourceEventId && originalIds.has(event.sourceEventId.toLowerCase()) || event.sourceEventId === null)
    .map(event => {
      const before = event.sourceEventId ? eventIdentityMap.get(event.sourceEventId.toLowerCase()) : null;
      const original = before && phraseRole.entries.find(item => item.start16th === before.start16th && item.barOffset === before.globalBar - firstBar);
      return {
        barOffset: event.bar - firstBar,
        start16th: event.start16th,
        duration16ths: event.duration16ths,
        kind: event.kind,
        ...(event.kind === 'note' ? { midi: event.midi } : {}),
        role: phraseRole.motifRole,
        articulation: original?.articulation ?? 'plain',
        sourceStatus: original?.sourceStatus ?? 'draft_choice'
      };
    });
  if (!replacement.length) editError(`The phrase replacement would remove every authored event for ${roleName}.`);
  motif.events = [...retained, ...replacement].sort((a, b) => a.barOffset - b.barOffset || a.start16th - b.start16th || a.role.localeCompare(b.role));
}

function editCompositionHarmony(sourceDocument, document, context, operation) {
  const { composition, snapshot, selection } = validateSelectionSnapshot(sourceDocument, context);
  validateOperationRange(selection, operation);
  const operationFirstBar = operation.firstBar;
  const operationLastBar = operationFirstBar + operation.barCount - 1;
  if (selection.targetKind === 'part') editError('Harmony events cannot be edited through a part-only selection; select the section or phrase harmony events.');
  const instance = sourceDocument.sectionInstances.find(item => item.id.toLowerCase() === selection.sectionInstanceId);
  const definition = sourceDocument.sectionDefinitions.find(item => item.id.toLowerCase() === instance?.sectionDefinitionId.toLowerCase());
  if (definition?.preserveState === 'hard_lock') editError('The selected section is hard-locked and cannot receive a harmony edit.');
  if (!Array.isArray(operation.changes) || operation.changes.length < 1 || operation.changes.length > 64) editError('Harmony edits must contain 1 through 64 actual chord changes.');
  const selectedHarmony = snapshot.harmony.filter(item => item.firstBar <= operationLastBar && item.firstBar + item.barCount - 1 >= operationFirstBar);
  const ids = new Set();
  const changes = operation.changes.map((change, index) => {
    if (!change || Object.keys(change).some(key => !['eventId', 'symbol', 'bassMidi', 'voicingMidi'].includes(key))) editError(`Harmony change ${index} contains unsupported fields.`);
    const before = selectedHarmony.find(item => item.eventId.toLowerCase() === String(change.eventId).toLowerCase());
    if (!before || ids.has(before.eventId.toLowerCase())) editError(`Harmony change ${index} must identify one selected base harmony event exactly once.`);
    ids.add(before.eventId.toLowerCase());
    if (selection.eventIds.length && !selection.eventIds.includes(before.eventId.toLowerCase())) editError('The harmony event is outside the frozen event references.');
    if (before.firstBar < operationFirstBar || before.firstBar + before.barCount - 1 > operationLastBar) editError('The harmony event crosses outside the selected whole-bar range.');
    const after = { ...before };
    delete after.eventId;
    delete after.index;
    if (change.symbol !== null && change.symbol !== undefined) {
      if (typeof change.symbol !== 'string' || !change.symbol.trim() || change.symbol.length > 24 || /[\u0000-\u001f\u007f]/.test(change.symbol)) editError(`Harmony change ${index} has an unsupported chord symbol.`);
      after.symbol = change.symbol;
    }
    if (change.bassMidi !== null && change.bassMidi !== undefined) {
      if (!Number.isSafeInteger(change.bassMidi) || change.bassMidi < 24 || change.bassMidi > 60) editError(`Harmony change ${index} bassMidi must be MIDI 24–60.`);
      after.bassMidi = change.bassMidi;
    }
    if (change.voicingMidi !== null && change.voicingMidi !== undefined) {
      if (!Array.isArray(change.voicingMidi) || change.voicingMidi.length < 2 || change.voicingMidi.length > 8
          || change.voicingMidi.some((note, pitchIndex) => !Number.isSafeInteger(note) || note < 24 || note > 88 || (pitchIndex > 0 && note <= change.voicingMidi[pitchIndex - 1]))) {
        editError(`Harmony change ${index} voicingMidi must contain 2–8 unique pitches in ascending order from MIDI 24–88.`);
      }
      after.voicingMidi = [...change.voicingMidi];
    }
    if (operation.type === 'change_composition_harmony'
        && (typeof change.symbol !== 'string' || after.symbol === before.symbol)) {
      editError(`Harmony change ${index} must change the chord symbol to claim a reharmonization.`);
    }
    if (operation.type === 'change_composition_harmony'
        && (!Array.isArray(before.voicingMidi) || !Array.isArray(after.voicingMidi)
          || stableJson(before.voicingMidi) === stableJson(after.voicingMidi))) {
      editError(`Harmony change ${index} must change the authored chord pitches as well as the symbol.`);
    }
    if (operation.type === 'change_composition_voicing'
        && (change.symbol !== null || after.symbol !== before.symbol)) {
      editError(`Voicing change ${index} must leave the chord symbol unchanged.`);
    }
    if ((before.bassMidi ?? null) !== (after.bassMidi ?? null)) {
      throw new HttpError(409, 'composition_voicing_unsupported',
        `Harmony change ${index} cannot change independent bass movement; edit the bass part separately.`);
    }
    if (stableJson({ symbol: before.symbol, bassMidi: before.bassMidi ?? null, voicingMidi: before.voicingMidi ?? null })
        === stableJson({ symbol: after.symbol, bassMidi: after.bassMidi ?? null, voicingMidi: after.voicingMidi ?? null })) editError(`Harmony change ${index} does not change the selected chord event.`);
    if (after.voicingMidi && !harmonyVoicingMatchesSymbol(after.symbol, after.voicingMidi, after.bassMidi)) editError(`The proposed ${after.symbol} chord symbol does not match its MIDI voicing and bass note.`);
    if (!after.voicingMidi && after.bassMidi !== undefined && after.bassMidi !== null
        && !harmonyVoicingMatchesSymbol(after.symbol, [after.bassMidi, after.bassMidi + 12], after.bassMidi)) {
      editError(`The proposed ${after.symbol} bass note is not compatible with its chord symbol.`);
    }
    return { eventId: before.eventId, index: before.index, before: { symbol: before.symbol, bassMidi: before.bassMidi ?? null, voicingMidi: before.voicingMidi ?? null }, after: { symbol: after.symbol, bassMidi: after.bassMidi ?? null, voicingMidi: after.voicingMidi ?? null } };
  });
  const next = structuredClone(document.composition);
  for (const change of changes) {
    const chord = next.harmony[change.index];
    chord.symbol = change.after.symbol;
    if (change.after.bassMidi === null) delete chord.bassMidi; else chord.bassMidi = change.after.bassMidi;
    if (change.after.voicingMidi === null) delete chord.voicingMidi; else chord.voicingMidi = [...change.after.voicingMidi];
  }
  const score = projectVoicingChangesToScore(composition, scoreFromComposition(next), changes, {
    allowSymbolChanges: operation.type === 'change_composition_harmony'
  }).score;
  next.score = score;
  next.reviewState = 'review_required';
  next.rehearsal = deriveCompositionRehearsal(next, score);
  document.composition = next;
  return {
    type: operation.type,
    sectionInstanceId: selection.sectionInstanceId,
    firstBar: operationFirstBar,
    barCount: operation.barCount,
    selectionSha256: snapshot.selectionSha256,
    basePlanRevisionId: snapshot.basePlanRevisionId,
    baseCompositionSha256: snapshot.baseCompositionSha256,
    changedEventIds: changes.map(item => item.eventId),
    harmonyChanges: changes.map(item => ({ eventId: item.eventId, firstBar: composition.harmony[item.index].firstBar, before: item.before, after: item.after })),
    explanation: operation.explanation
  };
}

function editCompositionPart(sourceDocument, document, context, operation) {
  const { composition, snapshot, selection, score: sourceScore } = validateSelectionSnapshot(sourceDocument, context);
  validateOperationRange(selection, operation, { wholeSelection: true });
  const firstBar = selection.firstBar;
  const lastBar = firstBar + selection.barCount - 1;
  const section = composition.sections.find(item => item.sectionInstanceId.toLowerCase() === selection.sectionInstanceId);
  const sourceDefinition = sourceDocument.sectionDefinitions.find(item => item.id.toLowerCase() === sourceDocument.sectionInstances.find(instance => instance.id.toLowerCase() === selection.sectionInstanceId)?.sectionDefinitionId.toLowerCase());
  const sourceInstance = sourceDocument.sectionInstances.find(item => item.id.toLowerCase() === selection.sectionInstanceId);
  if (!section || sourceDefinition?.preserveState === 'hard_lock') editError('The selected section is hard-locked and cannot receive a composition edit.');
  roleAndPartForOperation(selection, snapshot, operation);
  if (sourceInstance?.preserveMelody === true && rolePreservesMelody(operation.role)) editError('The selected section lock preserves its melody and cannot receive this instrument-role edit.');
  const motif = phraseBinding(composition, snapshot, selection, section, operation);
  const selectedPart = sourceScore.tracks.find(track => track.id === operation.partId);
  if (!selectedPart) editError('The requested score part is unavailable in the exact base revision.');
  const ticksPerBar = composition.meter.numerator * 16 / composition.meter.denominator;
  const baseEvents = allSectionEvents(composition, sourceScore, section, firstBar, lastBar);
  const partEvents = baseEvents.filter(event => event.partId === operation.partId);
  if (partEvents.some(event => event.kind === 'chord' || event.tie)) editError('This part contains chord clusters or ties that the bounded phrase editor cannot safely rewrite.');
  const expectedIds = partEvents.map(event => event.eventId.toLowerCase()).sort();
  if (!Array.isArray(operation.eventIds) || operation.eventIds.length !== expectedIds.length
      || operation.eventIds.some(id => typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id))
      || stableJson([...operation.eventIds.map(id => id.toLowerCase())].sort()) !== stableJson(expectedIds)) {
    editError('The operation must carry the complete stable event-ID set for its selected part and bar range.');
  }
  const replacementEvents = validateReplacementEvents(operation.events, operation, ticksPerBar);
  const identityMap = new Map(partEvents.map(event => [event.eventId.toLowerCase(), event]));
  const usedSourceIds = new Set();
  for (const event of replacementEvents) {
    if (event.sourceEventId === null) continue;
    const id = event.sourceEventId.toLowerCase();
    if (!identityMap.has(id) || usedSourceIds.has(id)) editError('A replacement event references a stale or duplicated source event identity.');
    usedSourceIds.add(id);
  }
  if (selection.eventIds.length) {
    for (const original of partEvents) {
      const selected = selection.eventIds.includes(original.eventId.toLowerCase());
      if (!selected && !usedSourceIds.has(original.eventId.toLowerCase())) editError('A non-selected event would be removed from the frozen part range.');
      if (!selected) {
        const after = replacementEvents.find(event => event.sourceEventId?.toLowerCase() === original.eventId.toLowerCase());
        if (!after || after.bar !== original.globalBar || after.start16th !== original.start16th || after.duration16ths !== original.duration16ths
            || after.kind !== original.kind || (after.midi ?? null) !== (original.midi ?? null)) editError('The operation changed content outside the frozen event references.');
      }
    }
  }
  const sourceEventsByBar = new Map();
  for (const event of partEvents) {
    if (!sourceEventsByBar.has(event.globalBar)) sourceEventsByBar.set(event.globalBar, []);
    sourceEventsByBar.get(event.globalBar).push(event);
  }
  const mappedEvents = replacementEvents.map(event => ({ ...event }));
  if (operation.type === 'change_composition_rhythm') {
    if (usedSourceIds.size !== partEvents.length) editError('A rhythm edit must retain the stable identity of every source event.');
    for (const event of mappedEvents) {
      const before = identityMap.get(event.sourceEventId.toLowerCase());
      if (!before || event.kind !== before.kind || (event.midi ?? null) !== (before.midi ?? null)) editError('A rhythm edit may change event timing only; pitch, rests, and event count must remain fixed.');
    }
  }
  const beforeProjection = partEvents.map(event => ({ bar: event.globalBar, start16th: event.start16th, duration16ths: event.duration16ths, kind: event.kind, midi: event.midi ?? null }));
  const afterProjection = mappedEvents.map(event => ({ bar: event.bar, start16th: event.start16th, duration16ths: event.duration16ths, kind: event.kind, midi: event.midi ?? null }));
  if (stableJson(beforeProjection) === stableJson(afterProjection)) editError('The proposed musical operation contains no actual event changes.');
  if (selection.eventIds.length && !partEvents.some(event => selection.eventIds.includes(event.eventId.toLowerCase())
      && !mappedEvents.some(after => after.sourceEventId?.toLowerCase() === event.eventId.toLowerCase()
        && after.bar === event.globalBar && after.start16th === event.start16th && after.duration16ths === event.duration16ths
        && after.kind === event.kind && (after.midi ?? null) === (event.midi ?? null)))) editError('The proposed operation does not change any frozen selected event.');
  const phraseRole = phraseRoleEvents(motif, partEvents, operation.partId, trackLabel(selectedPart), operation.role, firstBar);
  if (phraseRole.matched.length !== partEvents.length) editError('The selected part range contains events outside the chosen phrase role; select a phrase with a complete, unambiguous part projection.');
  const motifCopy = structuredClone(document.composition.motifs.find(item => item.id === motif.id) ?? motif);
  const currentScore = scoreFromComposition(document.composition);
  const track = currentScore.tracks.find(item => item.id === operation.partId);
  if (!track) editError('The target part disappeared while compiling the proposal.');
  const directivesByBar = new Map();
  for (let bar = firstBar; bar <= lastBar; bar += 1) {
    const directives = track.bars[bar - 1].match(/\[Q:\d+\/\d+=\d+\]/g) || [];
    directivesByBar.set(bar, directives);
    const barEvents = mappedEvents.filter(event => event.bar === bar).sort((a, b) => a.start16th - b.start16th);
    track.bars[bar - 1] = [...directives, serializeReplacementBar(barEvents, ticksPerBar)].filter(Boolean).join(' ');
  }
  updatePhraseEvents(motifCopy, phraseRole, mappedEvents, identityMap, firstBar, operation.role);
  const next = structuredClone(document.composition);
  next.score = currentScore;
  next.motifs = next.motifs.map(item => item.id === motif.id ? motifCopy : item);
  next.reviewState = 'review_required';
  next.rehearsal = deriveCompositionRehearsal(next, currentScore);
  document.composition = next;
  const changedEventIds = partEvents.filter(before => {
    const after = mappedEvents.find(event => event.sourceEventId?.toLowerCase() === before.eventId.toLowerCase());
    return !after || after.bar !== before.globalBar || after.start16th !== before.start16th || after.duration16ths !== before.duration16ths || after.kind !== before.kind || (after.midi ?? null) !== (before.midi ?? null);
  }).map(event => event.eventId);
  return {
    type: operation.type,
    sectionInstanceId: selection.sectionInstanceId,
    firstBar,
    barCount: selection.barCount,
    partId: operation.partId,
    role: operation.role,
    phraseId: motif.id,
    eventIds: [...operation.eventIds],
    selectionSha256: snapshot.selectionSha256,
    basePlanRevisionId: snapshot.basePlanRevisionId,
    baseCompositionSha256: snapshot.baseCompositionSha256,
    changes: mappedEvents,
    changedEventIds,
    harmonyChanges: [],
    explanation: operation.explanation
  };
}

export function applyBoundedCompositionOperation(sourceDocument, document, operation, { context }) {
  if (!isBoundedCompositionOperation(operation?.type)) editError('Unsupported bounded composition operation.');
  if (['change_composition_harmony', 'change_composition_voicing'].includes(operation.type)) return editCompositionHarmony(sourceDocument, document, context, operation);
  return editCompositionPart(sourceDocument, document, context, operation);
}

export function finalizeBoundedCompositionProposal(sourceDocument, document, operations, { context, requestMessageId }) {
  const compositionOperations = operations.filter(operation => isBoundedCompositionOperation(operation.type));
  if (!compositionOperations.length) return;
  if (compositionOperations.length !== operations.length) editError('Musical composition edits must be an atomic proposal containing only composition operations.');
  const { snapshot, selection } = validateSelectionSnapshot(sourceDocument, context);
  if (compositionOperations.some(operation => operation.sectionInstanceId.toLowerCase() !== selection.sectionInstanceId
      || operation.firstBar < selection.firstBar
      || operation.firstBar + operation.barCount - 1 > selection.firstBar + selection.barCount - 1)) editError('Compound composition edits must stay inside one frozen occurrence and bar range.');
  const changedEventIds = [...new Set(compositionOperations.flatMap(operation => operation.changedEventIds || []))];
  const changedHarmonyIds = [...new Set(compositionOperations.flatMap(operation => operation.harmonyChanges || []).map(item => item.eventId))];
  if (!changedEventIds.length && !changedHarmonyIds.length) editError('The composition proposal contains no actual changed event or harmony.');
  const score = document.composition.score ?? scoreFromComposition(document.composition);
  if (score.editProvenance.some(entry => entry.requestMessageId.toLowerCase() === requestMessageId.toLowerCase())) editError('The request already has composition edit provenance.');
  score.editProvenance.push({
    requestMessageId,
    basePlanRevisionId: snapshot.basePlanRevisionId,
    baseCompositionSha256: snapshot.baseCompositionSha256,
    sectionInstanceId: selection.sectionInstanceId,
    firstBar: selection.firstBar,
    barCount: selection.barCount,
    eventIds: [...new Set([...changedEventIds, ...changedHarmonyIds])],
    operationTypes: compositionOperations.map(operation => operation.type),
    authorship: 'model_assisted',
    applicationState: 'proposal',
    proposalId: null,
    appliedPlanRevisionId: null
  });
  document.composition.score = score;
  for (const operation of compositionOperations) {
    operation.requestMessageId = requestMessageId;
    operation.compositionSelection = structuredClone(selection);
  }
}

export function validateBoundedCompositionReceipts(beforeComposition, afterComposition, operations, context) {
  const musical = operations.filter(operation => isBoundedCompositionOperation(operation.type));
  if (!musical.length) return;
  const snapshot = context?.compositionContext;
  if (!snapshot) editError('Bounded composition receipts have no resolved selection context.');
  for (const operation of musical) {
    if (operation.selectionSha256 !== snapshot.selectionSha256
        || operation.basePlanRevisionId.toLowerCase() !== snapshot.basePlanRevisionId.toLowerCase()
        || operation.baseCompositionSha256 !== snapshot.baseCompositionSha256) editError('A composition operation receipt does not match its frozen selection and base revision.');
    const selection = snapshot.selection;
    if (typeof operation.sectionInstanceId !== 'string'
        || !Number.isSafeInteger(operation.firstBar) || operation.firstBar < 1
        || !Number.isSafeInteger(operation.barCount) || operation.barCount < 1
        || operation.sectionInstanceId.toLowerCase() !== selection.sectionInstanceId
        || operation.firstBar < selection.firstBar
        || operation.firstBar + operation.barCount - 1 > selection.firstBar + selection.barCount - 1) {
      editError('A saved composition operation escaped its frozen section occurrence or bar range.');
    }
    const isHarmonyOperation = operation.type === 'change_composition_harmony' || operation.type === 'change_composition_voicing';
    if (isHarmonyOperation) {
      if (selection.targetKind === 'part' || operation.partId || !Array.isArray(operation.harmonyChanges) || !operation.harmonyChanges.length
          || !Array.isArray(operation.changedEventIds)
          || stableJson([...operation.changedEventIds.map(id => id.toLowerCase())].sort())
            !== stableJson(operation.harmonyChanges.map(change => change.eventId.toLowerCase()).sort())) {
        editError('A saved harmony operation does not match a section or phrase chord-event selection.');
      }
      for (const change of operation.harmonyChanges) {
        const baseChord = snapshot.harmony.find(item => item.eventId.toLowerCase() === String(change.eventId).toLowerCase());
        const operationLastBar = operation.firstBar + operation.barCount - 1;
        const baseChordLastBar = baseChord ? baseChord.firstBar + baseChord.barCount - 1 : Number.POSITIVE_INFINITY;
        if (!baseChord || change.firstBar !== baseChord.firstBar
            || baseChord.firstBar < operation.firstBar || baseChordLastBar > operationLastBar) {
          editError('A saved harmony receipt range does not contain the exact base chord event it changed.');
        }
        if (operation.type === 'change_composition_harmony' && change.before?.symbol === change.after?.symbol) {
          editError('A saved reharmonization must change the chord symbol.');
        }
        if (operation.type === 'change_composition_voicing' && change.before?.symbol !== change.after?.symbol) {
          editError('A saved voicing change must preserve the chord symbol.');
        }
        if (!harmonyVoicingMatchesSymbol(change.after?.symbol, change.after?.voicingMidi, change.after?.bassMidi)) {
          editError('A saved harmony change has a chord symbol that does not match its MIDI voicing and bass note.');
        }
      }
    } else {
      if (!operation.partId || !Array.isArray(operation.changes) || !operation.changes.length || operation.harmonyChanges?.length) {
        editError('A saved phrase operation does not contain one exact part-event receipt.');
      }
      if (operation.type === 'change_composition_rhythm') {
        const eventIds = operation.changes.map(event => event.sourceEventId?.toLowerCase()).filter(Boolean);
        if (eventIds.length !== operation.changes.length || new Set(eventIds).size !== eventIds.length) {
          editError('A saved rhythm change must preserve every stable source event identity exactly once.');
        }
      }
    }
    if (operation.partId) {
      if (selection.partId && operation.partId !== selection.partId) editError('A saved composition operation changed a different part than the frozen selection.');
      if (selection.role && normalizeRole(operation.role) !== normalizeRole(selection.role)) editError('A saved composition operation changed a different role than the frozen selection.');
      if (!snapshot.parts.some(part => part.partId === operation.partId
          && part.supportedRoles.some(role => normalizeRole(role) === normalizeRole(operation.role)))) {
        editError('A saved composition operation part and role are not supported by the frozen section.');
      }
      if (selection.phraseIds.length && !selection.phraseIds.includes(operation.phraseId)) editError('A saved composition operation changed a phrase outside the frozen phrase target.');
      if (selection.eventIds.length && operation.changedEventIds.some(id => !selection.eventIds.includes(id.toLowerCase()))) {
        editError('A saved composition operation changed an event outside the frozen event references.');
      }
    }
    if (operation.harmonyChanges?.length) {
      const frozenHarmonyIds = new Set(snapshot.harmony.map(item => item.eventId.toLowerCase()));
      if (operation.changedEventIds.some(id => !frozenHarmonyIds.has(id.toLowerCase()))) editError('A saved harmony operation changed a chord outside the frozen harmony range.');
      if (selection.eventIds.length && operation.changedEventIds.some(id => !selection.eventIds.includes(id.toLowerCase()))) {
        editError('A saved harmony operation changed a chord outside the frozen event references.');
      }
    }
  }
  const beforeScore = scoreFromComposition(beforeComposition);
  const afterScore = scoreFromComposition(afterComposition);
  if (beforeScore.title !== afterScore.title
      || stableJson(beforeScore.headerLines) !== stableJson(afterScore.headerLines)
      || stableJson(beforeScore.tracks.map(track => ({ id: track.id, declaration: track.declaration })) )
        !== stableJson(afterScore.tracks.map(track => ({ id: track.id, declaration: track.declaration })))) {
    editError('A composition proposal changed score identity, headers, or part declarations.');
  }
  const allowedTrackBars = new Set();
  const editedPhraseIds = new Set();
  const scoreHarmonyOperations = musical.filter(operation => ['change_composition_voicing', 'change_composition_harmony'].includes(operation.type));
  for (const operation of scoreHarmonyOperations) {
    const changes = operation.harmonyChanges.map(change => ({
      ...change,
      index: beforeComposition.harmony.findIndex((chord, index) => phraseHarmonyId(index, chord).toLowerCase() === change.eventId.toLowerCase())
    }));
    if (changes.some(change => change.index < 0
        || change.firstBar !== beforeComposition.harmony[change.index].firstBar
        || change.firstBar < operation.firstBar
        || change.firstBar + beforeComposition.harmony[change.index].barCount - 1 > operation.firstBar + operation.barCount - 1)) {
      editError('A saved harmony receipt does not map each changed event to its exact base chord and operation range.');
    }
    const expected = projectVoicingChangesToScore(beforeComposition, beforeScore, changes, {
      allowSymbolChanges: operation.type === 'change_composition_harmony'
    });
    const expectedTrack = expected.score.tracks.find(track => track.id === expected.trackId);
    const actualTrack = afterScore.tracks.find(track => track.id === expected.trackId);
    if (stableJson(expectedTrack) !== stableJson(actualTrack)) editError('The saved harmony proposal does not reproduce its exact authored score changes.');
    if (beforeComposition.rehearsal.abc === afterComposition.rehearsal.abc) editError('The saved harmony proposal has no effective rehearsal or score-conditioning change.');
    for (const bar of expected.changedBars) allowedTrackBars.add(`${expected.trackId}:${bar}`);
  }
  for (const operation of musical.filter(item => item.partId)) {
    const section = beforeComposition.sections.find(item => item.sectionInstanceId.toLowerCase() === operation.sectionInstanceId.toLowerCase());
    if (!section) editError('A composition event receipt names a missing base section.');
    const sourceEvents = allSectionEvents(beforeComposition, beforeScore, section, operation.firstBar, operation.firstBar + operation.barCount - 1)
      .filter(event => event.partId === operation.partId);
    const expectedIds = sourceEvents.map(event => event.eventId.toLowerCase()).sort();
    if (!Array.isArray(operation.eventIds)
        || stableJson([...operation.eventIds.map(id => id.toLowerCase())].sort()) !== stableJson(expectedIds)) {
      editError('A composition event receipt does not enumerate the complete stable base event set for its part range.');
    }
    const actualEvents = allSectionEvents(afterComposition, afterScore, section, operation.firstBar, operation.firstBar + operation.barCount - 1)
      .filter(event => event.partId === operation.partId);
    const actualProjection = actualEvents.map(event => ({ bar: event.globalBar, start16th: event.start16th, duration16ths: event.duration16ths, kind: event.kind, midi: event.midi ?? null }));
    const receiptProjection = operation.changes.map(event => ({ bar: event.bar, start16th: event.start16th, duration16ths: event.duration16ths, kind: event.kind, midi: event.midi ?? null }))
      .sort((a, b) => a.bar - b.bar || a.start16th - b.start16th);
    if (stableJson(actualProjection) !== stableJson(receiptProjection)) editError('The saved score part does not match its actual musical event receipt.');
    const actualChangedIds = sourceEvents.filter(before => {
      const after = operation.changes.find(event => event.sourceEventId?.toLowerCase() === before.eventId.toLowerCase());
      return !after || after.bar !== before.globalBar || after.start16th !== before.start16th || after.duration16ths !== before.duration16ths || after.kind !== before.kind || (after.midi ?? null) !== (before.midi ?? null);
    }).map(event => event.eventId.toLowerCase()).sort();
    if (!actualChangedIds.length || stableJson([...(operation.changedEventIds || []).map(id => id.toLowerCase())].sort()) !== stableJson(actualChangedIds)) {
      editError('The composition event receipt does not identify the actual changed source events.');
    }
    if (operation.type === 'change_composition_rhythm') {
      if (operation.changes.length !== sourceEvents.length) editError('A saved rhythm change must preserve the source event count.');
      for (const before of sourceEvents) {
        const after = operation.changes.find(event => event.sourceEventId?.toLowerCase() === before.eventId.toLowerCase());
        if (!after || after.kind !== before.kind || (after.midi ?? null) !== (before.midi ?? null)) {
          editError('A saved rhythm change may alter timing only; pitch, rests, and event count must remain fixed.');
        }
      }
    }
    for (let bar = operation.firstBar; bar < operation.firstBar + operation.barCount; bar += 1) allowedTrackBars.add(`${operation.partId}:${bar}`);
    if (operation.phraseId) editedPhraseIds.add(operation.phraseId);
  }
  for (const beforeTrack of beforeScore.tracks) {
    const afterTrack = afterScore.tracks.find(track => track.id === beforeTrack.id);
    if (!afterTrack) editError(`The composition proposal removed score part ${beforeTrack.id}.`);
    for (let index = 0; index < beforeTrack.bars.length; index += 1) {
      if (!allowedTrackBars.has(`${beforeTrack.id}:${index + 1}`) && beforeTrack.bars[index] !== afterTrack.bars[index]) {
        editError(`The composition proposal changed ${beforeTrack.id} outside its selected part/range.`);
      }
    }
  }
  for (const beforeMotif of beforeComposition.motifs) {
    const afterMotif = afterComposition.motifs.find(item => item.id === beforeMotif.id);
    if (!afterMotif) editError('A composition proposal removed a stable phrase identity.');
    if (stableJson(beforeMotif.events) !== stableJson(afterMotif.events) && !editedPhraseIds.has(beforeMotif.id)) {
      editError('A composition proposal changed events in an unselected phrase.');
    }
  }
  const expectedPhraseIds = new Set(musical.filter(item => item.phraseId).map(item => item.phraseId));
  for (const afterMotif of afterComposition.motifs) {
    const beforeMotif = beforeComposition.motifs.find(item => item.id === afterMotif.id);
    if (beforeMotif && stableJson(beforeMotif.events) !== stableJson(afterMotif.events) && !expectedPhraseIds.has(afterMotif.id)) {
      editError('A composition proposal changed events in an unselected phrase.');
    }
  }
  const expectedHarmony = new Map(musical.flatMap(operation => operation.harmonyChanges || []).map(change => [change.eventId.toLowerCase(), change]));
  let observedHarmony = 0;
  for (let index = 0; index < beforeComposition.harmony.length; index += 1) {
    const before = beforeComposition.harmony[index];
    const after = afterComposition.harmony[index];
    const changed = stableJson({ symbol: before.symbol, bassMidi: before.bassMidi ?? null, voicingMidi: before.voicingMidi ?? null })
      !== stableJson({ symbol: after?.symbol, bassMidi: after?.bassMidi ?? null, voicingMidi: after?.voicingMidi ?? null });
    if (!changed) continue;
    const id = phraseHarmonyId(index, before).toLowerCase();
    const expected = expectedHarmony.get(id);
    if (!expected || stableJson(expected.before) !== stableJson({ symbol: before.symbol, bassMidi: before.bassMidi ?? null, voicingMidi: before.voicingMidi ?? null })
        || stableJson(expected.after) !== stableJson({ symbol: after.symbol, bassMidi: after.bassMidi ?? null, voicingMidi: after.voicingMidi ?? null })) {
      editError('A composition proposal changed harmony outside its validated chord-event receipt.');
    }
    observedHarmony += 1;
  }
  if (observedHarmony !== expectedHarmony.size) editError('A composition proposal harmony receipt does not match the stored chord changes.');
  const provenance = afterComposition.score?.editProvenance?.find(entry => entry.requestMessageId.toLowerCase() === musical[0].requestMessageId?.toLowerCase());
  if (!provenance || provenance.applicationState !== 'proposal'
      || provenance.basePlanRevisionId.toLowerCase() !== snapshot.basePlanRevisionId.toLowerCase()
      || provenance.baseCompositionSha256 !== snapshot.baseCompositionSha256
      || provenance.sectionInstanceId.toLowerCase() !== snapshot.selection.sectionInstanceId
      || provenance.firstBar !== snapshot.selection.firstBar || provenance.barCount !== snapshot.selection.barCount
      || stableJson(provenance.operationTypes) !== stableJson(musical.map(operation => operation.type))) {
    editError('Composition edit provenance does not match the frozen proposal.');
  }
}

export function compositionSelectionFromContext(context) {
  return context?.compositionSelection ?? null;
}
