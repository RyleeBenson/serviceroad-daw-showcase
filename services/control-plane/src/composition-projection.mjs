import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { summarizeCompositionScore, validateCompositionScore } from './composition-score.mjs';
import { renderConnectedCompositionRange } from './connected-song.mjs';
import { validateCompositionV3 } from './composition-v3.mjs';
import { renderNativeSongAbc, NATIVE_SONG_ABC_VERSION, NATIVE_SONG_HARMONY_ABC_VERSION } from './composition-native-song-abc.mjs';
import { renderFullScoreAbc } from './composition-full-score-abc.mjs';
export const RATIONAL_COMPOSITION_PROJECTION_VERSION = NATIVE_SONG_ABC_VERSION;

export const COMPOSITION_PROJECTION_VERSION = 'composition-score-to-yue2-abc-v1';
export const CONNECTED_COMPOSITION_PROJECTION_VERSION = 'connected-composition-event-grid-to-yue2-abc-v1';

const clone = value => structuredClone(value);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const drumRoles = new Set(['drums', 'percussion']);
const drumNames = new Set(['kick', 'snare', 'closed_hat', 'open_hat', 'tom', 'crash', 'ride', 'other']);
const drumPitches = {
  kick: new Set([35, 36]),
  snare: new Set([38, 40]),
  closed_hat: new Set([42, 44]),
  open_hat: new Set([46]),
  tom: new Set([41, 43, 45, 47, 48, 50]),
  crash: new Set([49, 57]),
  ride: new Set([51, 53]),
  other: null
};

function baseReport(composition, planRevisionId, selected) {
  return {
    version: COMPOSITION_PROJECTION_VERSION,
    status: 'blocked',
    selected,
    includedInRendererRequest: false,
    planRevisionId,
    sourcePlanRevisionId: composition?.sourcePlanRevisionId || null,
    compositionSha256: composition ? sha256Hex(stableJson(composition)) : null,
    candidateAbcSha256: null,
    candidateAbcUtf8Bytes: null,
    barCount: composition?.barCount ?? null,
    tracks: [],
    preserved: [],
    textOnly: [
      'Instrument-role names and behaviors are sent as text; canonical ABC voice IDs are not mapped to these roles.',
      'Harmony chord symbols and their bar/onset positions are sent as text. Voicing pitches are sent only when authored in the canonical ABC score.',
      'Section identity, purpose, and direction are already sent once by the normal Plan instructions.'
    ],
    manifestOnly: [
      'Role state/provenance and named motif/placement identity remain in the composition and Commit manifest. ABC carries the exact scored events, but YuE2 receives no separate motif labels or recurrence constraint.'
    ],
    unsupported: [
      'Harmony voicingMidi metadata without matching authored score events, and independent source-separated tracks.',
      'Per-event articulation instructions and hard arrangement or instrument guarantees.'
    ],
    dropped: [],
    reason: null
  };
}

function baseConnectedReport(composition, planRevisionId, selected) {
  return {
    version: CONNECTED_COMPOSITION_PROJECTION_VERSION,
    status: 'blocked',
    selected,
    selectedPartIds: [],
    includedInRendererRequest: false,
    planRevisionId,
    sourcePlanRevisionId: composition?.sourcePlanRevisionId || null,
    compositionSha256: composition ? sha256Hex(stableJson(composition)) : null,
    candidateAbcSha256: null,
    candidateAbcUtf8Bytes: null,
    barCount: composition?.barCount ?? null,
    tracks: [],
    selectedParts: [],
    sourceEventKinds: {},
    droppedEventKinds: {},
    preserved: [],
    textOnly: [
      'Part names and instrument roles are descriptive text; ABC voice and MIDI program directives do not establish instrument control or separated stems.',
      'YuE2 receives the selected notes and rests as ABC score conditioning. Supplied score events are not a hard performance contract.',
      'Multiple selected ABC voices are experimental: the pinned backend passes ABC text to the model without validating how the model interprets each voice.'
    ],
    manifestOnly: [
      'The Commit manifest retains the complete original event grid and its identities. The ABC candidate maps selected stable part IDs to score track IDs and source event IDs; omitted score material is not deleted from the composition.'
    ],
    unsupported: [
      'Selected parts must be non-drum melodic lanes containing only non-overlapping note/rest events. Chord, drum, unknown, or overlapping selected events block projection.',
      'The projection conditions score events but does not guarantee exact performance, arrangement, instrument identity, or independent stems.'
    ],
    dropped: [],
    reason: null
  };
}

function compileV1(composition, planRevisionId, { selected = false, cot = 'full' } = {}) {
  const report = baseReport(composition, planRevisionId, selected);
  if (!composition?.score) {
    report.reason = 'This composition has no canonical score/bar grid to project.';
    return { report, candidateAbc: null };
  }

  try {
    validateCompositionScore(composition);
    report.tracks = summarizeCompositionScore(composition);
  } catch (error) {
    report.reason = error instanceof Error ? error.message : String(error);
    return { report, candidateAbc: null };
  }

  if (composition.rehearsal.sha256 !== sha256Hex(composition.rehearsal.abc)) {
    report.reason = 'The saved composition rehearsal hash does not match its exact ABC bytes.';
    return { report, candidateAbc: null };
  }
  report.candidateAbcSha256 = sha256Hex(composition.rehearsal.abc);
  report.candidateAbcUtf8Bytes = Buffer.byteLength(composition.rehearsal.abc, 'utf8');
  report.preserved = [
    'Every canonical score voice and bar, with its exact ABC pitches, rests, durations, ties, key, meter, and tempo headers.',
    'The full saved composition rehearsal ABC bytes; no score events are rewritten or shortened.'
  ];
  if (report.tracks.length > 2) {
    report.reason = `YuE2 composition projection is limited to at most two canonical ABC voices; this score has ${report.tracks.length}. No voice was dropped.`;
    return { report, candidateAbc: composition.rehearsal.abc };
  }
  if (!selected) {
    report.status = 'review_required';
    report.reason = 'Review the projection report and explicitly choose whether to include this score in the YuE2 request.';
    return { report, candidateAbc: composition.rehearsal.abc };
  }
  if (cot === 'off') {
    report.reason = 'YuE2 ABC conditioning requires COT Melody or Full; the current setting is Off.';
    return { report, candidateAbc: composition.rehearsal.abc };
  }
  report.status = 'ready';
  report.includedInRendererRequest = true;
  report.reason = 'The exact saved rehearsal ABC is included as YuE2 conditioning. This is input evidence, not a hard guarantee that the rendered audio follows every score event.';
  return { report, candidateAbc: composition.rehearsal.abc };
}

