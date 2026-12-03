import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { compileConnectedSong, validateConnectedSong } from './connected-song.mjs';
import { validateConversationDraft } from './conversation-plan.mjs';
import { RENDERER_CAPABILITY_POLICY } from './renderer-snapshot.mjs';
import { replayConnectedSongCompositionEdits } from './connected-song-composition-edits.mjs';

export const CONNECTED_SONG_COMPOSITION_BRIDGE_VERSION = 'connected-song-composition-bridge-v1';

const clone = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));
const sameId = (left, right) => typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();

function fail(message) {
  throw new HttpError(400, 'invalid_connected_song_composition', message);
}

function assert(condition, message) {
  if (!condition) fail(message);
}

function uuid(value, label) {
  try { requireUuid(value, label); }
  catch { fail(`${label} must be a UUID.`); }
  return value; // Plan UUID spelling is preserved; lookup is case-insensitive.
}

function compilerVersion(value) {
  assert(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(value), 'compilerVersion must be a bounded version identifier.');
  assert(value === CONNECTED_SONG_COMPOSITION_BRIDGE_VERSION, 'Unsupported connected-song composition compiler version.');
  return value;
}

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

function fraction(numerator, denominator) {
  const divisor = gcd(numerator, denominator);
  numerator /= divisor;
  denominator /= divisor;
  assert(numerator > 0n && denominator > 0n
    && numerator <= BigInt(Number.MAX_SAFE_INTEGER) && denominator <= BigInt(Number.MAX_SAFE_INTEGER),
  'Exact duration/frame fraction exceeds safe integer storage; approximation is not permitted.');
  return { numerator: Number(numerator), denominator: Number(denominator) };
}

function exactTiming(artifact) {
  let numerator = 0n;
  let denominator = 1n;
  const meter = artifact.sharedBrief.meter;
  for (const [index, tempo] of artifact.tempoMap.entries()) {
    const bars = BigInt((artifact.tempoMap[index + 1]?.bar ?? artifact.barCount + 1) - tempo.bar);
    const n = bars * BigInt(meter.numerator) * 240n;
    const d = BigInt(meter.denominator) * BigInt(tempo.bpm);
    numerator = numerator * d + n * denominator;
    denominator *= d;
    const divisor = gcd(numerator, denominator);
    numerator /= divisor;
    denominator /= divisor;
  }
  const durationSeconds = fraction(numerator, denominator);
  const framesPerSecond = BigInt(RENDERER_CAPABILITY_POLICY.renderer.outputFramesPerSecond);
  const semanticFramesAt25Fps = fraction(numerator * framesPerSecond, denominator);
  // Compute nearest integer without a floating-point division or tie ambiguity.
  const framesN = BigInt(semanticFramesAt25Fps.numerator);
  const framesD = BigInt(semanticFramesAt25Fps.denominator);
  const roundedFrames = Number((2n * framesN + framesD) / (2n * framesD));
  assert(Number.isSafeInteger(roundedFrames), 'Rounded frame requirement exceeds safe integer storage.');
  return { durationSeconds, semanticFramesAt25Fps, roundedFrames };
}

function planIdentity(document, sourceDraft) {
  assert(document && typeof document === 'object', 'A source Plan document is required.');
  const draft = validateConversationDraft(sourceDraft, document);
  const definitions = document.sectionDefinitions;
  const instances = document.sectionInstances;
  assert(definitions.length === draft.sectionIdentities.length && instances.length === draft.sequence.length,
    'The Plan must contain every outline definition and occurrence exactly once.');
  const seen = new Set();
  definitions.forEach((definition, index) => {
    uuid(definition.id, 'sectionDefinitionId');
    assert(!seen.has(definition.id.toLowerCase()), 'Duplicate Plan definition identity.');
    seen.add(definition.id.toLowerCase());
    assert(sameId(definition.id, draft.sectionIdentities[index].id), 'Plan definitions are missing or reordered relative to the source outline.');
  });
  instances.forEach((instance, index) => {
    uuid(instance.id, 'sectionInstanceId');
    assert(!seen.has(instance.id.toLowerCase()), 'Duplicate Plan occurrence identity.');
    seen.add(instance.id.toLowerCase());
    assert(sameId(instance.id, draft.sequence[index].id), 'Plan occurrences are missing or reordered relative to the source outline.');
    assert(sameId(instance.sectionDefinitionId, draft.sequence[index].sectionId), 'A Plan occurrence changed its definition identity.');
  });
  const withoutConnectedSong = clone(draft);
  delete withoutConnectedSong.connectedSong;
  return withoutConnectedSong;
}

