import { HttpError, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { harmonyVoicingMatchesSymbol, isSupportedHarmonySymbol } from './composition-harmony.mjs';

const SCORE_FORMAT = 'service-road-abc-bar-grid-v1';
const EDIT_VOICE_PREFIX = 'ac_';

function isEditableUpperAcousticVoice(voiceId) {
  return voiceId.startsWith(EDIT_VOICE_PREFIX) && !['ac_low', 'ac_mid'].includes(voiceId);
}

function scoreError(message, status = 502) {
  const code = status === 400 ? 'invalid_plan' : status === 409 ? 'stale_plan_revision' : 'coproducer_response_invalid';
  throw new HttpError(status, code, message);
}

function abcTitle(abc) {
  return abc.split(/\r?\n/).find(line => line.startsWith('T:'))?.slice(2) || 'Composition sketch';
}

function abcLines(abc) {
  if (typeof abc !== 'string' || !abc.trim()) scoreError('Composition ABC must be non-empty.');
  return abc.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
}

function readAbcTracks(abc, expectedBars = null) {
  const lines = abcLines(abc);
  const firstTrack = lines.findIndex(line => line.startsWith('[V:'));
  if (firstTrack < 0) scoreError('Composition ABC has no voice tracks.');
  const headers = lines.slice(0, firstTrack);
  const voiceHeaders = headers.filter(line => line.startsWith('V:'));
  const headerLines = headers.filter(line => /^(?:X:|T:|M:|L:|Q:|K:)/.test(line));
  if (headerLines.length !== headers.length - voiceHeaders.length) scoreError('Composition ABC contains unsupported header data.');
  const tracks = [];
  const ids = new Set();
  for (const line of lines.slice(firstTrack)) {
    const match = line.match(/^\[V:([A-Za-z0-9_-]+)\]\s*(.*?)\|\]$/);
    if (!match) scoreError('Composition ABC contains a voice line outside the supported bar-grid format.');
    const id = match[1];
    if (ids.has(id)) scoreError(`Composition ABC contains duplicate voice ${id}.`);
    ids.add(id);
    const bars = match[2].split('|');
    if (bars.length !== (expectedBars ?? bars.length)) scoreError(`Composition voice ${id} has an unexpected bar count.`);
    tracks.push({ id, declaration: voiceHeaders.find(header => header.slice(2).split(/\s+/, 1)[0] === id) || `V:${id}`, bars });
  }
  if (!tracks.length || (expectedBars != null && tracks.some(track => track.bars.length !== expectedBars))) {
    scoreError('Composition voices must each cover the declared bar count.');
  }
  if (voiceHeaders.length !== tracks.length) scoreError('Composition ABC voice declarations do not match its tracks.');
  return { title: abcTitle(abc), headerLines: headerLines.filter(line => !line.startsWith('X:') && !line.startsWith('T:') && !line.startsWith('Q:')), tracks };
}