function invalidV2(message) {
  throw new Error(message);
}

function assertV2(condition, message) {
  if (!condition) invalidV2(message);
}

function assertUuid(value, path) {
  assertV2(typeof value === 'string' && uuidPattern.test(value), `${path} must be a UUID.`);
  return value.toLowerCase();
}

function abcTitle(abc) {
  return typeof abc === 'string'
    ? abc.split(/\r?\n/).find(line => line.startsWith('T:'))?.slice(2) || null
    : null;
}

function normalizedAbcRange(abc, firstBar, label) {
  assertV2(typeof abc === 'string' && abc.trim(), `${label} ABC must be non-empty.`);
  const lines = abc.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const voiceStart = lines.findIndex(line => /^\[V:[A-Za-z0-9_-]+\]$/.test(line));
  assertV2(voiceStart > 0, `${label} ABC has no supported voice blocks.`);
  const header = lines.slice(0, voiceStart);
  const declarations = new Map();
  for (const line of header.filter(value => value.startsWith('V:'))) {
    const match = line.match(/^V:([A-Za-z0-9_-]+)(?:\s+.*)?$/);
    assertV2(match && !declarations.has(match[1]), `${label} ABC has an invalid or duplicate voice declaration.`);
    declarations.set(match[1], line);
  }
  const nonVoiceHeaders = header.filter(value => !value.startsWith('V:'));
  const bodies = new Map();
  let currentId = null;
  let bodyLines = [];
  const finishBody = () => {
    if (currentId === null) return;
    assertV2(!bodies.has(currentId), `${label} ABC contains a duplicate voice ${currentId}.`);
    const tempoChanges = [];
    const normalizedLines = [];
    for (const line of bodyLines) {
      if (/^%%MIDI channel\s+\d+\s*$/.test(line)) continue;
      let tempoMatch;
      const tempoPattern = /\[Q:1\/4=(\d+)\]\s*/g;
      while ((tempoMatch = tempoPattern.exec(line)) !== null) {
        const completedBars = (line.slice(0, tempoMatch.index).match(/\|/g) || []).length;
        tempoChanges.push([firstBar + completedBars, Number(tempoMatch[1])]);
      }
      normalizedLines.push(line.replace(tempoPattern, '').replace(/\s+/g, ' ').trim());
    }
    bodies.set(currentId, {
      notation: normalizedLines.filter(Boolean).join('\n'),
      tempoChanges
    });
    currentId = null;
    bodyLines = [];
  };
  for (const line of lines.slice(voiceStart)) {
    const match = line.match(/^\[V:([A-Za-z0-9_-]+)\]$/);
    if (match) {
      finishBody();
      currentId = match[1];
      continue;
    }
    assertV2(currentId !== null, `${label} ABC has content outside a voice block.`);
    bodyLines.push(line);
  }
  finishBody();
  assertV2(declarations.size === bodies.size && [...declarations.keys()].every(id => bodies.has(id)),
    `${label} ABC voice declarations and score blocks do not match.`);
  const tempos = [...bodies.values()].flatMap(body => body.tempoChanges).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return { header: nonVoiceHeaders, declarations, bodies, tempos };
}

function assertAbcRangeMatchesScore(savedAbc, savedSha256, expectedAbc, firstBar, label) {
  assertV2(typeof savedSha256 === 'string' && /^[a-f0-9]{64}$/.test(savedSha256)
    && savedSha256 === sha256Hex(savedAbc), `${label} ABC hash does not match its exact saved bytes.`);
  const saved = normalizedAbcRange(savedAbc, firstBar, label);
  const expected = normalizedAbcRange(expectedAbc, firstBar, `${label} event-grid render`);
  assertV2(stableJson(saved.header) === stableJson(expected.header), `${label} ABC key, meter, title, or base tempo differs from the event-grid render.`);
  assertV2(stableJson([...saved.declarations.entries()].sort(([a], [b]) => a.localeCompare(b)))
    === stableJson([...expected.declarations.entries()].sort(([a], [b]) => a.localeCompare(b))),
  `${label} ABC voice names or identities differ from the event-grid render.`);
  for (const [trackId, expectedBody] of expected.bodies) {
    const savedBody = saved.bodies.get(trackId);
    assertV2(savedBody && savedBody.notation === expectedBody.notation,
      `${label} ABC voice ${trackId} pitches, rests, bar placement, or durations differ from the event grid.`);
  }
  assertV2(stableJson(saved.tempos) === stableJson(expected.tempos), `${label} ABC tempo changes do not match their exact bar positions in the tempo map.`);
}

function validateV2Rehearsal(composition) {
  const rehearsal = composition.rehearsal;
  assertV2(rehearsal && typeof rehearsal === 'object' && rehearsal.format === 'abcjs-composition-sketch'
    && rehearsal.barCount === composition.barCount && rehearsal.ticksPerBar === composition.score.ticksPerBar,
  'The connected composition rehearsal metadata does not match its event grid.');
  const fullTitle = abcTitle(rehearsal.abc);
  assertV2(fullTitle, 'The connected composition rehearsal has no title.');
  const full = renderConnectedCompositionRange(composition, { firstBar: 1, barCount: composition.barCount, title: fullTitle });
  assertAbcRangeMatchesScore(rehearsal.abc, rehearsal.sha256, full.text, 1, 'Full rehearsal');

  assertV2(Array.isArray(rehearsal.sectionTunes) && rehearsal.sectionTunes.length === composition.sections.length,
    'The connected composition must retain one rehearsal ABC cache per section occurrence.');
  for (const [index, section] of composition.sections.entries()) {
    const cached = rehearsal.sectionTunes[index];
    assertV2(cached && typeof cached.sectionInstanceId === 'string'
      && cached.sectionInstanceId.toLowerCase() === section.sectionInstanceId.toLowerCase(),
    `Section rehearsal ${index + 1} is missing or reordered relative to its occurrence.`);
    const title = abcTitle(cached.abc);
    assertV2(title, `Section rehearsal ${index + 1} has no title.`);
    const expected = renderConnectedCompositionRange(composition, { firstBar: section.firstBar, barCount: section.barCount, title });
    assertAbcRangeMatchesScore(cached.abc, cached.sha256, expected.text, section.firstBar, `Section rehearsal ${index + 1}`);
  }

  const transitions = composition.transitions || [];
  assertV2(Array.isArray(transitions) && Array.isArray(rehearsal.transitions)
    && rehearsal.transitions.length === transitions.length && rehearsal.transitions.length <= 64,
  'Connected composition transition rehearsals do not match the transition map.');
  for (const [index, transition] of transitions.entries()) {
    const cached = rehearsal.transitions[index];
    assertV2(cached && cached.id === transition.id && cached.firstBar === transition.firstBar && cached.barCount === transition.barCount,
      `Transition rehearsal ${index + 1} is missing or differs from its transition range.`);
    const title = abcTitle(cached.abc);
    assertV2(title, `Transition rehearsal ${index + 1} has no title.`);
    const expected = renderConnectedCompositionRange(composition, { firstBar: transition.firstBar, barCount: transition.barCount, title });
    assertAbcRangeMatchesScore(cached.abc, cached.sha256, expected.text, transition.firstBar, `Transition rehearsal ${index + 1}`);
  }
}