function sourceEventSignature(event) {
  return stableJson([
    event.sourceKind, event.sourceSequenceId.toLowerCase(), event.sourcePhraseKey,
    event.sourceEventIndex, event.voiceId, event.bar, event.start16th, event.duration16ths,
    event.kind, event.midi, event.drumName, event.symbol, event.voicingMidi
  ]);
}

function createComposition({ document, planRevisionId, artifact, draft, version, baseDocumentSha256 }) {
  const source = artifact.source;
  const id = stableUuid(`connected-composition:${artifact.id}`);
  // Seeds allocate identities once at import. Future musical edits must retain
  // these stored IDs, not call the import compiler with an edited recipe.
  const identity = key => stableUuid(`${id}:${key}`);
  const instanceById = new Map(document.sectionInstances.map(item => [item.id.toLowerCase(), item]));
  const definitionById = new Map(document.sectionDefinitions.map(item => [item.id.toLowerCase(), item]));
  const sectionById = new Map();
  const sections = artifact.sections.map((section, index) => {
    const instance = instanceById.get(section.sequenceId.toLowerCase());
    assert(instance && sameId(instance.id, document.sectionInstances[index].id), 'Connected sections do not preserve the Plan occurrence schedule.');
    const definition = definitionById.get(instance.sectionDefinitionId.toLowerCase());
    const mapped = {
      sectionInstanceId: instance.id,
      sectionDefinitionId: definition.id,
      order: instance.order,
      occurrence: instance.occurrence,
      name: section.title,
      firstBar: section.firstBar,
      barCount: section.barCount,
      purpose: source.sections[index].purpose,
      partIds: [],
      phraseIds: []
    };
    sectionById.set(instance.id.toLowerCase(), mapped);
    return mapped;
  });
  let nextBar = 1;
  for (const section of sections) {
    assert(section.firstBar === nextBar, 'Composition sections contain an uncovered or overlapping bar range.');
    nextBar += section.barCount;
  }
  assert(nextBar - 1 === artifact.barCount, 'Composition sections do not cover the entire source schedule.');

  const passageBySequence = new Map(draft.passages.map(item => [item.sequenceId.toLowerCase(), item]));
  const retainedTrackOrigins = new Map();
  const preservedPassages = source.preservedPassages.map((ref, index) => {
    const passage = passageBySequence.get(ref.sequenceId.toLowerCase());
    const section = sectionById.get(ref.sequenceId.toLowerCase());
    const placementId = identity(`kept-passage:${passage.id}:${ref.sequenceId.toLowerCase()}`);
    const mapped = {
      id: placementId,
      sectionInstanceId: section.sectionInstanceId,
      sourcePassageId: passage.id,
      sourceContentSha256: passage.contentSha256,
      firstBar: section.firstBar + ref.firstBarOffset,
      barCount: passage.barCount,
      partIds: [],
      eventIds: []
    };
    for (const track of passage.tracks) retainedTrackOrigins.set(`kept_${index + 1}_${track.id}`.slice(0, 32), {
      placement: mapped, trackKey: track.id, identityKey: `kept-part:${passage.id}:${track.id}`
    });
    retainedTrackOrigins.set(`kept_${index + 1}_passage_harmony`.slice(0, 32), {
      placement: mapped, trackKey: 'harmony', identityKey: `kept-part:${passage.id}:harmony`
    });
    return mapped;
  });
  const parts = artifact.score.tracks.map(track => {
    const retained = retainedTrackOrigins.get(track.id);
    const part = {
      id: identity(retained?.identityKey ?? `part:${track.id}`),
      trackId: track.id,
      name: track.name,
      role: track.role,
      sourceTrackKey: retained?.trackKey ?? track.id,
      sourcePassageId: retained?.placement.sourcePassageId ?? null
    };
    retained?.placement.partIds.push(part.id);
    return part;
  });
  assert(new Set(parts.map(part => part.id)).size === parts.length, 'Source tracks have ambiguous stable part identities.');
  const partByTrack = new Map(parts.map(part => [part.trackId, part]));
  const phraseByKey = new Map();
  const sourcePhraseEvents = new Map(source.phrases.map(phrase => [phrase.key, source.phraseEvents.filter(event => event.phraseKey === phrase.key)]));
  const phrases = source.phrases.map(phrase => {
    const mapped = {
      id: identity(`phrase:${phrase.key}`),
      sourcePhraseKey: phrase.key,
      name: phrase.name,
      partId: partByTrack.get(phrase.trackKey).id,
      role: phrase.role,
      lengthBars: phrase.lengthBars,
      relation: phrase.relation,
      relatedPhraseId: phrase.relatedPhraseKey === null ? null : identity(`phrase:${phrase.relatedPhraseKey}`),
      sourceEventIds: sourcePhraseEvents.get(phrase.key).map((_, index) => identity(`phrase-source-event:${phrase.key}:${index}`))
    };
    phraseByKey.set(phrase.key, mapped);
    return mapped;
  });

  const sourceEventsBySignature = new Map();
  const eventIds = new Set();
  for (const event of artifact.score.events) {
    uuid(event.eventId, 'source eventId');
    assert(!eventIds.has(event.eventId.toLowerCase()), 'Duplicate source event identity.');
    eventIds.add(event.eventId.toLowerCase());
    const signature = sourceEventSignature(event);
    assert(!sourceEventsBySignature.has(signature), 'An expanded source event has ambiguous ownership.');
    sourceEventsBySignature.set(signature, event);
  }
  const ownedEvents = new Map();
  function claim(expected, lineage) {
    const event = sourceEventsBySignature.get(sourceEventSignature(expected));
    assert(event, 'The source recipe contains an event missing from its canonical expanded schedule.');
    assert(!ownedEvents.has(event.eventId), 'A source event was expanded twice by its placement or transition.');
    const containing = sections.filter(section => event.bar >= section.firstBar && event.bar < section.firstBar + section.barCount);
    assert(containing.length === 1, 'An event has no unique containing Plan occurrence.');
    const part = partByTrack.get(event.voiceId);
    assert(part, 'An event references a missing score part.');
    const mapped = {
      ...clone(event),
      sectionInstanceId: containing[0].sectionInstanceId,
      partId: part.id,
      phraseId: null,
      placementId: null,
      transitionId: null,
      preservedPassageId: null,
      ...lineage
    };
    ownedEvents.set(event.eventId, mapped);
    return event.eventId;
  }
  function claimPhrase(phraseKey, firstBar, transposeSemitones, sequenceId, sourceKind, lineage) {
    const rawPhrase = source.phrases.find(phrase => phrase.key === phraseKey);
    const phrase = phraseByKey.get(phraseKey);
    return sourcePhraseEvents.get(phraseKey).map((event, index) => claim({
      voiceId: rawPhrase.trackKey,
      bar: firstBar + event.barOffset,
      start16th: event.start16th,
      duration16ths: event.duration16ths,
      kind: event.kind,
      midi: event.midi === null ? null : event.midi + (event.kind === 'note' ? transposeSemitones : 0),
      drumName: event.drumName,
      symbol: null,
      voicingMidi: null,
      sourceKind,
      sourceSequenceId: sequenceId,
      sourcePhraseKey: phraseKey,
      sourceEventIndex: index
    }, { phraseId: phrase.id, sourceEventId: phrase.sourceEventIds[index], ...lineage }));
  }
  const placements = source.placements.flatMap((placement, index) => {
    assert(source.phrases.find(item => item.key === placement.phraseKey).relation !== 'transition',
      'Transition phrases must be owned by transition edges exactly once, not by ordinary placements.');
    const section = sectionById.get(placement.sequenceId.toLowerCase());
    const phrase = phraseByKey.get(placement.phraseKey);
    return Array.from({ length: placement.repetitions }, (_, repetitionIndex) => {
      const mapped = {
        id: identity(`placement:${index}:${repetitionIndex}`),
        phraseId: phrase.id,
        sectionInstanceId: section.sectionInstanceId,
        firstBar: section.firstBar + placement.firstBarOffset + repetitionIndex * phrase.lengthBars,
        barCount: phrase.lengthBars,
        transposeSemitones: placement.transposeSemitones,
        sourcePlacementIndex: index,
        repetitionIndex,
        eventIds: []
      };
      assert(mapped.firstBar >= section.firstBar && mapped.firstBar + mapped.barCount <= section.firstBar + section.barCount,
        'Phrase placement extends beyond its Plan occurrence.');
      mapped.eventIds = claimPhrase(placement.phraseKey, mapped.firstBar, placement.transposeSemitones, placement.sequenceId, 'phrase', { placementId: mapped.id });
      return mapped;
    });
  });
  const transitions = source.transitions.map((transition, index) => {
    const from = sectionById.get(transition.fromSequenceId.toLowerCase());
    const to = sectionById.get(transition.toSequenceId.toLowerCase());
    assert(from === sections[index] && to === sections[index + 1], 'Transitions must connect adjacent Plan occurrences in order.');
    const mapped = {
      id: identity(`transition:${from.sectionInstanceId.toLowerCase()}:${to.sectionInstanceId.toLowerCase()}`),
      phraseId: phraseByKey.get(transition.phraseKey).id,
      fromSectionInstanceId: from.sectionInstanceId,
      toSectionInstanceId: to.sectionInstanceId,
      firstBar: from.firstBar + from.barCount - transition.fromBars,
      barCount: transition.fromBars + transition.toBars,
      fromBars: transition.fromBars,
      toBars: transition.toBars,
      eventIds: []
    };
    assert(mapped.firstBar >= from.firstBar && mapped.firstBar + mapped.barCount <= to.firstBar + to.barCount
      && mapped.firstBar + mapped.fromBars === to.firstBar, 'Transition containment does not match its two Plan occurrences.');
    mapped.eventIds = claimPhrase(transition.phraseKey, mapped.firstBar, 0, transition.fromSequenceId, 'transition', { transitionId: mapped.id });
    assert(mapped.eventIds.some(eventId => sameId(ownedEvents.get(eventId).sectionInstanceId, from.sectionInstanceId))
      && mapped.eventIds.some(eventId => sameId(ownedEvents.get(eventId).sectionInstanceId, to.sectionInstanceId)),
    'A transition must contain actual events in both neighboring occurrences.');
    return mapped;
  });
  source.harmony.forEach((chord, index) => claim({
    voiceId: 'harmony',
    bar: sectionById.get(chord.sequenceId.toLowerCase()).firstBar + chord.barOffset,
    start16th: chord.start16th,
    duration16ths: chord.duration16ths,
    kind: 'chord', midi: null, drumName: null,
    symbol: chord.symbol, voicingMidi: chord.voicingMidi,
    sourceKind: 'harmony', sourceSequenceId: chord.sequenceId, sourcePhraseKey: null, sourceEventIndex: null
  }, { sourceEventId: identity(`harmony-source-event:${index}`), sourceHarmonyIndex: index }));
  source.preservedPassages.forEach((ref, index) => {
    const placement = preservedPassages[index];
    const passage = passageBySequence.get(ref.sequenceId.toLowerCase());
    const claimKept = (event, voiceId, kind = event.kind) => {
      const eventId = claim({
        voiceId, bar: placement.firstBar + event.barOffset,
        start16th: event.start16th, duration16ths: event.duration16ths, kind,
        midi: kind === 'chord' ? null : event.midi ?? null,
        drumName: null, symbol: kind === 'chord' ? event.symbol : null,
        voicingMidi: kind === 'chord' ? event.voicingMidi : null,
        sourceKind: 'kept_passage', sourceSequenceId: ref.sequenceId, sourcePhraseKey: null, sourceEventIndex: null
      }, { sourceEventId: event.eventId, preservedPassageId: placement.id, sourcePassageId: passage.id });
      assert(eventId === event.eventId, 'A kept-passage event lost its original stable identity.');
      placement.eventIds.push(eventId);
    };
    for (const track of passage.tracks) for (const event of track.events) claimKept(event, `kept_${index + 1}_${track.id}`.slice(0, 32));
    for (const chord of passage.harmony) claimKept(chord, `kept_${index + 1}_passage_harmony`.slice(0, 32), 'chord');
  });
  assert(ownedEvents.size === artifact.score.events.length, 'The source schedule contains uncovered events.');
  const events = artifact.score.events.map(event => ownedEvents.get(event.eventId));
  for (const section of sections) {
    const local = events.filter(event => event.sectionInstanceId === section.sectionInstanceId);
    section.partIds = parts.filter(part => local.some(event => event.partId === part.id)).map(part => part.id);
    section.phraseIds = phrases.filter(phrase => local.some(event => event.phraseId === phrase.id)).map(phrase => phrase.id);
  }
  const score = {
    format: 'service-road-event-grid-v2',
    barCount: artifact.barCount,
    ticksPerBar: artifact.score.ticksPerBar,
    tracks: artifact.score.tracks.map(track => ({ ...clone(track), partId: partByTrack.get(track.id).id })),
    events,
    editProvenance: []
  };
  const identityMap = {
    compositionId: id,
    sections: sections.map(({ sectionInstanceId, sectionDefinitionId, order, occurrence }) => ({ sectionInstanceId, sectionDefinitionId, order, occurrence })),
    parts: parts.map(({ id, trackId, sourceTrackKey, sourcePassageId }) => ({ id, trackId, sourceTrackKey, sourcePassageId })),
    phrases: phrases.map(({ id, sourcePhraseKey, partId, relatedPhraseId, sourceEventIds }) => ({ id, sourcePhraseKey, partId, relatedPhraseId, sourceEventIds })),
    placements: placements.map(({ id, phraseId, sectionInstanceId, sourcePlacementIndex, repetitionIndex, eventIds }) => ({ id, phraseId, sectionInstanceId, sourcePlacementIndex, repetitionIndex, eventIds })),
    transitions: transitions.map(({ id, phraseId, fromSectionInstanceId, toSectionInstanceId, eventIds }) => ({ id, phraseId, fromSectionInstanceId, toSectionInstanceId, eventIds })),
    preservedPassages: preservedPassages.map(({ id, sourcePassageId, sectionInstanceId, partIds, eventIds }) => ({ id, sourcePassageId, sectionInstanceId, partIds, eventIds })),
    events: events.map(({ eventId, sectionInstanceId, partId, phraseId, placementId, transitionId, preservedPassageId, sourceEventId }) => ({ eventId, sectionInstanceId, partId, phraseId, placementId, transitionId, preservedPassageId, sourceEventId }))
  };
  const { durationSeconds, semanticFramesAt25Fps, roundedFrames } = exactTiming(artifact);
  const limits = RENDERER_CAPABILITY_POLICY.applicationLimits;
  const renderer = RENDERER_CAPABILITY_POLICY.renderer;
  return {
    schemaVersion: 2,
    id,
    title: artifact.title,
    reviewState: 'draft',
    userAccepted: false,
    sourcePlanRevisionId: planRevisionId,
    sourceIntegrity: { planRevisionId, canonicalDocumentSha256: baseDocumentSha256 },
    key: artifact.sharedBrief.key,
    meter: { ...clone(artifact.sharedBrief.meter), unit: 'quarter-note' },
    barCount: artifact.barCount,
    durationSeconds,
    semanticFramesAt25Fps,
    tempoMap: artifact.tempoMap.map(tempo => ({ ...clone(tempo), unit: 'quarter-note', feltPulse: artifact.sharedBrief.feltPulse, source: 'connected_song_import' })),
    sections, parts, phrases, placements, transitions, preservedPassages, score,
    rehearsal: {
      format: 'abcjs-composition-sketch',
      abc: artifact.abc.text,
      sha256: artifact.abc.sha256,
      sectionTunes: artifact.sections.map(section => ({
        sectionInstanceId: sectionById.get(section.sequenceId.toLowerCase()).sectionInstanceId,
        abc: section.abc.text, sha256: section.abc.sha256
      })),
      transitions: artifact.transitions.map((transition, index) => ({
        id: transitions[index].id,
        label: `${sections[index].name} to ${sections[index + 1].name}`,
        firstBar: transition.firstBar, barCount: transition.barCount,
        abc: transition.abc.text, sha256: transition.abc.sha256
      })),
      barCount: artifact.barCount,
      ticksPerBar: artifact.score.ticksPerBar,
      label: 'Unaccepted connected-song symbolic rehearsal; no rendered audio or listening approval.'
    },
    rendererExport: {
      status: 'blocked',
      dialect: 'service-road-event-grid-v2-unqualified',
      abc: null,
      adaptedStyle: 'Not prepared; symbolic composition only.',
      adaptedLyrics: 'Not prepared; symbolic composition only.',
      limitations: [
        'The complete event grid is preserved; no voice, note, drum hit, chord, or section may be dropped to fit a renderer.',
        'This event-grid version has no qualified YuE2 adapter, regardless of the number of voices.',
        'Symbolic parts and percussion programs do not establish per-instrument YuE2 conditioning, separated tracks, or audio fidelity.',
        'Exact symbolic duration and frame requirements do not establish renderer runtime capacity, successful output, or musical acceptance.'
      ],
      stylePolicy: 'No renderer style, lyrics, or instrument guarantees are inferred from the source score.',
      frameBudget: {
        exactFramesNumerator: semanticFramesAt25Fps.numerator,
        exactFramesDenominator: semanticFramesAt25Fps.denominator,
        roundedFrames,
        currentUiDefaultFrames: limits.commitPanelDefaultSemanticMaxTokens,
        currentUiDefaultSeconds: limits.commitPanelDefaultSemanticMaxTokens / renderer.outputFramesPerSecond,
        controlPlaneMaxFrames: limits.generationSemanticMaxTokens,
        controlPlaneMaxSeconds: limits.generationSemanticMaxTokens / renderer.outputFramesPerSecond,
        upstreamV081DefaultFrames: renderer.fallbackSemanticMaxTokens,
        upstreamV081DefaultSeconds: renderer.fallbackSemanticMaxTokens / renderer.outputFramesPerSecond
      }
    },
    // The immutable source recipe is provenance, not a second current score.
    // The Plan already owns the source draft, materials, and kept passages;
    // bind those inputs by digest without copying their payloads here. Source
    // ABC is not copied here: rehearsal contains the checked derivative caches.
    importSource: {
      kind: 'validated_connected_song_recipe',
      artifactId: artifact.id,
      artifactSha256: artifact.contentSha256,
      recipeSha256: hash(source),
      recipe: clone(source),
      draftSha256: hash(draft)
    },
    provenance: [{
      kind: 'connected_song_import',
      source: artifact.id,
      observation: 'Deterministic import of the saved connected-song artifact; original source and recovery records remain historical evidence.',
      musicalRole: 'Unaccepted full-song symbolic composition',
      confidence: 'unverified',
      relevance: 'No provider request, listening approval, or rendered audio is implied.'
    }],
    importReceipt: {
      basePlanRevisionId: planRevisionId,
      baseDocumentSha256,
      sourceArtifactId: artifact.id,
      sourceArtifactSha256: artifact.contentSha256,
      compilerVersion: version,
      identityMapSha256: hash(identityMap),
      sourceScoreSha256: hash(artifact.score),
      scoreSha256: hash(score),
      eventCount: events.length,
      disposition: 'unaccepted_working_draft'
    }
  };
}