function keySignature(headerLines) {
  const key = headerLines.find(line => line.startsWith('K:'))?.slice(2).trim() || 'C';
  const keyMatch = key.match(/^([A-G])([#b]?)(m)?$/i);
  if (!keyMatch) scoreError(`ABC key ${key} is outside the supported composition editor.`);
  const tonic = `${keyMatch[1].toUpperCase()}${keyMatch[2] || ''}`;
  const minor = !!keyMatch[3];
  const majorAccidentals = {
    C: {}, G: { F: 1 }, D: { F: 1, C: 1 }, A: { F: 1, C: 1, G: 1 }, E: { F: 1, C: 1, G: 1, D: 1 },
    B: { F: 1, C: 1, G: 1, D: 1, A: 1 }, 'F#': { F: 1, C: 1, G: 1, D: 1, A: 1, E: 1 }, 'C#': { F: 1, C: 1, G: 1, D: 1, A: 1, E: 1, B: 1 },
    F: { B: -1 }, Bb: { B: -1, E: -1 }, Eb: { B: -1, E: -1, A: -1 }, Ab: { B: -1, E: -1, A: -1, D: -1 },
    Db: { B: -1, E: -1, A: -1, D: -1, G: -1 }, Gb: { B: -1, E: -1, A: -1, D: -1, G: -1, C: -1 }, Cb: { B: -1, E: -1, A: -1, D: -1, G: -1, C: -1, F: -1 }
  };
  const minorToRelativeMajor = {
    Am: 'C', Em: 'G', Bm: 'D', 'F#m': 'A', 'C#m': 'E', 'G#m': 'B', 'D#m': 'F#', 'A#m': 'C#',
    Dm: 'F', Gm: 'Bb', Cm: 'Eb', Fm: 'Ab', Bbm: 'Db', Ebm: 'Gb', Abm: 'Cb'
  };
  const signatureKey = minor ? (minorToRelativeMajor[`${tonic}m`] || 'C') : tonic;
  const values = majorAccidentals[signatureKey];
  if (!values) scoreError(`ABC key ${key} is outside the supported composition editor.`);
  return values;
}

function durationInSixteenths(value) {
  const match = value.match(/^(\d*)(?:\/(\d*))?$/);
  if (!match) scoreError('ABC note duration is outside the supported 16th-note grid.');
  const numerator = match[1] ? Number(match[1]) : 1;
  const denominator = value.includes('/') ? (match[2] ? Number(match[2]) : 2) : 1;
  const result = numerator / denominator;
  if (!Number.isInteger(result) || result < 1 || result > 128) scoreError('ABC note duration must resolve to an integer 16th-note count.');
  return result;
}

function tokenInfo(raw, key, accidentalState) {
  const tempo = raw.match(/^\[Q:\d+\/\d+=\d+\]$/);
  if (tempo) return { kind: 'directive', raw, duration16ths: 0 };
  const rest = raw.match(/^(z|x)(\d*(?:\/\d*)?)([-~]?)$/);
  if (rest) return { kind: 'rest', raw, duration16ths: durationInSixteenths(rest[2]) };
  const chord = raw.match(/^([.]*)\[([^\]]+)\](\d*(?:\/\d*)?)([-~]?)$/);
  if (chord) {
    const memberPattern = /(\^{1,2}|_{1,2}|=)?([A-Ga-g])([,']*)/g;
    const midis = [];
    let cursor = 0;
    for (const member of chord[2].matchAll(memberPattern)) {
      if (member.index !== cursor) scoreError(`ABC chord ${raw.slice(0, 24)} uses unsupported notation.`);
      const accidental = member[1] || '';
      const letter = member[2].toUpperCase();
      const offset = accidental === '^' ? 1 : accidental === '^^' ? 2 : accidental === '_' ? -1 : accidental === '__' ? -2 : accidental === '=' ? 0 : accidentalState.has(letter) ? accidentalState.get(letter) : (key[letter] || 0);
      if (accidental) accidentalState.set(letter, offset);
      const octave = (member[2] === member[2].toLowerCase() ? 5 : 4) - (member[3].match(/,/g) || []).length + (member[3].match(/'/g) || []).length;
      const midi = (octave + 1) * 12 + { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[letter] + offset;
      if (midi < 0 || midi > 127) scoreError('ABC chord pitch resolves outside MIDI 0–127.');
      midis.push(midi);
      cursor += member[0].length;
    }
    if (!midis.length || cursor !== chord[2].length) scoreError(`ABC chord ${raw.slice(0, 24)} uses unsupported notation.`);
    return { kind: 'chord', raw, midis, duration16ths: durationInSixteenths(chord[3]), tie: !!chord[4], decoration: chord[1] };
  }
  const note = raw.match(/^([.]*)((?:\^{1,2}|_{1,2}|=)?)([A-Ga-g])([,']*)(\d*(?:\/\d*)?)([-~]?)$/);
  if (!note) scoreError(`ABC event ${raw.slice(0, 24)} is outside the supported single-note bar grid.`);
  const accidental = note[2];
  const letter = note[3].toUpperCase();
  let offset;
  if (accidental === '^') offset = 1;
  else if (accidental === '^^') offset = 2;
  else if (accidental === '_') offset = -1;
  else if (accidental === '__') offset = -2;
  else if (accidental === '=') offset = 0;
  else offset = accidentalState.has(letter) ? accidentalState.get(letter) : (key[letter] || 0);
  if (accidental) accidentalState.set(letter, offset);
  const octave = (note[3] === note[3].toLowerCase() ? 5 : 4) - (note[4].match(/,/g) || []).length + (note[4].match(/'/g) || []).length;
  const naturalMidi = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[letter];
  const midi = (octave + 1) * 12 + naturalMidi + offset;
  if (midi < 0 || midi > 127) scoreError('ABC pitch resolves outside MIDI 0–127.');
  return { kind: 'note', raw, midi, duration16ths: durationInSixteenths(note[5]), tie: !!note[6], decoration: note[1], durationText: note[5], tokenPitchIndex: 0 };
}

function parseBarEvents(bar, key, { includeTokens = false, ticksPerBar = 16 } = {}) {
  const matches = [...bar.matchAll(/\S+/g)];
  const state = new Map();
  let start16th = 0;
  const events = [];
  for (let tokenIndex = 0; tokenIndex < matches.length; tokenIndex += 1) {
    const match = matches[tokenIndex];
    const info = tokenInfo(match[0], key, state);
    events.push({
      tokenIndex,
      token: match[0],
      start16th,
      duration16ths: info.duration16ths,
      kind: info.kind,
      ...(info.kind === 'note' ? { midi: info.midi, tie: info.tie } : {}),
      ...(info.kind === 'chord' ? { midis: info.midis, tie: info.tie } : {}),
      ...(includeTokens ? { start: match.index, end: match.index + match[0].length, info } : {})
    });
    start16th += info.duration16ths;
  }
  if (start16th > ticksPerBar) scoreError(`ABC bar exceeds its ${ticksPerBar}-tick meter grid.`);
  return events;
}

function createScoreFromComposition(composition) {
  const parsed = readAbcTracks(composition.rehearsal.abc, composition.barCount);
  const tempo = composition.tempoMap.find(item => item.bar === 1)?.bpm;
  if (!tempo || !parsed.headerLines.some(line => line.startsWith('M:')) || !parsed.headerLines.some(line => line.startsWith('L:')) || !parsed.headerLines.some(line => line.startsWith('K:'))) {
    scoreError('The full rehearsal ABC lacks the meter, grid, key, or initial tempo required for safe editing.');
  }
  return {
    format: SCORE_FORMAT,
    title: parsed.title.replace(/\s+·\s+full composition sketch$/i, ''),
    headerLines: parsed.headerLines,
    sourceRehearsalSha256: composition.rehearsal.sha256,
    tracks: parsed.tracks,
    editProvenance: []
  };
}

function tempoAt(composition, bar) {
  const entry = [...composition.tempoMap].reverse().find(item => item.bar <= bar);
  return entry?.bpm ?? composition.tempoMap[0].bpm;
}

function sameTiedPitch(left, right, ticksPerBar) {
  if (!left || !right) return false;
  const end = left.start16th + left.duration16ths;
  if (end !== right.start16th && !(right.start16th === 0 && end === ticksPerBar)) return false;
  if (left.kind !== right.kind) return false;
  return left.kind === 'note' ? left.midi === right.midi
    : left.kind === 'chord' && stableJson(left.midis) === stableJson(right.midis);
}

function assertTiesResolve(track, key, ticksPerBar) {
  const bars = track.bars.map(bar => parseBarEvents(bar, key, { ticksPerBar }).filter(event => event.kind !== 'directive'));
  for (let barIndex = 0; barIndex < bars.length; barIndex += 1) {
    const events = bars[barIndex];
    for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
      const event = events[eventIndex];
      if (!event.tie) continue;
      const next = events[eventIndex + 1] ?? bars[barIndex + 1]?.[0];
      if (!sameTiedPitch(event, next, ticksPerBar)) scoreError(`Composition voice ${track.id} has a tied event without a matching continuation.`);
    }
  }
}

function assertRangeDoesNotCutTie(composition, score, { firstBar, barCount }) {
  const lastBar = firstBar + barCount - 1;
  const key = keySignature(score.headerLines.filter(line => line.startsWith('K:')));
  const ticksPerBar = composition.meter.numerator * 16 / composition.meter.denominator;
  for (const track of score.tracks) {
    const first = firstBar > 1
      ? parseBarEvents(track.bars[firstBar - 2], key, { ticksPerBar }).filter(event => event.kind !== 'directive').at(-1)
      : null;
    const firstContinuation = firstBar > 1
      ? parseBarEvents(track.bars[firstBar - 1], key, { ticksPerBar }).filter(event => event.kind !== 'directive')[0]
      : null;
    if (first?.tie && sameTiedPitch(first, firstContinuation, ticksPerBar)) {
      scoreError(`A rehearsal range beginning at bar ${firstBar} would cut a tied note from bar ${firstBar - 1}.`);
    }
    const last = lastBar < composition.barCount
      ? parseBarEvents(track.bars[lastBar - 1], key, { ticksPerBar }).filter(event => event.kind !== 'directive').at(-1)
      : null;
    const lastContinuation = lastBar < composition.barCount
      ? parseBarEvents(track.bars[lastBar], key, { ticksPerBar }).filter(event => event.kind !== 'directive')[0]
      : null;
    if (last?.tie && sameTiedPitch(last, lastContinuation, ticksPerBar)) {
      scoreError(`A rehearsal range ending at bar ${lastBar} would cut a tied note continuing into bar ${lastBar + 1}.`);
    }
  }
}

function renderRange(composition, score, { firstBar, barCount, title }) {
  const lastBar = firstBar + barCount - 1;
  if (firstBar < 1 || barCount < 1 || lastBar > composition.barCount) scoreError('Requested rehearsal range falls outside the composition.');
  const meter = score.headerLines.find(line => line.startsWith('M:'));
  const grid = score.headerLines.find(line => line.startsWith('L:'));
  const key = score.headerLines.find(line => line.startsWith('K:'));
  if (!meter || !grid || !key) scoreError('Composition score headers are incomplete.');
  assertRangeDoesNotCutTie(composition, score, { firstBar, barCount });
  const headers = ['X:1', `T:${title}`, meter, grid, `Q:1/4=${tempoAt(composition, firstBar)}`, key];
  for (const track of score.tracks) headers.push(track.declaration);
  for (const track of score.tracks) {
    const bars = track.bars.slice(firstBar - 1, lastBar).map((bar, index) => index === 0 ? bar.replace(/^\[Q:\d+\/\d+=\d+\]\s*/, '') : bar);
    headers.push(`[V:${track.id}] ${bars.join('|')}|]`);
  }
  return `${headers.join('\n')}\n`;
}

export function deriveCompositionRehearsal(composition, score) {
  const fullTitle = `${score.title} · full composition sketch`;
  const abc = renderRange(composition, score, { firstBar: 1, barCount: composition.barCount, title: fullTitle });
  const sectionTunes = composition.sections.map(section => {
    const previous = composition.rehearsal.sectionTunes.find(item => item.sectionInstanceId.toLowerCase() === section.sectionInstanceId.toLowerCase());
    const title = previous ? abcTitle(previous.abc) : `${score.title} · ${section.name}`;
    const sectionAbc = renderRange(composition, score, { firstBar: section.firstBar, barCount: section.barCount, title });
    return { sectionInstanceId: section.sectionInstanceId, abc: sectionAbc, sha256: sha256Hex(sectionAbc) };
  });
  const transitions = composition.rehearsal.transitions.map(transition => {
    const title = abcTitle(transition.abc);
    const transitionAbc = renderRange(composition, score, { firstBar: transition.firstBar, barCount: transition.barCount, title });
    return { ...transition, abc: transitionAbc, sha256: sha256Hex(transitionAbc) };
  });
  return { ...composition.rehearsal, abc, sha256: sha256Hex(abc), sectionTunes, transitions };
}

export function validateCompositionScore(composition) {
  if (!composition.score) return;
  const score = composition.score;
  const required = ['format', 'title', 'headerLines', 'sourceRehearsalSha256', 'tracks', 'editProvenance'];
  const unknown = Object.keys(score).filter(key => !required.includes(key));
  if (unknown.length || required.some(key => !Object.hasOwn(score, key))) scoreError('Composition score contains missing or unsupported fields.', 400);
  if (score.format !== SCORE_FORMAT || typeof score.title !== 'string' || !score.title.trim() || score.title.length > 160) scoreError('Composition score format or title is invalid.', 400);
  if (!/^[a-f0-9]{64}$/.test(score.sourceRehearsalSha256)) scoreError('Composition score source rehearsal digest is invalid.', 400);
  if (!Array.isArray(score.headerLines) || score.headerLines.length !== 3 || !score.headerLines.some(line => /^M:\d+\/\d+$/.test(line)) || !score.headerLines.some(line => /^L:\d+\/\d+$/.test(line)) || !score.headerLines.some(line => /^K:[A-G](?:#|b)?m?$/.test(line))) scoreError('Composition score must retain exactly one meter, 16th-grid, and supported key header.', 400);
  if (!Array.isArray(score.tracks) || score.tracks.length < 1 || score.tracks.length > 24) scoreError('Composition score must contain 1 through 24 voice tracks.', 400);
  const signature = keySignature(score.headerLines.filter(line => line.startsWith('K:')));
  const ticksPerBar = composition.meter.numerator * 16 / composition.meter.denominator;
  const ids = new Set();
  for (const [index, track] of score.tracks.entries()) {
    if (!track || Object.keys(track).some(key => !['id', 'declaration', 'bars'].includes(key)) || !/^[A-Za-z0-9_-]{1,32}$/.test(track.id) || ids.has(track.id)) scoreError(`Composition score track ${index} is invalid.`, 400);
    ids.add(track.id);
    if (track.declaration !== `V:${track.id}` && !track.declaration.startsWith(`V:${track.id} `)) scoreError(`Composition score voice declaration ${index} does not match its track.`, 400);
    if (!Array.isArray(track.bars) || track.bars.length !== composition.barCount || track.bars.some(bar => typeof bar !== 'string' || bar.length > 2000 || /[\r\n\u0000-\u001f]/.test(bar))) scoreError(`Composition score track ${track.id} must contain one bounded notation string per bar.`, 400);
    for (const [barIndex, bar] of track.bars.entries()) {
      const events = parseBarEvents(bar, signature, { ticksPerBar });
      if (events.reduce((sum, event) => sum + event.duration16ths, 0) !== ticksPerBar) scoreError(`Composition score track ${track.id} bar ${barIndex + 1} does not fill its declared meter grid.`, 400);
    }
    assertTiesResolve(track, signature, ticksPerBar);
  }
  if (!Array.isArray(score.editProvenance) || score.editProvenance.length > 256) scoreError('Composition score edit provenance must contain at most 256 entries.', 400);
  for (const entry of score.editProvenance) {
    if (!entry || Object.keys(entry).some(key => !['requestMessageId', 'basePlanRevisionId', 'baseCompositionSha256', 'sectionInstanceId', 'firstBar', 'barCount', 'eventIds', 'operationTypes', 'authorship', 'applicationState', 'proposalId', 'appliedPlanRevisionId'].includes(key))) scoreError('Composition score edit provenance has unsupported fields.', 400);
    if (!/^[0-9a-f-]{36}$/i.test(entry.requestMessageId) || !/^[0-9a-f-]{36}$/i.test(entry.basePlanRevisionId) || !/^[0-9a-f-]{36}$/i.test(entry.sectionInstanceId)) scoreError('Composition score edit provenance IDs are invalid.', 400);
    if (!/^[a-f0-9]{64}$/.test(entry.baseCompositionSha256) || !Number.isSafeInteger(entry.firstBar) || entry.firstBar < 1 || !Number.isSafeInteger(entry.barCount) || entry.barCount < 1) scoreError('Composition score edit provenance range or hash is invalid.', 400);
    if (!Array.isArray(entry.eventIds) || !entry.eventIds.length || entry.eventIds.some(id => !/^[0-9a-f-]{36}$/i.test(id)) || entry.authorship !== 'model_assisted') scoreError('Composition score edit provenance must identify model-assisted musical events.', 400);
    if (entry.operationTypes !== undefined && (!Array.isArray(entry.operationTypes) || !entry.operationTypes.length || entry.operationTypes.length > 8
        || entry.operationTypes.some(type => !['replace_composition_phrase', 'change_composition_rhythm', 'replace_instrument_role_phrase', 'change_composition_harmony', 'change_composition_voicing'].includes(type)))) scoreError('Composition score edit provenance operation types are invalid.', 400);
    if (!['proposal', 'applied'].includes(entry.applicationState)) scoreError('Composition score edit provenance disposition is invalid.', 400);
    if ((entry.applicationState === 'proposal') !== (entry.proposalId == null && entry.appliedPlanRevisionId == null)) scoreError('Composition score application IDs must match its disposition.', 400);
    if (entry.applicationState === 'applied' && (!/^[0-9a-f-]{36}$/i.test(entry.proposalId) || !/^[0-9a-f-]{36}$/i.test(entry.appliedPlanRevisionId))) scoreError('Applied composition provenance must identify its proposal and Plan revision.', 400);
  }
  const expected = deriveCompositionRehearsal(composition, score);
  if (stableJson(expected) !== stableJson(composition.rehearsal)) scoreError('Composition rehearsal ABC is stale or does not match its canonical voice/bar grid.', 400);

  const harmonyTrack = score.tracks.find(track => track.id === 'harmony');
  if (harmonyTrack) {
    const expectedChords = new Map();
    for (const [index, chord] of composition.harmony.entries()) {
      if (!Array.isArray(chord.voicingMidi) || !isSupportedHarmonySymbol(chord.symbol)
          || !harmonyVoicingMatchesSymbol(chord.symbol, chord.voicingMidi, chord.bassMidi)) {
        scoreError(`Harmony metadata event ${index + 1} cannot be bound to the explicit harmony score voice.`, 400);
      }
      const start16th = chord.start16th ?? 0;
      const duration16ths = chord.duration16ths ?? ticksPerBar;
      for (let bar = chord.firstBar; bar < chord.firstBar + chord.barCount; bar += 1) {
        const key = `${bar}:${start16th}:${duration16ths}`;
        if (expectedChords.has(key)) scoreError(`Multiple harmony metadata events bind to the same score chord at bar ${bar}.`, 400);
        expectedChords.set(key, chord);
      }
    }
    const seenChords = new Set();
    for (let barIndex = 0; barIndex < harmonyTrack.bars.length; barIndex += 1) {
      const bar = barIndex + 1;
      const harmonyEvents = parseBarEvents(harmonyTrack.bars[barIndex], signature, { ticksPerBar })
        .filter(event => event.kind !== 'directive');
      if (harmonyEvents.some(event => event.kind === 'note')) {
        scoreError(`Harmony score bar ${bar} contains an unmapped single-note event.`, 400);
      }
      const chordEvents = harmonyEvents.filter(event => event.kind === 'chord');
      for (const event of chordEvents) {
        const key = `${bar}:${event.start16th}:${event.duration16ths}`;
        const metadata = expectedChords.get(key);
        if (!metadata || seenChords.has(key)) scoreError(`Harmony score bar ${bar} has an unmapped or ambiguous chord event.`, 400);
        if (stableJson(event.midis) !== stableJson(metadata.voicingMidi)) scoreError(`Harmony score bar ${bar} pitches disagree with the persisted harmony voicing.`, 400);
        seenChords.add(key);
      }
    }
    if (seenChords.size !== expectedChords.size) scoreError('The explicit harmony score voice does not contain every persisted harmony event.', 400);
  }
}

export function summarizeCompositionScore(composition) {
  const score = composition?.score;
  if (!score) return [];
  const signature = keySignature(score.headerLines.filter(line => line.startsWith('K:')));
  const ticksPerBar = composition.meter.numerator * 16 / composition.meter.denominator;
  return score.tracks.map(track => {
    const events = track.bars.flatMap((bar, barIndex) => parseBarEvents(bar, signature, { ticksPerBar })
      .filter(event => event.kind !== 'directive')
      .map(event => ({ ...event, bar: barIndex + 1 })));
    const pitches = events.flatMap(event => event.kind === 'note' ? [event.midi] : event.kind === 'chord' ? event.midis : []);
    return {
      id: track.id,
      declaration: track.declaration,
      barCount: track.bars.length,
      eventCount: events.length,
      notes: events.filter(event => event.kind === 'note').length,
      rests: events.filter(event => event.kind === 'rest').length,
      chords: events.filter(event => event.kind === 'chord').length,
      tiedEvents: events.filter(event => event.tie).length,
      pitchRangeMidi: pitches.length ? { minimum: Math.min(...pitches), maximum: Math.max(...pitches) } : null
    };
  });
}

/** Exact read-only events from the authoritative legacy bar grid. Uses the
 * same accidental/tie validation as editing; never reparses the rehearsal with
 * another ABC dialect or interprets pitched drum labels as percussion hits. */
export function readCompositionScoreEvents(composition) {
  if (composition?.schemaVersion !== 1 || !composition.score) scoreError('A saved legacy score is required.', 409);
  validateCompositionScore(composition);
  if (composition.score.headerLines.find(line => line.startsWith('L:')) !== 'L:1/16') scoreError('Legacy realization requires the declared exact sixteenth-note grid.', 409);
  const key = keySignature(composition.score.headerLines);
  const ticksPerBar = composition.meter.numerator * 16 / composition.meter.denominator;
  return composition.score.tracks.map(track => {
    let activeTie = null;
    const events = track.bars.flatMap((bar, barIndex) => parseBarEvents(bar, key, { ticksPerBar })
      .filter(event => event.kind !== 'directive').map((event, index) => {
        const id = `legacy:${track.id}:bar:${barIndex + 1}:event:${index + 1}`;
        const tieGroupId = activeTie ?? (event.tie ? `${id}:tie` : null);
        activeTie = event.tie ? tieGroupId : null;
        return { ...event, id, bar: barIndex + 1, ...(tieGroupId ? { tieGroupId } : {}) };
      }));
    return { id: track.id, declaration: track.declaration, events };
  });
}

function unsupportedVoicing(message) {
  throw new HttpError(409, 'composition_voicing_unsupported', message);
}

/** Rewrite only an explicit harmony voice whose authored chord exactly binds the metadata. */
export function projectVoicingChangesToScore(composition, sourceScore, changes, { allowSymbolChanges = false } = {}) {
  const score = structuredClone(sourceScore);
  const track = score.tracks.find(item => item.id === 'harmony');
  if (!track) unsupportedVoicing('This composition has no explicit harmony score voice. Its chord voicing metadata cannot be auditioned or sent as changed score conditioning.');
  const signature = keySignature(score.headerLines);
  const ticksPerBar = composition.meter.numerator * 16 / composition.meter.denominator;
  const changedBars = new Set();
  for (const change of changes) {
    const chord = composition.harmony[change.index];
    if (!chord || chord.role !== 'harmony' || chord.barCount !== 1) {
      unsupportedVoicing('The selected chord has no unambiguous single-bar binding to the harmony score voice.');
    }
    if ((!allowSymbolChanges && change.before.symbol !== change.after.symbol)
        || (change.before.bassMidi ?? null) !== (change.after.bassMidi ?? null)) {
      unsupportedVoicing('A score harmony edit must preserve the independent bass. A bass change requires its own explicitly bound score part.');
    }
    if (!Array.isArray(change.before.voicingMidi) || !Array.isArray(change.after.voicingMidi)
        || stableJson(change.before.voicingMidi) === stableJson(change.after.voicingMidi)) {
      unsupportedVoicing('The selected voicing edit must change authored chord pitches.');
    }
    const start16th = chord.start16th ?? 0;
    const duration16ths = chord.duration16ths ?? ticksPerBar;
    const matchingMetadata = composition.harmony.filter(item => item.firstBar === chord.firstBar
      && (item.start16th ?? 0) === start16th && (item.duration16ths ?? ticksPerBar) === duration16ths);
    if (matchingMetadata.length !== 1) unsupportedVoicing('Multiple harmony events claim the same score chord; their voicing mapping is ambiguous.');
    const barIndex = chord.firstBar - 1;
    const bar = track.bars[barIndex];
    const events = parseBarEvents(bar, signature, { includeTokens: true, ticksPerBar });
    const target = events.find(event => event.kind === 'chord' && event.start16th === start16th && event.duration16ths === duration16ths);
    if (!target || stableJson(target.midis) !== stableJson(change.before.voicingMidi)) {
      unsupportedVoicing('The selected harmony metadata does not match the authored score chord pitches and timing.');
    }
    const musicalEvents = events.filter(event => event.kind !== 'directive');
    const targetIndex = musicalEvents.indexOf(target);
    const previous = targetIndex > 0 ? musicalEvents[targetIndex - 1]
      : barIndex > 0 ? parseBarEvents(track.bars[barIndex - 1], signature, { ticksPerBar }).filter(event => event.kind !== 'directive').at(-1) : null;
    if (target.tie || previous?.tie) unsupportedVoicing('This chord touches a tied boundary; a voicing change must preserve the entire tied event.');
    const pitches = change.after.voicingMidi.map(midi => {
      const pitch = abcPitchForMidi(midi, '', '', '', signature);
      return /^[A-Ga-g]/.test(pitch) ? `=${pitch}` : pitch;
    }).join('');
    const replacement = `${target.info.decoration}[${pitches}]${duration16ths}`;
    const updated = bar.slice(0, target.start) + replacement + bar.slice(target.end);
    const actual = parseBarEvents(updated, signature, { ticksPerBar });
    const projection = event => ({ kind: event.kind, start16th: event.start16th, duration16ths: event.duration16ths,
      midi: event.midi ?? null, midis: event.midis ?? null, tie: event.tie ?? false });
    if (actual.length !== events.length || actual.some((event, index) => {
      const expected = projection(events[index]);
      if (events[index] === target) expected.midis = change.after.voicingMidi;
      return stableJson(projection(event)) !== stableJson(expected);
    })) unsupportedVoicing('The chord respelling would change another event in its bar; this voicing cannot be applied locally.');
    track.bars[barIndex] = updated;
    changedBars.add(chord.firstBar);
  }
  return { score, trackId: track.id, changedBars: [...changedBars] };
}

function noteMidiFromAbc(letter, accidental, octaveMarks, lowercase, key, state) {
  const name = letter.toUpperCase();
  let offset = accidental === '^' ? 1 : accidental === '^^' ? 2 : accidental === '_' ? -1 : accidental === '__' ? -2 : accidental === '=' ? 0 : (state.has(name) ? state.get(name) : (key[name] || 0));
  if (accidental) state.set(name, offset);
  const octave = (lowercase ? 5 : 4) - (octaveMarks.match(/,/g) || []).length + (octaveMarks.match(/'/g) || []).length;
  return (octave + 1) * 12 + { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[name] + offset;
}

function eventsForTrack(track, section, key, { onlyAcoustic = true, ticksPerBar = 16 } = {}) {
  if (onlyAcoustic && !(track.id.startsWith(EDIT_VOICE_PREFIX) || track.id === 'bass')) return [];
  const events = [];
  let pendingTie = false;
  for (let localBar = 0; localBar < track.bars.length; localBar += 1) {
    for (const event of parseBarEvents(track.bars[localBar], key, { ticksPerBar })) {
      if (event.kind === 'directive') continue;
      const globalBar = section.firstBar + localBar;
      const tiedContinuation = pendingTie;
      const eventId = stableUuid(`${section.sectionInstanceId}:score:${track.id}:${globalBar}:${event.start16th}:${event.duration16ths}`);
      events.push({ eventId, voiceId: track.id, tokenIndex: event.tokenIndex, globalBar, start16th: event.start16th, duration16ths: event.duration16ths, kind: event.kind, midi: event.midi ?? null, midis: event.midis ?? null, tie: !!event.tie, tiedContinuation, editable: isEditableUpperAcousticVoice(track.id) && event.kind === 'note' && !event.tie && !tiedContinuation });
      pendingTie = (event.kind === 'note' || event.kind === 'chord') && !!event.tie;
    }
  }
  return events;
}

function eventShape(events) {
  return events.filter(event => event.kind !== 'directive').map(event => ({
    start16th: event.start16th,
    duration16ths: event.duration16ths,
    kind: event.kind,
    midi: event.midi ?? null,
    midis: event.midis ?? null,
    tie: !!event.tie
  }));
}

function assertSectionTuneMatchesFullScore(composition, score, section, tune) {
  const sectionTracks = readAbcTracks(tune.abc, section.barCount);
  const sectionKey = keySignature(sectionTracks.headerLines.filter(line => line.startsWith('K:')));
  const scoreKey = keySignature(score.headerLines.filter(line => line.startsWith('K:')));
  if (sectionTracks.tracks.length !== score.tracks.length) scoreError('The selected section rehearsal does not contain every canonical score voice.');
  for (const sectionTrack of sectionTracks.tracks) {
    const scoreTrack = score.tracks.find(track => track.id === sectionTrack.id);
    if (!scoreTrack) scoreError(`The selected section rehearsal contains unknown score voice ${sectionTrack.id}.`);
    for (let localBar = 0; localBar < section.barCount; localBar += 1) {
      const canonicalBar = scoreTrack.bars[section.firstBar + localBar - 1];
      const sectionEvents = eventShape(parseBarEvents(sectionTrack.bars[localBar], sectionKey, { ticksPerBar: composition.meter.numerator * 16 / composition.meter.denominator }));
      const canonicalEvents = eventShape(parseBarEvents(canonicalBar, scoreKey, { ticksPerBar: composition.meter.numerator * 16 / composition.meter.denominator }));
      if (stableJson(sectionEvents) !== stableJson(canonicalEvents)) scoreError(`Section rehearsal voice ${sectionTrack.id} bar ${section.firstBar + localBar} does not match the canonical full-score events.`);
    }
  }
}

function compositionContextSnapshot(document, baseRevisionId, sectionInstanceId) {
  const composition = document.composition;
  if (!composition) return null;
  const section = composition.sections.find(item => item.sectionInstanceId.toLowerCase() === sectionInstanceId.toLowerCase());
  if (!section) return null;
  const sectionTune = composition.rehearsal.sectionTunes.find(item => item.sectionInstanceId.toLowerCase() === sectionInstanceId.toLowerCase());
  if (!sectionTune) return null;
  const ordered = [...composition.sections].sort((left, right) => left.firstBar - right.firstBar);
  const sectionIndex = ordered.findIndex(item => item.sectionInstanceId.toLowerCase() === sectionInstanceId.toLowerCase());
  const neighbor = ordered[sectionIndex + 1] || ordered[sectionIndex - 1] || null;
  const neighborTune = neighbor && composition.rehearsal.sectionTunes.find(item => item.sectionInstanceId.toLowerCase() === neighbor.sectionInstanceId.toLowerCase());
  if (!neighbor || !neighborTune) return null;
  const parsed = readAbcTracks(sectionTune.abc, section.barCount);
  const neighborParsed = readAbcTracks(neighborTune.abc, neighbor.barCount);
  const key = keySignature(parsed.headerLines.filter(line => line.startsWith('K:')));
  const neighborKey = keySignature(neighborParsed.headerLines.filter(line => line.startsWith('K:')));
  const ticksPerBar = composition.meter.numerator * 16 / composition.meter.denominator;
  const candidateEditableVoiceIds = parsed.tracks.filter(track => isEditableUpperAcousticVoice(track.id)).map(track => track.id);
  const sectionEvents = parsed.tracks.flatMap(track => eventsForTrack(track, section, key, { ticksPerBar }));
  const editableVoiceIds = candidateEditableVoiceIds.filter(voiceId => sectionEvents.some(event => event.voiceId === voiceId && event.editable));
  if (!editableVoiceIds.length) return null;
  const neighborEvents = neighborParsed.tracks.flatMap(track => eventsForTrack(track, neighbor, neighborKey, { ticksPerBar }));
  const harmonyInRange = item => item.firstBar <= neighbor.firstBar + neighbor.barCount - 1 && item.firstBar + item.barCount - 1 >= section.firstBar;
  const motifIds = new Set(section.motifIds);
  const snapshot = {
    schemaVersion: 1,
    basePlanRevisionId: baseRevisionId,
    baseCompositionSha256: sha256Hex(stableJson(composition)),
    selectedSection: { sectionInstanceId: section.sectionInstanceId, name: section.name, firstBar: section.firstBar, barCount: section.barCount, lastBar: section.firstBar + section.barCount - 1, purpose: section.purpose, roles: section.roles },
    editableRange: { firstBar: section.firstBar, barCount: section.barCount, lastBar: section.firstBar + section.barCount - 1 },
    editableVoiceIds,
    pitchRanges: Object.fromEntries(editableVoiceIds.map(voiceId => {
      const pitches = sectionEvents.filter(event => event.voiceId === voiceId && event.kind === 'note').map(event => event.midi);
      return [voiceId, { minMidi: Math.min(...pitches), maxMidi: Math.max(...pitches), maximumChangeSemitones: 12 }];
    })),
    protectedVoiceIds: parsed.tracks.filter(track => !editableVoiceIds.includes(track.id)).map(track => track.id),
    meter: composition.meter,
    key: composition.key,
    tempoMap: composition.tempoMap.filter(entry => entry.bar <= neighbor.firstBar + neighbor.barCount - 1 && (composition.tempoMap.find(next => next.bar > entry.bar)?.bar ?? Infinity) >= section.firstBar),
    globalForm: ordered.map(item => ({ sectionInstanceId: item.sectionInstanceId, name: item.name, firstBar: item.firstBar, barCount: item.barCount })),
    motifs: composition.motifs.filter(item => motifIds.has(item.id)).map(item => ({ id: item.id, name: item.name, lengthBars: item.lengthBars, role: item.role, events: item.events, ending: item.ending })),
    placements: composition.placements.filter(item => item.sectionInstanceId.toLowerCase() === sectionInstanceId.toLowerCase()),
    harmony: composition.harmony.filter(harmonyInRange),
    events: sectionEvents,
    neighbor: {
      sectionInstanceId: neighbor.sectionInstanceId,
      name: neighbor.name,
      firstBar: neighbor.firstBar,
      barCount: neighbor.barCount,
      purpose: neighbor.purpose,
      roles: neighbor.roles,
      motifIds: neighbor.motifIds,
      transitionId: composition.rehearsal.transitions.find(item => item.firstBar <= Math.min(section.firstBar, neighbor.firstBar)
        && item.firstBar + item.barCount - 1 >= Math.max(section.firstBar + section.barCount - 1, neighbor.firstBar + neighbor.barCount - 1))?.id ?? null,
      harmony: composition.harmony.filter(item => item.firstBar <= neighbor.firstBar + neighbor.barCount - 1 && item.firstBar + item.barCount - 1 >= neighbor.firstBar),
      events: neighborEvents,
      notationExcerpt: neighborTune.abc
    },
    notationExcerpt: sectionTune.abc,
    symbolicOnly: true,
    constraints: ['Only pitches in the listed upper acoustic voices and requested bars may change.', 'Do not add or remove notes, rests, attacks, or ties; retain every onset and duration.', 'Keep the low acoustic voice, bass, tempo, meter, harmony symbols, neighboring refrain, shared motifs, and every other section unchanged.', 'This is a symbolic score proposal, not an audio-understanding result or a claim about final guitar tone.']
  };
  return { ...snapshot, snapshotSha256: sha256Hex(stableJson(snapshot)) };
}

export function buildCompositionContext(document, baseRevisionId, sectionInstanceId) {
  return compositionContextSnapshot(document, baseRevisionId, sectionInstanceId);
}

const barCounts = new Map([['one', 1], ['two', 2], ['three', 3], ['four', 4], ['five', 5], ['six', 6], ['seven', 7], ['eight', 8], ['nine', 9], ['ten', 10], ['eleven', 11], ['twelve', 12], ['thirteen', 13]]);

export function constrainCompositionContextForRequest(context, message) {
  if (!context || typeof message !== 'string') return context;
  const countMatch = message.match(/\b(?:last|final)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen)\s+(?:bars?|measures?)\b/i);
  const explicitMatch = message.match(/\b(?:bars?|measures?)\s+(\d{1,3})\s*(?:[-–—]|to|through)\s*(\d{1,3})\b/i);
  let requestedRange = null;
  if (countMatch) {
    const count = Number(countMatch[1]) || barCounts.get(countMatch[1].toLowerCase());
    const lastBar = context.editableRange.lastBar;
    requestedRange = { firstBar: lastBar - count + 1, barCount: count, lastBar, basis: 'last_bars_in_selected_section' };
  } else if (explicitMatch) {
    const firstBar = Number(explicitMatch[1]);
    const lastBar = Number(explicitMatch[2]);
    requestedRange = { firstBar, barCount: lastBar - firstBar + 1, lastBar, basis: 'explicit_bar_range' };
  }
  if (!requestedRange) return context;
  if (!Number.isSafeInteger(requestedRange.firstBar) || requestedRange.firstBar < context.editableRange.firstBar
      || requestedRange.lastBar > context.editableRange.lastBar || requestedRange.barCount < 1) {
    scoreError('The requested composition bar range does not fit inside the selected section.', 400);
  }
  const { snapshotSha256: _previousHash, ...snapshot } = context;
  const bounded = { ...snapshot, requestedRange };
  return { ...bounded, snapshotSha256: sha256Hex(stableJson(bounded)) };
}

export function requestsCompositionPitchEdit(message) {
  if (typeof message !== 'string') return false;
  return /\b(?:change|alter|revise|make|move|raise|lower|brighten|darken|tense|soften)\b[\s\S]{0,96}\b(?:notes?|pitches?|voicings?|harmony|chords?|melody|riff|guitar)\b/i.test(message)
    || /\b(?:change|alter|revise|raise|lower)\b[\s\S]{0,48}\b(?:acoustic|upper|inner)\s+(?:notes?|pitches?)\b/i.test(message);
}

function abcPitchForMidi(midi, durationText, tie, decoration, signature) {
  const octave = Math.floor(midi / 12) - 1;
  const pitchClass = midi % 12;
  const naturalNames = ['C', null, 'D', null, 'E', 'F', null, 'G', null, 'A', null, 'B'];
  const sharpNames = { 1: ['^', 'C'], 3: ['^', 'D'], 6: ['^', 'F'], 8: ['^', 'G'], 10: ['^', 'A'] };
  let letter;
  let accidental = '';
  if (naturalNames[pitchClass]) {
    letter = naturalNames[pitchClass];
    if (signature[letter] && signature[letter] !== 0) accidental = '=';
  } else [accidental, letter] = sharpNames[pitchClass];
  const octaveMarker = octave <= 4 ? letter + ','.repeat(4 - octave) : letter.toLowerCase() + "'".repeat(octave - 5);
  return `${decoration}${accidental}${octaveMarker}${durationText}${tie}`;
}

function replacePitchesInBar(bar, desiredByToken, signature, ticksPerBar = 16) {
  const events = parseBarEvents(bar, signature, { includeTokens: true, ticksPerBar });
  let result = '';
  let cursor = 0;
  for (const event of events) {
    result += bar.slice(cursor, event.start);
    if (event.kind === 'note') {
      const desired = desiredByToken.get(event.tokenIndex) ?? event.midi;
      const info = event.info;
      result += abcPitchForMidi(desired, info.durationText, info.tie ? '-' : '', info.decoration, signature);
    } else result += event.token;
    cursor = event.end;
  }
  return result + bar.slice(cursor);
}

function harmonyVoicingForRange(composition, score, harmony) {
  const key = keySignature(score.headerLines.filter(line => line.startsWith('K:')));
  const ticksPerBar = composition.meter.numerator * 16 / composition.meter.denominator;
  const lastBar = harmony.firstBar + harmony.barCount - 1;
  const notes = score.tracks
    .filter(track => track.id.startsWith(EDIT_VOICE_PREFIX) && track.id !== 'ac_low')
    .flatMap(track => track.bars.slice(harmony.firstBar - 1, lastBar)
      .flatMap(bar => parseBarEvents(bar, key, { ticksPerBar }))
      .flatMap(event => event.kind === 'note' ? [event.midi] : event.kind === 'chord' ? event.midis : []));
  return [...new Set([...(harmony.bassMidi === undefined ? [] : [harmony.bassMidi]), ...notes])].sort((a, b) => a - b);
}

function assertEditIsOccurrenceLocal(composition, changes) {
  const motifRoleMatchesVoice = (role, voiceId) => {
    const normalized = role.toLowerCase();
    if (/\b(?:electric|bass|drum|kick|snare|tom)\b/.test(normalized)) return false;
    const voiceLevels = {
      ac_low: /\b(?:low|lower|root)\b/,
      ac_mid: /\b(?:mid|middle)\b/,
      ac_inner: /\b(?:inner|mid|middle)\b/,
      ac_high: /\b(?:upper|high|treble)\b/
    };
    const explicitLevel = /\b(?:low|lower|root|inner|mid|middle|upper|high|treble)\b/.test(normalized);
    return explicitLevel ? !!voiceLevels[voiceId]?.test(normalized) : true;
  };
  const motifs = new Map(composition.motifs.map(motif => [motif.id, motif]));
  for (const placement of composition.placements) {
    const motif = motifs.get(placement.motifId);
    if (!motif) continue;
    for (let repetition = 0; repetition < placement.repetitions; repetition += 1) {
      for (const event of motif.events) {
        if (event.kind !== 'note') continue;
        const globalBar = placement.firstBar + repetition * motif.lengthBars + event.barOffset;
        if (changes.some(change => motifRoleMatchesVoice(event.role, change.voiceId)
          && change.globalBar === globalBar
          && change.start16th === event.start16th
          && change.duration16ths === event.duration16ths
          && change.beforeMidi === event.midi)) {
          scoreError(`The selected pitch at bar ${globalBar} is defined by shared motif ${motif.id}; this operation does not rewrite shared motif occurrences.`);
        }
      }
    }
  }
}

export function applyCompositionPitchEdit(document, operation, { context, requestMessageId }) {
  const sourceComposition = document.composition;
  const contextSnapshot = context?.compositionContext;
  if (!sourceComposition || !contextSnapshot || contextSnapshot.schemaVersion !== 1) scoreError('Musical pitch edits require a resolved composition section context.');
  if (sha256Hex(stableJson(sourceComposition)) !== contextSnapshot.baseCompositionSha256) scoreError('Composition context became stale before the proposal was compiled.');
  if (operation.sectionInstanceId.toLowerCase() !== contextSnapshot.selectedSection.sectionInstanceId.toLowerCase()) scoreError('Musical pitch edits must target the selected composition section occurrence.');
  if (!Number.isSafeInteger(operation.firstBar) || !Number.isSafeInteger(operation.barCount) || operation.barCount < 1) scoreError('Musical pitch edit range must use whole bars.');
  const rangeFirst = operation.firstBar;
  const rangeLast = rangeFirst + operation.barCount - 1;
  const allowedRange = contextSnapshot.requestedRange ?? contextSnapshot.editableRange;
  if (rangeFirst < allowedRange.firstBar || rangeLast > allowedRange.lastBar) scoreError('Musical pitch edit range extends beyond the range requested for the selected section.');
  if (!Array.isArray(operation.changes) || operation.changes.length < 1 || operation.changes.length > 128) scoreError('Musical pitch edits must contain 1 through 128 event changes.');
  const sourceTune = sourceComposition.rehearsal.sectionTunes.find(item => item.sectionInstanceId.toLowerCase() === operation.sectionInstanceId.toLowerCase());
  const section = sourceComposition.sections.find(item => item.sectionInstanceId.toLowerCase() === operation.sectionInstanceId.toLowerCase());
  if (!section || !sourceTune) scoreError('Musical pitch edit section no longer exists in the current composition.');
  const sourceScore = sourceComposition.score ?? createScoreFromComposition(sourceComposition);
  assertSectionTuneMatchesFullScore(sourceComposition, sourceScore, section, sourceTune);
  const parsed = readAbcTracks(sourceTune.abc, section.barCount);
  const key = keySignature(parsed.headerLines.filter(line => line.startsWith('K:')));
  const ticksPerBar = sourceComposition.meter.numerator * 16 / sourceComposition.meter.denominator;
  const eventMap = new Map(parsed.tracks.flatMap(track => eventsForTrack(track, section, key, { ticksPerBar })).map(event => [event.eventId.toLowerCase(), event]));
  const unique = new Set();
  const changes = operation.changes.map((change, index) => {
    if (!change || Object.keys(change).some(keyName => !['eventId', 'midi'].includes(keyName)) || !/^[0-9a-f-]{36}$/i.test(change.eventId)) scoreError(`Musical pitch edit ${index} has unsupported event fields.`);
    if (unique.has(change.eventId.toLowerCase())) scoreError('A musical event can only be changed once per proposal.');
    unique.add(change.eventId.toLowerCase());
    const before = eventMap.get(change.eventId.toLowerCase());
    if (!before || !before.editable || !contextSnapshot.editableVoiceIds.includes(before.voiceId)) scoreError(`Musical event ${change.eventId} is outside the selected upper-acoustic edit scope.`);
    if (before.globalBar < rangeFirst || before.globalBar > rangeLast) scoreError(`Musical event ${change.eventId} is outside the requested bar range.`);
    const voiceRange = contextSnapshot.pitchRanges?.[before.voiceId];
    const minMidi = Math.max(40, (voiceRange?.minMidi ?? 52) - 12);
    const maxMidi = Math.min(88, (voiceRange?.maxMidi ?? 76) + 12);
    if (!Number.isSafeInteger(change.midi) || change.midi < minMidi || change.midi > maxMidi || Math.abs(change.midi - before.midi) > (voiceRange?.maximumChangeSemitones ?? 12) || change.midi === before.midi) scoreError(`Musical event ${change.eventId} must stay inside its upper-acoustic register and within 12 semitones of its source pitch.`);
    return { eventId: before.eventId, voiceId: before.voiceId, globalBar: before.globalBar, start16th: before.start16th, duration16ths: before.duration16ths, beforeMidi: before.midi, afterMidi: change.midi };
  });
  assertEditIsOccurrenceLocal(sourceComposition, changes);
  const proposedPitchByEventId = new Map(changes.map(change => [change.eventId.toLowerCase(), change.afterMidi]));
  const acousticNotes = [...eventMap.values()].filter(event => event.kind === 'note' && event.voiceId.startsWith(EDIT_VOICE_PREFIX) && event.voiceId !== 'bass');
  for (let leftIndex = 0; leftIndex < acousticNotes.length; leftIndex += 1) {
    const left = acousticNotes[leftIndex];
    for (let rightIndex = leftIndex + 1; rightIndex < acousticNotes.length; rightIndex += 1) {
      const right = acousticNotes[rightIndex];
      if (left.voiceId === right.voiceId || left.globalBar !== right.globalBar) continue;
      const overlap = left.start16th < right.start16th + right.duration16ths && right.start16th < left.start16th + left.duration16ths;
      if (!overlap || (!proposedPitchByEventId.has(left.eventId.toLowerCase()) && !proposedPitchByEventId.has(right.eventId.toLowerCase()))) continue;
      const beforeOrder = Math.sign(left.midi - right.midi);
      const afterLeft = proposedPitchByEventId.get(left.eventId.toLowerCase()) ?? left.midi;
      const afterRight = proposedPitchByEventId.get(right.eventId.toLowerCase()) ?? right.midi;
      if (beforeOrder && Math.sign(afterLeft - afterRight) && beforeOrder !== Math.sign(afterLeft - afterRight)) scoreError('The proposed upper-acoustic pitches cross another acoustic voice during an overlap.');
    }
  }

  const score = structuredClone(sourceScore);
  const masterKey = keySignature(score.headerLines.filter(line => line.startsWith('K:')));
  const mutationsByTrackBar = new Map();
  for (const change of changes) {
    const selected = eventMap.get(change.eventId.toLowerCase());
    const keyValue = `${change.voiceId}:${change.globalBar}`;
    if (!mutationsByTrackBar.has(keyValue)) mutationsByTrackBar.set(keyValue, new Map());
    const byToken = mutationsByTrackBar.get(keyValue);
    if (byToken.has(selected.start16th)) scoreError('Two musical changes resolve to the same note token.');
    byToken.set(selected.start16th, change.afterMidi);
  }
  for (const [trackBar, pitches] of mutationsByTrackBar) {
    const [trackId, globalBarText] = trackBar.split(':');
    const track = score.tracks.find(item => item.id === trackId);
    const globalBar = Number(globalBarText);
    if (!track || !track.bars[globalBar - 1]) scoreError(`Canonical score does not contain ${trackId} bar ${globalBar}.`);
    const beforeBar = track.bars[globalBar - 1];
    const beforeEvents = parseBarEvents(beforeBar, masterKey, { ticksPerBar });
    const tokenPitches = new Map();
    for (const event of beforeEvents) {
      if (event.kind !== 'note') continue;
      const desired = pitches.get(event.start16th) ?? event.midi;
      tokenPitches.set(event.tokenIndex, desired);
    }
    if (pitches.size !== changes.filter(change => change.voiceId === trackId && change.globalBar === globalBar).length) scoreError(`Selected events do not align uniquely with ${trackId} bar ${globalBar}.`);
    const afterBar = replacePitchesInBar(beforeBar, tokenPitches, Object.fromEntries('CDEFGAB'.split('').map(letter => [letter, 1])), ticksPerBar);
    const afterEvents = parseBarEvents(afterBar, masterKey, { ticksPerBar });
    const expectedEvents = beforeEvents.map(event => ({
      kind: event.kind,
      start16th: event.start16th,
      duration16ths: event.duration16ths,
      midi: event.kind === 'note' ? pitches.get(event.start16th) ?? event.midi : event.midi ?? null,
      midis: event.midis ?? null,
      tie: !!event.tie
    }));
    if (stableJson(eventShape(afterEvents)) !== stableJson(expectedEvents)) scoreError(`The pitch rewrite for ${trackId} bar ${globalBar} changed another event or failed to change the selected pitch.`);
    track.bars[globalBar - 1] = afterBar;
  }

  const affectedHarmony = new Map();
  for (const harmony of sourceComposition.harmony) {
    if (!Array.isArray(harmony.voicingMidi)) continue;
    const lastBar = harmony.firstBar + harmony.barCount - 1;
    if (!changes.some(change => change.globalBar >= harmony.firstBar && change.globalBar <= lastBar)) continue;
    const beforeVoicing = [...harmony.voicingMidi].sort((a, b) => a - b);
    const actualBeforeVoicing = harmonyVoicingForRange(sourceComposition, sourceScore, harmony);
    if (stableJson(beforeVoicing) !== stableJson(actualBeforeVoicing)) scoreError(`Harmony voicing summary for ${harmony.symbol} at bar ${harmony.firstBar} does not match its resolved acoustic events.`);
    const afterVoicing = harmonyVoicingForRange(sourceComposition, score, harmony);
    if (afterVoicing.length < 2 || afterVoicing.length > 8) scoreError(`The proposed ${harmony.symbol} voicing at bar ${harmony.firstBar} cannot be represented safely in the composition summary.`);
    if (stableJson(beforeVoicing) !== stableJson(afterVoicing)) affectedHarmony.set(harmony.firstBar, afterVoicing);
  }

  const existingRendererAbc = sourceComposition.rendererExport.abc;
  const nextComposition = {
    ...structuredClone(sourceComposition),
    score,
    harmony: sourceComposition.harmony.map(item => affectedHarmony.has(item.firstBar)
      ? { ...item, voicingMidi: affectedHarmony.get(item.firstBar) }
      : item)
  };
  score.editProvenance.push({
    requestMessageId,
    basePlanRevisionId: contextSnapshot.basePlanRevisionId,
    baseCompositionSha256: contextSnapshot.baseCompositionSha256,
    sectionInstanceId: section.sectionInstanceId,
    firstBar: rangeFirst,
    barCount: operation.barCount,
    eventIds: changes.map(change => change.eventId),
    authorship: 'model_assisted',
    applicationState: 'proposal',
    proposalId: null,
    appliedPlanRevisionId: null
  });
  nextComposition.rehearsal = deriveCompositionRehearsal(nextComposition, score);
  if (nextComposition.rendererExport.abc !== existingRendererAbc) scoreError('A symbolic upper-acoustic edit changed the separate native YuE2 projection unexpectedly.');
  document.composition = nextComposition;
  return {
    type: 'edit_upper_acoustic_pitches',
    sectionInstanceId: section.sectionInstanceId,
    transitionId: contextSnapshot.neighbor.transitionId,
    basePlanRevisionId: contextSnapshot.basePlanRevisionId,
    baseCompositionSha256: contextSnapshot.baseCompositionSha256,
    contextSnapshotSha256: contextSnapshot.snapshotSha256,
    firstBar: rangeFirst,
    barCount: operation.barCount,
    changes,
    explanation: operation.explanation,
    voicingChanges: [...affectedHarmony.entries()].map(([firstBar, afterMidi]) => {
      const before = sourceComposition.harmony.find(item => item.firstBar === firstBar);
      return { firstBar, symbol: before?.symbol ?? 'Harmony', beforeMidi: before?.voicingMidi ?? [], afterMidi };
    }),
    preserved: ['note count', 'rest pattern', 'onsets', 'durations', 'ties', 'low acoustic voice', 'bass movement', 'tempo map', 'meter', 'harmony symbols and bass notes', 'shared motifs and placements', 'neighboring refrain', 'all other voices and bars', 'native YuE2 projection (upper acoustic voices are not represented)'],
    requestMessageId
  };
}

export function compositionEditContextFromMessage(composition, requestMessageId) {
  return composition?.score?.editProvenance?.find(item => item.requestMessageId.toLowerCase() === requestMessageId.toLowerCase()) || null;
}

export function markCompositionEditApplied(document, operation, proposalId, revisionId) {
  const entry = compositionEditContextFromMessage(document.composition, operation.requestMessageId);
  if (!entry || entry.applicationState !== 'proposal' || entry.basePlanRevisionId.toLowerCase() !== operation.basePlanRevisionId.toLowerCase()) scoreError('Composition edit provenance no longer matches the proposal being applied.', 409);
  entry.applicationState = 'applied';
  entry.proposalId = proposalId;
  entry.appliedPlanRevisionId = revisionId;
}

export const compositionScoreFormat = SCORE_FORMAT;