function validateV2Composition(composition) {
  assertV2(composition && typeof composition === 'object' && !Array.isArray(composition), 'The connected composition must be an object.');
  assertV2(composition.schemaVersion === 2, 'The connected composition schema version is unsupported.');
  assertUuid(composition.sourcePlanRevisionId, 'The connected composition source Plan revision ID');
  assertV2(typeof composition.title === 'string' && composition.title.trim() && composition.title.length <= 200
    && !/[\u0000-\u001f\u007f]/.test(composition.title), 'The connected composition title is invalid.');
  assertV2(typeof composition.key === 'string' && /^[A-G](?:#|b)?m?$/.test(composition.key), 'The connected composition key is unsupported.');
  assertV2(Number.isSafeInteger(composition.barCount) && composition.barCount >= 1 && composition.barCount <= 4096,
    'The connected composition bar count is invalid.');

  const meter = composition.meter;
  assertV2(meter && typeof meter === 'object' && Number.isSafeInteger(meter.numerator) && meter.numerator >= 1 && meter.numerator <= 32
    && Number.isSafeInteger(meter.denominator) && meter.denominator >= 1 && meter.denominator <= 32
    && meter.unit === 'quarter-note', 'The connected composition meter is invalid.');
  const ticksPerBar = meter.numerator * 16 / meter.denominator;
  assertV2(Number.isInteger(ticksPerBar), 'The connected composition meter is not representable on its 16th-note grid.');

  const score = composition.score;
  assertV2(score && typeof score === 'object' && score.format === 'service-road-event-grid-v2', 'The composition score is not a connected event-grid v2 score.');
  assertV2(score.barCount === composition.barCount && score.ticksPerBar === ticksPerBar,
    'The event-grid bar count or tick grid does not match the composition meter.');
  assertV2(Array.isArray(score.tracks) && score.tracks.length >= 1 && score.tracks.length <= 24,
    'The event grid must contain 1 through 24 score tracks.');
  assertV2(Array.isArray(composition.parts) && composition.parts.length === score.tracks.length,
    'Stable composition parts do not map one-to-one to event-grid tracks.');
  assertV2(Array.isArray(score.events) && score.events.length > 0 && score.events.length <= 8192,
    'The event grid must contain 1 through 8,192 bounded score events.');
  assertV2(composition.rendererExport?.status === 'blocked' && composition.rendererExport.abc === null,
    'Connected event-grid compositions must keep native renderer export blocked; only an explicit Commit projection may prepare candidate ABC.');

  const sectionById = new Map();
  assertV2(Array.isArray(composition.sections) && composition.sections.length > 0,
    'The connected composition must map each section occurrence.');
  let nextBar = 1;
  for (const section of composition.sections) {
    const sectionId = assertUuid(section?.sectionInstanceId, 'A composition section occurrence ID');
    assertV2(!sectionById.has(sectionId), 'Composition section occurrence IDs must be unique.');
    assertV2(Number.isSafeInteger(section.firstBar) && section.firstBar === nextBar
      && Number.isSafeInteger(section.barCount) && section.barCount >= 1,
    'Composition section occurrences must form a contiguous, positive bar map.');
    assertV2(typeof section.name === 'string' && section.name.trim() && section.name.length <= 160,
      'Composition section names must be non-empty bounded text.');
    sectionById.set(sectionId, { firstBar: section.firstBar, lastBar: section.firstBar + section.barCount - 1 });
    nextBar += section.barCount;
  }
  assertV2(nextBar - 1 === composition.barCount, 'The section occurrence map does not cover the full composition.');

  assertV2(Array.isArray(composition.tempoMap) && composition.tempoMap.length >= 1 && composition.tempoMap.length <= 128,
    'The tempo map is missing or exceeds its bound.');
  let priorTempoBar = 0;
  for (const tempo of composition.tempoMap) {
    assertV2(Number.isSafeInteger(tempo?.bar) && tempo.bar >= 1 && tempo.bar <= composition.barCount && tempo.bar > priorTempoBar
      && Number.isSafeInteger(tempo.bpm) && tempo.bpm >= 30 && tempo.bpm <= 300,
    'The tempo map contains an invalid, unordered, or unsupported entry.');
    priorTempoBar = tempo.bar;
  }
  assertV2(composition.tempoMap[0].bar === 1, 'The first tempo-map entry must begin at bar 1.');

  const partById = new Map();
  const trackByPartId = new Map();
  const trackIds = new Set();
  for (const part of composition.parts) {
    const partId = assertUuid(part?.id, 'A stable composition part ID');
    assertV2(!partById.has(partId), 'Stable composition part IDs must be unique.');
    assertV2(typeof part.trackId === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(part.trackId), 'A composition part has an invalid score track ID.');
    assertV2(typeof part.name === 'string' && part.name.trim() && part.name.length <= 160
      && !/[\u0000-\u001f\u007f]/.test(part.name), 'A composition part has an invalid display name.');
    assertV2(typeof part.role === 'string' && part.role.trim() && part.role.length <= 80
      && !/[\u0000-\u001f\u007f]/.test(part.role), 'A composition part has an invalid instrument role.');
    partById.set(partId, part);
  }
  for (const track of score.tracks) {
    assertV2(track && typeof track === 'object' && typeof track.id === 'string'
      && /^[A-Za-z0-9_-]{1,32}$/.test(track.id), 'The event grid contains an invalid score track ID.');
    assertV2(!trackIds.has(track.id.toLowerCase()), 'Event-grid score track IDs must be unique.');
    trackIds.add(track.id.toLowerCase());
    assertV2(typeof track.partId === 'string' && uuidPattern.test(track.partId), `Score track ${track.id} is missing its stable composition part ID.`);
    assertV2(typeof track.name === 'string' && track.name.trim() && track.name.length <= 160
      && !/[\u0000-\u001f\u007f]/.test(track.name), `Score track ${track.id} has an invalid display name.`);
    assertV2(typeof track.role === 'string' && track.role.trim() && track.role.length <= 80
      && !/[\u0000-\u001f\u007f]/.test(track.role), `Score track ${track.id} has an invalid instrument role.`);
    const partId = track.partId.toLowerCase();
    const part = partById.get(partId);
    assertV2(part, `Score track ${track.id} references an unknown stable composition part.`);
    assertV2(!trackByPartId.has(partId), `Stable composition part ${partId} maps to multiple score tracks.`);
    assertV2(part.trackId === track.id && part.name === track.name && part.role === track.role,
      `Stable composition part ${partId} does not match score track ${track.id}.`);
    trackByPartId.set(partId, track);
  }
  assertV2(trackByPartId.size === partById.size, 'One or more stable composition parts have no score track.');

  const eventIds = new Set();
  const eventsByPartId = new Map([...partById.keys()].map(id => [id, []]));
  const eventKindCounts = new Map();
  const eventKindCountsByPart = new Map([...partById.keys()].map(id => [id, new Map()]));
  for (const [index, event] of score.events.entries()) {
    const path = `Score event ${index + 1}`;
    assertV2(event && typeof event === 'object' && !Array.isArray(event), `${path} is invalid.`);
    const eventId = assertUuid(event.eventId, `${path} ID`);
    assertV2(!eventIds.has(eventId), `${path} duplicates a stable source event ID.`);
    eventIds.add(eventId);
    const partId = typeof event.partId === 'string' ? event.partId.toLowerCase() : '';
    const part = partById.get(partId);
    const track = trackByPartId.get(partId);
    assertV2(part && track && event.voiceId === track.id, `${path} has no unique stable part-to-track mapping.`);
    assertV2(Number.isSafeInteger(event.bar) && event.bar >= 1 && event.bar <= composition.barCount
      && Number.isSafeInteger(event.start16th) && event.start16th >= 0 && event.start16th < ticksPerBar
      && Number.isSafeInteger(event.duration16ths) && event.duration16ths >= 1
      && event.start16th + event.duration16ths <= ticksPerBar,
    `${path} has invalid bar, onset, or duration timing.`);
    const sectionId = assertUuid(event.sectionInstanceId, `${path} section occurrence ID`);
    const section = sectionById.get(sectionId);
    assertV2(section && event.bar >= section.firstBar && event.bar <= section.lastBar,
      `${path} does not belong to the section occurrence containing its bar.`);

    const role = track.role.toLowerCase();
    if (event.kind === 'note') {
      assertV2(!drumRoles.has(role) && Number.isSafeInteger(event.midi) && event.midi >= 24 && event.midi <= 96
        && event.drumName == null && event.symbol == null && event.voicingMidi == null,
      `${path} contains an invalid pitched note. Notes need MIDI 24–96 and a non-drum track.`);
    } else if (event.kind === 'rest') {
      assertV2(!drumRoles.has(role) && event.midi == null && event.drumName == null && event.symbol == null && event.voicingMidi == null,
        `${path} contains an invalid rest or a rest in a drum track.`);
    } else if (event.kind === 'drum_hit') {
      assertV2(drumRoles.has(role) && Number.isSafeInteger(event.midi) && event.midi >= 35 && event.midi <= 81
        && drumNames.has(event.drumName) && (event.drumName === 'other' || drumPitches[event.drumName]?.has(event.midi))
        && event.duration16ths === 1 && event.symbol == null && event.voicingMidi == null,
      `${path} contains an invalid drum hit or a drum hit in a non-drum track.`);
    } else if (event.kind === 'chord') {
      assertV2(role === 'harmony' && event.midi == null && event.drumName == null
        && typeof event.symbol === 'string' && event.symbol.trim() && event.symbol.length <= 24
        && Array.isArray(event.voicingMidi) && event.voicingMidi.length >= 2 && event.voicingMidi.length <= 8
        && event.voicingMidi.every((midi, pitchIndex) => Number.isSafeInteger(midi) && midi >= 24 && midi <= 88
          && (!pitchIndex || midi > event.voicingMidi[pitchIndex - 1])),
      `${path} contains an invalid chord event.`);
    } else {
      invalidV2(`${path} has unsupported event kind ${String(event.kind)}.`);
    }
    const events = eventsByPartId.get(partId);
    events.push(event);
    eventKindCounts.set(event.kind, (eventKindCounts.get(event.kind) || 0) + 1);
    const byKind = eventKindCountsByPart.get(partId);
    byKind.set(event.kind, (byKind.get(event.kind) || 0) + 1);
  }

  // Compare musical score notation against fresh renderings while normalizing
  // source track order and MIDI channel assignment. Initial imports preserve
  // source order; later edit-cache rebuilds sort tracks before assigning those
  // non-musical channels.
  validateV2Rehearsal(composition);

  return { ticksPerBar, partById, trackByPartId, eventsByPartId, eventKindCounts, eventKindCountsByPart };
}

function validatePartSelection(rawSelection, index) {
  const selectedPartIds = rawSelection === undefined ? [] : rawSelection;
  assertV2(Array.isArray(selectedPartIds), 'selectedPartIds must be an array containing one or two stable part UUIDs.');
  if (!selectedPartIds.length) return [];
  assertV2(selectedPartIds.length <= 2, 'Select no more than two stable composition part IDs for YuE2 score conditioning.');
  const normalized = selectedPartIds.map((value, itemIndex) => assertUuid(value, `Selected part ${itemIndex + 1} ID`));
  assertV2(new Set(normalized).size === normalized.length, 'Selected stable composition part IDs must be unique.');
  return normalized;
}

function selectedTrackEventsAreSupported(part, track, events) {
  const role = track.role.toLowerCase();
  if (drumRoles.has(role)) invalidV2(`Selected part ${part.name} is a ${track.role} track. Only non-drum note/rest tracks can be projected.`);
  if (role === 'harmony') invalidV2(`Selected part ${part.name} is the chord/harmony track. Chord and voicing events are not encoded as melodic ABC lanes.`);
  if (!events.length) invalidV2(`Selected part ${part.name} has no score events.`);
  if (events.some(event => !['note', 'rest'].includes(event.kind))) {
    const unsupported = [...new Set(events.filter(event => !['note', 'rest'].includes(event.kind)).map(event => event.kind))].join(', ');
    invalidV2(`Selected part ${part.name} contains unsupported ${unsupported} events. Select a note/rest melodic part; chords and drums are not silently converted.`);
  }
  if (!events.some(event => event.kind === 'note')) invalidV2(`Selected part ${part.name} has no pitched note events.`);

  const ordered = [...events].sort((a, b) => a.bar - b.bar || a.start16th - b.start16th || a.eventId.localeCompare(b.eventId));
  let currentBar = -1;
  let priorEnd = 0;
  for (const event of ordered) {
    if (event.bar !== currentBar) {
      currentBar = event.bar;
      priorEnd = 0;
    }
    if (event.start16th < priorEnd) {
      invalidV2(`Selected part ${part.name} has overlapping score events in bar ${event.bar}; polyphonic lanes cannot be flattened into one ABC melody.`);
    }
    priorEnd = event.start16th + event.duration16ths;
  }
  return ordered;
}

function compileV2(composition, planRevisionId, { selected = false, cot = 'full', selectedPartIds: rawSelectedPartIds = [] } = {}) {
  const report = baseConnectedReport(composition, planRevisionId, selected);
  let validated;
  let selectedPartIds;
  try {
    assertV2(typeof selected === 'boolean', 'The composition projection selection flag must be boolean.');
    assertV2(['off', 'melody', 'full'].includes(cot), 'YuE2 COT must be Off, Melody, or Full.');
    validated = validateV2Composition(composition);
    selectedPartIds = validatePartSelection(rawSelectedPartIds);
    for (const partId of selectedPartIds) {
      if (!validated.partById.has(partId)) invalidV2(`Selected stable composition part ${partId} is stale or is not present in this composition.`);
    }
  } catch (error) {
    report.reason = error instanceof Error ? error.message : String(error);
    return { report, candidateAbc: null };
  }

  const canonicalSelectedIds = selectedPartIds.map(id => validated.partById.get(id).id);
  const selectedSet = new Set(selectedPartIds);
  report.selectedPartIds = canonicalSelectedIds;
  report.sourceEventKinds = Object.fromEntries([...validated.eventKindCounts.entries()].sort(([a], [b]) => a.localeCompare(b)));
  report.tracks = composition.parts.map(part => {
    const partId = part.id.toLowerCase();
    const track = validated.trackByPartId.get(partId);
    const eventCounts = Object.fromEntries([...validated.eventKindCountsByPart.get(partId).entries()].sort(([a], [b]) => a.localeCompare(b)));
    return {
      partId: part.id,
      trackId: track.id,
      name: part.name,
      role: part.role,
      selected: selectedSet.has(partId),
      eventCount: validated.eventsByPartId.get(partId).length,
      eventKinds: eventCounts
    };
  });

  report.selectedParts = selectedPartIds.map(partId => {
    const part = validated.partById.get(partId);
    const track = validated.trackByPartId.get(partId);
    const events = [...validated.eventsByPartId.get(partId)].sort((a, b) => a.bar - b.bar || a.start16th - b.start16th || a.eventId.localeCompare(b.eventId));
    return {
      partId: part.id,
      trackId: track.id,
      name: part.name,
      role: part.role,
      eventCount: events.length,
      noteCount: events.filter(event => event.kind === 'note').length,
      restCount: events.filter(event => event.kind === 'rest').length,
      sourceEventIds: events.map(event => event.eventId)
    };
  });

  const droppedParts = composition.parts.filter(part => !selectedSet.has(part.id.toLowerCase()));
  for (const part of droppedParts) {
    const eventCounts = validated.eventKindCountsByPart.get(part.id.toLowerCase());
    const summary = [...eventCounts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([kind, count]) => `${kind}=${count}`).join(', ') || 'no events';
    const track = validated.trackByPartId.get(part.id.toLowerCase());
    report.dropped.push(`Part ${part.name} (${part.role}; part ${part.id}; track ${track.id}) is omitted from ABC conditioning with ${summary}.`);
  }
  const droppedCounts = new Map();
  for (const part of droppedParts) {
    for (const [kind, count] of validated.eventKindCountsByPart.get(part.id.toLowerCase())) {
      droppedCounts.set(kind, (droppedCounts.get(kind) || 0) + count);
    }
  }
  report.droppedEventKinds = Object.fromEntries([...droppedCounts.entries()].sort(([a], [b]) => a.localeCompare(b)));
  for (const [kind, count] of [...droppedCounts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    report.dropped.push(`${count} ${kind} score event${count === 1 ? '' : 's'} ${count === 1 ? 'is' : 'are'} omitted from ABC conditioning.`);
  }

  if (!selectedPartIds.length) {
    report.status = 'review_required';
    report.reason = 'Select one or two current stable composition parts before preparing ABC score conditioning.';
    return { report, candidateAbc: null };
  }

  for (const partId of selectedPartIds) {
    const part = validated.partById.get(partId);
    const track = validated.trackByPartId.get(partId);
    try {
      selectedTrackEventsAreSupported(part, track, validated.eventsByPartId.get(partId));
    } catch (error) {
      report.reason = error instanceof Error ? error.message : String(error);
      return { report, candidateAbc: null };
    }
  }

  const selectedTracks = composition.score.tracks.filter(track => selectedSet.has(track.partId.toLowerCase()));
  const candidateComposition = {
    ...composition,
    score: {
      ...composition.score,
      tracks: selectedTracks.map(track => clone(track)),
      events: composition.score.events.filter(event => selectedSet.has(event.partId.toLowerCase())).map(event => clone(event))
    }
  };
  let candidate;
  try {
    candidate = renderConnectedCompositionRange(candidateComposition, {
      firstBar: 1,
      barCount: composition.barCount,
      title: `${composition.title} · selected score projection`
    });
  } catch (error) {
    report.reason = error instanceof Error ? error.message : String(error);
    return { report, candidateAbc: null };
  }
  report.candidateAbcSha256 = candidate.sha256;
  report.candidateAbcUtf8Bytes = Buffer.byteLength(candidate.text, 'utf8');
  report.preserved = [
    `The selected ${report.selectedParts.length} stable part(s) map to their original score tracks and ${report.selectedParts.reduce((sum, part) => sum + part.eventCount, 0)} exact note/rest events, identified by source event ID in the Commit manifest. Each event ID points to its exact pitch, bar, onset, duration, and section occurrence in the unchanged Plan snapshot.`,
    'The composition key, meter, complete bar range, and authored tempo map are encoded by the existing deterministic event-grid ABC range compiler. Longer durations may be represented as tied ABC notation segments while retaining the authored event duration.'
  ];

  if (selectedPartIds.length > 1) {
    report.textOnly.push('The selected lanes become multiple ABC voices; multi-voice YuE2 conditioning is experimental and model interpretation is unverified.');
  }
  if (!selected) {
    report.status = 'review_required';
    report.reason = 'Review the selected-part mapping and omissions, then explicitly enable this composition score projection for the YuE2 request.';
    return { report, candidateAbc: candidate.text };
  }
  if (cot === 'off') {
    report.reason = 'YuE2 ABC conditioning requires COT Melody or Full; the current setting is Off.';
    return { report, candidateAbc: candidate.text };
  }
  report.status = 'ready';
  report.includedInRendererRequest = true;
  report.reason = 'The selected note/rest lanes are encoded as YuE2 ABC score conditioning. This is input evidence, not a guarantee of exact performance, instrument identity, arrangement, or separated stems.';
  return { report, candidateAbc: candidate.text };
}

function compileFullScoreV3(composition, planRevisionId, { selected = false, cot = 'full', selectedPartIds = [] } = {}) {
  const report = baseConnectedReport(composition, planRevisionId, selected);
  Object.assign(report, {
    version: 'rational-composition-full-score-export-v2',
    mode: 'complete_score_experimental', experimental: true,
    durationBeats: clone(composition.durationBeats), durationSeconds: clone(composition.durationSeconds),
    eventLineage: [], abcTracks: [], percussionMappings: [],
    nativeCompatibility: { supported: false, advisoryOnly: true, exactScoreEnforcement: false, reason: 'General full-score ABC is outside the documented native Vocal/Ins dialect.' },
    textOnly: ['Full-score ABC remains a complete notation export, but cannot be dispatched as native YuE2 conditioning.', 'Part names and roles are descriptive, not instrument guarantees. Exact lyric slices remain text, not enforced syllable timing.'],
    manifestOnly: ['The complete canonical score, source voices, velocities, groove, motifs, harmony, transitions, ending, lyrics and provenance remain unchanged in the hashed Plan.'],
    unsupported: ['Exact audio adherence, timbre, dynamics, groove interpretation, independent stems and musical completion are not guaranteed.']
  });
  let candidateAbc = null;
  try {
    validateCompositionV3(composition);
    assertV2(Array.isArray(selectedPartIds) && new Set(selectedPartIds).size === selectedPartIds.length,
      'Full-score selection must contain distinct stable part IDs.');
    const allIds=composition.parts.map(p=>p.id);
    assertV2(selectedPartIds.length===allIds.length && allIds.every(id=>selectedPartIds.includes(id)),
      'Experimental full-score conditioning requires every current part explicitly selected; no part can be omitted.');
    report.selectedPartIds=allIds;
    const counts=events=>Object.fromEntries([...new Set(events.map(e=>e.kind))].sort().map(k=>[k,events.filter(e=>e.kind===k).length]));
    report.sourceEventKinds=counts(composition.events);report.droppedEventKinds={};
    const candidate=renderFullScoreAbc(composition);candidateAbc=candidate.text;
    report.abcTracks=candidate.tracks;report.percussionMappings=candidate.percussionMappings;
    report.eventLineage=candidate.lineage;report.barCount=candidate.barCount;
    report.tracks=composition.parts.map(part=>{
      const events=composition.events.filter(e=>e.partId===part.id),abcTracks=candidate.tracks.filter(t=>t.partId===part.id);
      return {partId:part.id,trackId:abcTracks.map(t=>t.trackId).join(', '),name:part.name,role:part.role,selected:true,eventCount:events.length,eventKinds:counts(events)};
    });
    report.selectedParts=report.tracks.map(track=>{
      const events=composition.events.filter(e=>e.partId===track.partId);
      return {...track,noteCount:events.filter(e=>e.kind==='note').length,restCount:events.filter(e=>e.kind==='rest').length,
        sourceEventIds:events.map(e=>e.id),sourceVoiceIds:[...new Set(events.map(e=>e.voiceId))],occurrenceIds:[...new Set(events.map(e=>e.occurrenceId))]};
    });
    report.candidateAbcSha256=sha256Hex(candidateAbc);report.candidateAbcUtf8Bytes=Buffer.byteLength(candidateAbc,'utf8');
    report.preserved=['Every source event and part is represented: pitched notes, complete chord pitch sets, percussion hits, rests, exact rational onsets/durations, authored ties, meter/tempo changes and the complete timeline.', 'Overlapping source voices occupy separate ABC lanes; non-overlapping occurrence-local voices may share a lane. Each segment retains its source event, voice and occurrence identity.', 'Explicit percussion hitMidi is retained; named hits use only the declared General MIDI kit map listed in this report. Unknown names block export.'];
    report.dropped=['No source parts or events are omitted. Velocity/dynamics, groove instructions, motif/harmony annotations, instrument realization and ending intent are not encoded as enforced ABC performance controls.'];
    report.reason='Complete-score ABC export is available, but F-lane voices, polyphonic chords and percussion are outside the documented native YuE2 input contract. Select compatible native melody parts for generation; no unsupported score is submitted.';
  }catch(error){report.reason=error instanceof Error?error.message:String(error);}
  return {report,candidateAbc};
}

function compileV3(composition, planRevisionId, { selected = false, cot = 'full', selectedPartIds = [], harmony = undefined } = {}) {
  const report = baseConnectedReport(composition, planRevisionId, selected);
  Object.assign(report, {
    version: harmony === undefined ? RATIONAL_COMPOSITION_PROJECTION_VERSION : NATIVE_SONG_HARMONY_ABC_VERSION,
    durationBeats: clone(composition.durationBeats), durationSeconds: clone(composition.durationSeconds),
    eventLineage: [],
    timeline: { tempoMap: clone(composition.tempoMap), meterMap: clone(composition.meterMap), occurrences: clone(composition.occurrences), ending: clone(composition.ending) },
    textOnly: ['Native Vocal and Ins are melody-conditioning roles, not guaranteed instruments, performances or stems.', 'The initial tempo is encoded in native ABC. Later tempo targets, harmony, section direction and ending intent are advisory text; native notation has no supported inline tempo-change channel.', 'Exact lyric reference slices are sent in occurrence order as text. Beat-aligned syllable delivery and vocal separation are not enforced.'],
    manifestOnly: ['The complete rich rational score, voices, harmony, motifs, groove, transitions, ending, lyric references, velocities, and provenance remain in the unchanged Plan snapshot.'],
    unsupported: ['This native mapper accepts one vocal and/or one instrumental monophonic note/rest part across the full timeline, complete bars, exact power-of-two grid timing and integer initial BPM. These projection limits do not restrict the saved Song.', 'Chord stacks, percussion and overlapping voices are never flattened. Groove feel, velocity, instruments, source separation, tempo changes and exact audio adherence are not guaranteed.']
  });
  let candidateAbc = null;
  try {
    validateCompositionV3(composition);
    if (harmony?.mode === 'canonical' && cot !== 'full') throw new Error('Explicit native chord conditioning requires COT Full; no selected harmony is silently ignored.');
    assertV2(Array.isArray(selectedPartIds) && selectedPartIds.length <= 2 && new Set(selectedPartIds).size === selectedPartIds.length,
      'Service Road qualification requires at most two distinct selected stable part IDs.');
    assertV2(selectedPartIds.every(id => composition.parts.some(p => p.id === id)), 'A selected part ID is missing from this rational composition.');
    // Canonical part order makes candidate bytes independent of checkbox click order.
    const selectedSet = new Set(selectedPartIds);
    report.selectedPartIds = composition.parts.filter(p => selectedSet.has(p.id)).map(p => p.id);
    const counts = events => Object.fromEntries([...new Set(events.map(e => e.kind))].sort().map(kind => [kind, events.filter(e => e.kind === kind).length]));
    report.sourceEventKinds = counts(composition.events);
    report.droppedEventKinds = counts(composition.events.filter(e => !selectedSet.has(e.partId)));
    report.tracks = composition.parts.map(part => {
      const events = composition.events.filter(e => e.partId === part.id);
      return { partId: part.id, trackId: selectedSet.has(part.id) ? (part.kind === 'vocal' ? 'Vocal' : 'Ins') : null,
        name: part.name, role: part.role, selected: selectedSet.has(part.id), eventCount: events.length, eventKinds: counts(events) };
    });
    report.selectedParts = report.tracks.filter(t => t.selected).map(track => {
      const events = composition.events.filter(e => e.partId === track.partId);
      return { ...track, noteCount: events.filter(e => e.kind === 'note').length, restCount: events.filter(e => e.kind === 'rest').length,
        sourceEventIds: events.map(e => e.id), sourceVoiceIds: [...new Set(events.map(e => e.voiceId))], occurrenceIds: [...new Set(events.map(e => e.occurrenceId))] };
    });
    report.dropped = report.tracks.filter(t => !t.selected).map(t => `Part ${t.name} (${t.partId}) is omitted from ABC conditioning: ${t.eventCount} events (${Object.entries(t.eventKinds).map(([k, n]) => `${k}=${n}`).join(', ')}). It remains in the canonical composition.`);
    report.dropped.push('Groove/swing, event velocity, motif labels, canonical harmony symbols/voicings, transition and ending intent are not native ABC performance controls. All remain in the canonical Song; harmony and ending directions are advisory text. Tuplet grouping remains in the manifest while representable note durations stay exact. MIDI is spelled with explicit accidentals in neutral K:C; original enharmonic spelling is not inferred.');
    if (!report.selectedPartIds.length) {
      report.status = 'review_required'; report.reason = 'Select one or two eligible rational composition parts and review omitted material.';
      return { report, candidateAbc };
    }
    const candidate = renderNativeSongAbc(composition, report.selectedPartIds, harmony);
    candidateAbc = candidate.text;
    report.eventLineage = candidate.lineage; report.barCount = candidate.barCount;
    report.nativeCompatibility = candidate.nativeCompatibility;
    report.nativeAssignments = candidate.assignments;
    if (harmony !== undefined) {
      report.harmonySelection = candidate.harmonySelection;
      report.harmonyLineage = candidate.harmonyLineage;
      report.textOnly = report.textOnly.map(text => text.replace('Later tempo targets, harmony, section direction', 'Later tempo targets, detailed harmony voicing, section direction'));
      report.dropped = report.dropped.map(text => text.replace('canonical harmony symbols/voicings', 'unselected harmony and exact voicings').replace('harmony and ending directions are advisory text', 'exact voicing and ending directions are advisory text'));
      report.dropped.push(harmony.mode === 'canonical'
        ? 'Selected canonical chord symbols and their exact onset/sustain spans are native conditioning. Their voicingMidi, bassMidi and role metadata remain in the Song and loss report; they are not encoded as exact native performance controls.'
        : 'Canonical harmony was explicitly omitted from native conditioning. Every harmony event remains in the Song and omission report.');
    }
    for (const tempo of candidate.nativeCompatibility.tempo.omittedChanges) report.dropped.push(`Tempo target at beat ${tempo.atBeat.n}/${tempo.atBeat.d}: ${tempo.bpm} BPM is advisory text only. Native ABC retains ${candidate.nativeCompatibility.tempo.initialBpm} BPM; exact elapsed-time adherence is unverified.`);
    if (candidate.nativeCompatibility.sectionCommentOmissions.length) report.dropped.push(`Mid-bar section boundaries are retained in the manifest/text only: ${candidate.nativeCompatibility.sectionCommentOmissions.join(', ')}.`);
    report.candidateAbcSha256 = sha256Hex(candidateAbc);
    report.candidateAbcUtf8Bytes = Buffer.byteLength(candidateAbc, 'utf8');
    report.preserved = ['Exact selected MIDI pitches, beat onsets/durations, authored ties, meter changes, initial tempo and the complete Song timeline including intentional final rests and explicitly reported padding. No beat-grid quantization or four-bar Song cap.', 'Native paired Vocal/Ins groups cover every bar. Each segment maps to a source event/voice/occurrence or explicit padding. The complete original composition, tempo map, sections and ending are hashed and retained.'];
    if (harmony?.mode === 'canonical') report.preserved.push('Explicitly selected canonical harmony symbols are placed in Vocal at their exact onset across the whole Song, including vocal rests. Durations terminate at the next selected chord or Song end; held melody notes are split with ties, preserving sounding attacks.');
    if (!selected) { report.status = 'review_required'; report.reason = 'Explicitly choose this score projection after reviewing all omitted parts and performance limitations.'; }
    else if (cot === 'off') report.reason = 'YuE2 ABC conditioning requires COT Melody or Full; the current setting is Off.';
    else { report.status = 'ready'; report.includedInRendererRequest = true; report.reason = harmony === undefined
      ? 'Native Vocal/Ins melody conditioning spans the complete Song. Review all omitted parts, harmony and tempo-map losses. This is advisory input evidence, not proof of audio adherence, exact instruments or full-song completion.'
      : `Native Vocal/Ins conditioning spans the complete Song with ${harmony.mode === 'canonical' ? 'explicitly selected canonical chord symbols' : 'harmony explicitly omitted'}. Review unselected parts, voicing and tempo-map losses. Symbolic input does not enforce audio adherence, exact instruments or musical completion.`; }
  } catch (error) { report.reason = error instanceof Error ? error.message : String(error); }
  return { report, candidateAbc };
}

/** Compile the exact candidate bytes separately from the manifest-safe report. */
export function compileCompositionProjection(composition, planRevisionId, options = {}) {
  if (options.harmony !== undefined && (composition?.schemaVersion !== 3 || options.mode === 'complete_score_experimental')) {
    throw new HttpError(400, 'invalid_commit', 'Native harmony selection applies only to canonical v3 selected-part conditioning, not legacy notation or full-score export.');
  }
  if (options.mode === 'complete_score_experimental') {
    if (composition?.schemaVersion !== 3) throw new HttpError(400, 'invalid_commit', 'Full-score experimental conditioning requires a canonical rational composition.');
    return compileFullScoreV3(composition, planRevisionId, options);
  }
  if (composition?.schemaVersion === 3) return compileV3(composition, planRevisionId, options);
  return composition?.schemaVersion === 2
    ? compileV2(composition, planRevisionId, options)
    : compileV1(composition, planRevisionId, options);
}

/** Report-only compatibility API retained for existing v1 callers. */
export function describeCompositionProjection(composition, planRevisionId, options = {}) {
  return compileCompositionProjection(composition, planRevisionId, options).report;
}

export function compositionProjectionText(composition, projectionReport = null) {
  if (projectionReport?.mode === 'complete_score_experimental') return ['Complete-score ABC is an export-only artifact outside the documented native YuE2 conditioning contract. It must not be submitted as native input.'];
  if (composition?.schemaVersion === 3) {
    const beat = value => `${value.n}/${value.d}`;
    const harmonicEncoding = projectionReport?.nativeCompatibility?.harmony?.encoding;
    return [
      `Native melody conditioning: ${(projectionReport?.selectedParts || []).map(p => `${p.name} (${p.role}) → ${p.trackId}`).join(', ')}. Complete Song parts: ${composition.parts.map(p => `${p.name} (${p.role})`).join(', ')}. Other parts are generative arrangement requests, not supplied native note lanes.`,
      ...(composition.tempoMap.length > 1 ? [`Advisory tempo targets by quarter-note beat: ${composition.tempoMap.map(t => `${beat(t.atBeat)}=${t.bpm} BPM`).join('; ')}. Native ABC encodes only the initial tempo; exact timing is not enforced.`] : []),
      ...(harmonicEncoding === 'canonical_symbols' ? [`Selected canonical chord symbols are supplied in the native Vocal lane across the full timeline. Exact bass MIDI, voicings and instrument realization remain advisory.`]
        : composition.harmony.length ? [`Advisory harmony by quarter-note beat/duration: ${composition.harmony.map(h => `beat ${beat(h.startBeat)}, duration ${beat(h.durationBeats)}: ${h.symbol}`).join('; ')}. Chord symbols and voicings are not native note events in this selected-part projection.`] : []),
      'Follow the full form and ending as musical direction. Native melody conditioning does not enforce exact performance, waveform preservation or separated stems.'
    ];
  }
  const lines = [];
  const roles = (composition?.roles || []).filter(role => role.name !== 'harmony');
  if (roles.length) {
    lines.push(`Composition roles (voice IDs unmapped): ${roles.map(role => `${role.name}: ${role.behavior}`).join('; ')}`);
  }
  const harmony = composition?.harmony || [];
  if (harmony.length) {
    lines.push(`Harmony chord symbols by bar: ${harmony.map(chord => {
      const lastBar = chord.firstBar + (chord.barCount || 1) - 1;
      const barSpan = lastBar === chord.firstBar ? `b${chord.firstBar}` : `b${chord.firstBar}-${lastBar}`;
      const onset = chord.start16th == null || chord.start16th === 0 ? '' : `+${chord.start16th}/16`;
      return `${barSpan}${onset} ${chord.symbol}`;
    }).join(', ')}`);
  }
  if (projectionReport?.version === CONNECTED_COMPOSITION_PROJECTION_VERSION) {
    const selected = (projectionReport.selectedParts || []).slice(0, 2).map(part => {
      const name = String(part.name || part.trackId || 'Part').replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').slice(0, 100);
      const role = String(part.role || 'role unspecified').replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').slice(0, 64);
      return `${name} (${role})`;
    });
    const selectedText = selected.length ? selected.join(', ') : 'none';
    lines.push(`Composition ABC conditioning selects ${selectedText}; all unselected parts and event classes are omitted from ABC.`);
  }
  return lines;
}