/**
 * Import one exact saved artifact. This does not persist, mutate the source,
 * contact a provider, or make the imported score renderer-eligible.
 */
export function bridgeConnectedSongToComposition({ document, planRevisionId, connectedSong, compilerVersion: version = CONNECTED_SONG_COMPOSITION_BRIDGE_VERSION } = {}) {
  uuid(planRevisionId, 'planRevisionId');
  compilerVersion(version);
  assert(!document?.composition, 'An established composition must not be overwritten by the connected-song import bridge.');
  const draft = planIdentity(document, document?.conversationDraft);
  const artifact = validateConnectedSong(connectedSong, { draft });
  if (document.conversationDraft.connectedSong !== undefined) {
    assert(stableJson(document.conversationDraft.connectedSong) === stableJson(artifact), 'The supplied connected artifact differs from the artifact saved in the source Plan.');
  }
  return createComposition({ document, planRevisionId, artifact, draft, version, baseDocumentSha256: hash(document) });
}

/**
 * Validate the frozen import format and every derived field, including caches.
 * `document` supplies the current Plan identities. At an import/Apply boundary,
 * supply `sourceDocument` and `planRevisionId` as independently read evidence to
 * attest the base receipt; a standalone JSON hash cannot prove DB ownership.
 * The Plan must retain its normalized source draft and kept passages; a digest
 * cannot reconstruct missing historical inputs and validation fails closed.
 * This first slice deliberately rejects edited event graphs until a versioned
 * edit-replay validator and score-to-rehearsal compiler are integrated.
 */
export function validateConnectedSongComposition(composition, document, { sourceDocument, planRevisionId, connectedSong } = {}) {
  try {
    assert(composition?.schemaVersion === 2, 'Connected composition schemaVersion must equal 2.');
    const source = composition.importSource;
    assert(source?.kind === 'validated_connected_song_recipe', 'The composition has no immutable connected-song import source.');
    const revisionId = uuid(composition.sourcePlanRevisionId, 'composition.sourcePlanRevisionId');
    const version = compilerVersion(composition.importReceipt?.compilerVersion);
    const baseHash = composition.sourceIntegrity?.canonicalDocumentSha256;
    assert(typeof baseHash === 'string' && /^[a-f0-9]{64}$/.test(baseHash), 'The composition has no valid base-document digest.');
    const draft = planIdentity(document, document?.conversationDraft);
    assert(hash(draft) === source.draftSha256, 'The Plan outline or kept passages differ from the imported source draft digest.');
    assert(hash(source.recipe) === source.recipeSha256, 'The immutable connected source recipe hash does not match.');
    const artifact = compileConnectedSong(source.recipe, { draft });
    assert(artifact.id === source.artifactId && artifact.contentSha256 === source.artifactSha256, 'The source artifact identity or hash does not match its canonical recipe.');
    if (connectedSong !== undefined) assert(stableJson(validateConnectedSong(connectedSong, { draft })) === stableJson(artifact), 'The independently supplied source artifact does not match the import.');
    if (document.conversationDraft?.connectedSong !== undefined) assert(stableJson(document.conversationDraft.connectedSong) === stableJson(artifact), 'The saved connected artifact differs from the import source.');
    if (planRevisionId !== undefined) assert(sameId(uuid(planRevisionId, 'planRevisionId'), revisionId), 'The import receipt is bound to a different base Plan revision.');
    if (sourceDocument !== undefined) {
      assert(hash(sourceDocument) === baseHash, 'The import receipt base-document hash does not match the independent source Plan.');
      const independent = bridgeConnectedSongToComposition({ document: sourceDocument, planRevisionId: revisionId, connectedSong: artifact, compilerVersion: version });
      const independentlyEdited = replayConnectedSongCompositionEdits(independent, composition.score?.editProvenance);
      assert(stableJson(independentlyEdited) === stableJson(composition), 'The composition does not replay from its independently supplied source Plan.');
    }
    const imported = createComposition({ document, planRevisionId: revisionId, artifact, draft, version, baseDocumentSha256: baseHash });
    const expected = replayConnectedSongCompositionEdits(imported, composition.score?.editProvenance);
    assert(stableJson(expected) === stableJson(composition), 'The composition graph, identity mapping, import receipt, or rehearsal caches differ from the validated source artifact.');
    return clone(composition);
  } catch (error) {
    if (error instanceof HttpError && error.code === 'invalid_connected_song_composition') throw error;
    fail(error?.message || 'Invalid connected-song composition.');
  }
}
