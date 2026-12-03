import { HttpError, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { validateConversationPassage } from './conversation-passage.mjs';

const FORMAT = 'abcjs-connected-song-v1';
const SONG_KEYS = [
  'title', 'sharedBrief', 'tempoMap', 'sections', 'tracks', 'phrases', 'phraseEvents',
  'placements', 'harmony', 'transitions', 'ideaUses', 'preservedPassages'
];
const BRIEF_KEYS = [
  'key', 'meter', 'baseTempoBpm', 'arc', 'feltPulse', 'hookPhraseKey',
  'openingSequenceId', 'pickedSequenceId', 'fastSequenceId', 'returnSequenceId'
];
const METER_TICKS = new Map([['4/4', 16], ['3/4', 12], ['6/8', 12]]);
const ROLE_DRUMS = new Set(['drums', 'percussion']);
const ROLE_GUITARS = new Set(['guitar', 'picked_guitar', 'electric_guitar']);
const DRUM_NAMES = new Set(['kick', 'snare', 'closed_hat', 'open_hat', 'tom', 'crash', 'ride', 'other']);
const RELATIONS = new Set(['none', 'picked_connection', 'development', 'transition']);
const IDEA_USES = new Set(['optional_direction', 'deferred']);
const LEGAL_ABC_DURATIONS = [16, 12, 8, 6, 4, 3, 2, 1];

function fail(path, message, status = 502, code = 'coproducer_response_invalid') {
  throw new HttpError(status, code, `${path}: ${message}`);
}

function object(value, path, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(path, 'must be an object.');
  const unknown = Object.keys(value).filter(key => !keys.includes(key));
  if (unknown.length) fail(path, `contains unsupported field(s): ${unknown.join(', ')}.`);
  return value;
}

function text(value, path, maximum, { empty = false } = {}) {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) {
    fail(path, `must be ${empty ? '' : 'non-empty and '}plain text no longer than ${maximum} characters.`);
  }
  return value;
}

function integer(value, path, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) fail(path, `must be an integer in [${minimum}, ${maximum}].`);
  return value;
}

function key(value, path) {
  const result = text(value, path, 32);
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(result)) fail(path, 'must be a lowercase key beginning with a letter.');
  return result;
}

function sha(value, path) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail(path, 'must be a lowercase SHA-256 digest.');
  return value;
}

function sameId(left, right) {
  return typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();
}

function normalizeSong(song, { draft, availableIdeas = undefined } = {}) {
  object(song, 'song', SONG_KEYS);
  const title = text(song.title, 'song.title', 160);
  object(song.sharedBrief, 'song.sharedBrief', BRIEF_KEYS);
  const brief = song.sharedBrief;
  const songKey = text(brief.key, 'song.sharedBrief.key', 8);
  if (!/^[A-G](?:#|b)?m?$/.test(songKey)) fail('song.sharedBrief.key', 'must be a supported major or minor key name.');
  object(brief.meter, 'song.sharedBrief.meter', ['numerator', 'denominator']);
  const numerator = integer(brief.meter.numerator, 'song.sharedBrief.meter.numerator', 1, 32);
  const denominator = integer(brief.meter.denominator, 'song.sharedBrief.meter.denominator', 1, 32);
  const ticksPerBar = METER_TICKS.get(`${numerator}/${denominator}`);
  if (!ticksPerBar) fail('song.sharedBrief.meter', 'must be 4/4, 3/4, or 6/8 on the 16th-note grid.');
  const baseTempoBpm = integer(brief.baseTempoBpm, 'song.sharedBrief.baseTempoBpm', 30, 300);
  const arc = text(brief.arc, 'song.sharedBrief.arc', 600);
  const feltPulse = text(brief.feltPulse, 'song.sharedBrief.feltPulse', 120);
  const hookPhraseKey = key(brief.hookPhraseKey, 'song.sharedBrief.hookPhraseKey');
  const anchorIds = {};
  for (const field of ['openingSequenceId', 'pickedSequenceId', 'fastSequenceId', 'returnSequenceId']) {
    anchorIds[field] = text(brief[field], `song.sharedBrief.${field}`, 64);
  }

  if (!draft || !Array.isArray(draft.sequence) || !draft.sequence.length) fail('draft.sequence', 'must contain the current Song Plan sequence.', 400, 'invalid_plan');
  const sourceSections = song.sections;
  if (!Array.isArray(sourceSections) || sourceSections.length !== draft.sequence.length) fail('song.sections', 'must contain exactly one concrete section for every outline occurrence.');
  const sequenceById = new Map(draft.sequence.map((entry, index) => [String(entry.id).toLowerCase(), { ...entry, index }]));
  const sections = sourceSections.map((raw, index) => {
    const path = `song.sections[${index}]`;
    object(raw, path, ['sequenceId', 'barCount', 'purpose']);
    const sequenceId = text(raw.sequenceId, `${path}.sequenceId`, 64);
    const expected = draft.sequence[index];
    if (!sameId(sequenceId, expected.id)) fail(`${path}.sequenceId`, 'must preserve current outline occurrence order and identity.');
    const bars = integer(raw.barCount, `${path}.barCount`, 1, 256);
    if (expected.approximateBars && (bars < expected.approximateBars.min || bars > expected.approximateBars.max)) {
      fail(`${path}.barCount`, `must resolve within the outline range [${expected.approximateBars.min}, ${expected.approximateBars.max}].`);
    }
    return { sequenceId: expected.id, barCount: bars, purpose: text(raw.purpose, `${path}.purpose`, 400, { empty: true }) };
  });
  const firstBarBySequence = new Map();
  let barCount = 0;
  for (const section of sections) {
    firstBarBySequence.set(section.sequenceId.toLowerCase(), barCount + 1);
    barCount += section.barCount;
  }
  if (barCount > 512) fail('song.sections', 'the connected draft may cover at most 512 bars.');
  for (const field of Object.keys(anchorIds)) {
    if (!sequenceById.has(anchorIds[field].toLowerCase())) fail(`song.sharedBrief.${field}`, 'must identify a current section occurrence.');
  }
  const sectionIndex = id => sequenceById.get(String(id).toLowerCase())?.index;
  if (!(sectionIndex(anchorIds.openingSequenceId) < sectionIndex(anchorIds.returnSequenceId))) fail('song.sharedBrief.returnSequenceId', 'must occur after the opening hook section.');

  if (!Array.isArray(song.tempoMap) || song.tempoMap.length < 1 || song.tempoMap.length > 128) fail('song.tempoMap', 'must contain 1 through 128 tempo changes.');
  const tempoMap = song.tempoMap.map((raw, index) => {
    const path = `song.tempoMap[${index}]`;
    object(raw, path, ['bar', 'bpm']);
    return { bar: integer(raw.bar, `${path}.bar`, 1, barCount), bpm: integer(raw.bpm, `${path}.bpm`, 30, 300) };
  });
  if (tempoMap[0].bar !== 1 || tempoMap[0].bpm !== baseTempoBpm) fail('song.tempoMap', 'must begin at bar 1 with sharedBrief.baseTempoBpm.');
  for (let i = 1; i < tempoMap.length; i += 1) if (tempoMap[i].bar <= tempoMap[i - 1].bar) fail(`song.tempoMap[${i}].bar`, 'must be strictly increasing.');

  if (!Array.isArray(song.tracks) || song.tracks.length < 2 || song.tracks.length > 4) fail('song.tracks', 'must contain 2 through 4 compact voices.');
  const trackByKey = new Map();
  const tracks = song.tracks.map((raw, index) => {
    const path = `song.tracks[${index}]`;
    object(raw, path, ['key', 'name', 'role']);
    const trackKey = key(raw.key, `${path}.key`);
    if (trackKey === 'harmony') fail(`${path}.key`, 'harmony is reserved for the generated chord voice.');
    if (trackByKey.has(trackKey)) fail(`${path}.key`, 'must be unique.');
    const track = { key: trackKey, name: text(raw.name, `${path}.name`, 80), role: text(raw.role, `${path}.role`, 64).toLowerCase() };
    trackByKey.set(trackKey, track);
    return track;
  });
  if (![...trackByKey.values()].some(track => ROLE_DRUMS.has(track.role))) fail('song.tracks', 'must include a drum or percussion voice.');
  if (![...trackByKey.values()].some(track => ROLE_GUITARS.has(track.role))) fail('song.tracks', 'must include a guitar voice.');

  if (!Array.isArray(song.phrases) || song.phrases.length < 3 || song.phrases.length > 16) fail('song.phrases', 'must contain 3 through 16 compact musical phrases.');
  const phraseByKey = new Map();
  const phrases = song.phrases.map((raw, index) => {
    const path = `song.phrases[${index}]`;
    object(raw, path, ['key', 'name', 'trackKey', 'role', 'lengthBars', 'relatedPhraseKey', 'relation']);
    const phraseKey = key(raw.key, `${path}.key`);
    if (phraseByKey.has(phraseKey)) fail(`${path}.key`, 'must be unique.');
    const trackKey = key(raw.trackKey, `${path}.trackKey`);
    if (!trackByKey.has(trackKey)) fail(`${path}.trackKey`, 'must identify a declared track.');
    const relation = raw.relation;
    if (!RELATIONS.has(relation)) fail(`${path}.relation`, 'must be none, picked_connection, development, or transition.');
    const relatedPhraseKey = raw.relatedPhraseKey === null ? null : key(raw.relatedPhraseKey, `${path}.relatedPhraseKey`);
    if (relation === 'none' && relatedPhraseKey !== null) fail(`${path}.relatedPhraseKey`, 'must be null when relation is none.');
    if (['picked_connection', 'development'].includes(relation) && relatedPhraseKey === null) {
      fail(`${path}.relatedPhraseKey`, 'must identify a phrase for picked_connection and development relations.');
    }
    const phrase = {
      key: phraseKey,
      name: text(raw.name, `${path}.name`, 100),
      trackKey,
      role: text(raw.role, `${path}.role`, 64),
      lengthBars: integer(raw.lengthBars, `${path}.lengthBars`, 1, 8),
      relatedPhraseKey,
      relation
    };
    phraseByKey.set(phraseKey, phrase);
    return phrase;
  });
  if (!phraseByKey.has(hookPhraseKey)) fail('song.sharedBrief.hookPhraseKey', 'must identify a compact phrase.');
  for (const phrase of phrases) {
    if (phrase.relatedPhraseKey && !phraseByKey.has(phrase.relatedPhraseKey)) fail(`song.phrases.${phrase.key}.relatedPhraseKey`, 'must identify a compact phrase.');
    if (phrase.key === hookPhraseKey && phrase.relation !== 'none') fail(`song.phrases.${phrase.key}.relation`, 'the shared hook must be a source phrase.');
  }

  if (!Array.isArray(song.phraseEvents) || song.phraseEvents.length < 1 || song.phraseEvents.length > 512) fail('song.phraseEvents', 'must contain 1 through 512 compact events.');
  const eventsByPhrase = new Map(phrases.map(phrase => [phrase.key, []]));
  const phraseEvents = song.phraseEvents.map((raw, index) => {
    const path = `song.phraseEvents[${index}]`;
    object(raw, path, ['phraseKey', 'barOffset', 'start16th', 'duration16ths', 'kind', 'midi', 'drumName']);
    const phraseKey = key(raw.phraseKey, `${path}.phraseKey`);
    const phrase = phraseByKey.get(phraseKey);
    if (!phrase) fail(`${path}.phraseKey`, 'must identify a compact phrase.');
    const track = trackByKey.get(phrase.trackKey);
    const barOffset = integer(raw.barOffset, `${path}.barOffset`, 0, phrase.lengthBars - 1);
    const start16th = integer(raw.start16th, `${path}.start16th`, 0, ticksPerBar - 1);
    const duration16ths = integer(raw.duration16ths, `${path}.duration16ths`, 1, ticksPerBar - start16th);
    if (!['note', 'rest', 'drum_hit'].includes(raw.kind)) fail(`${path}.kind`, 'must be note, rest, or drum_hit.');
    let midi = null;
    let drumName = null;
    if (raw.kind === 'note') {
      if (ROLE_DRUMS.has(track.role)) fail(`${path}.kind`, 'drum voices must use drum_hit events.');
      midi = integer(raw.midi, `${path}.midi`, 24, 96);
      if (raw.drumName !== null) fail(`${path}.drumName`, 'must be null for pitched notes.');
    } else if (raw.kind === 'drum_hit') {
      if (!ROLE_DRUMS.has(track.role)) fail(`${path}.kind`, 'drum_hit events require a drum or percussion voice.');
      midi = integer(raw.midi, `${path}.midi`, 35, 81);
      if (!DRUM_NAMES.has(raw.drumName)) fail(`${path}.drumName`, 'must identify a supported drum sound.');
      drumName = raw.drumName;
      const supportedPitches = {
        kick: new Set([35, 36]), snare: new Set([38, 40]), closed_hat: new Set([42, 44]),
        open_hat: new Set([46]), tom: new Set([41, 43, 45, 47, 48, 50]),
        crash: new Set([49, 57]), ride: new Set([51, 53, 59]), other: null
      };
      if (drumName !== 'other' && !supportedPitches[drumName]?.has(midi)) fail(`${path}.midi`, 'must match its named General MIDI drum sound.');
      if (duration16ths !== 1) fail(`${path}.duration16ths`, 'drum hits must occupy one 16th-note tick.');
    } else {
      if (ROLE_DRUMS.has(track.role)) fail(`${path}.kind`, 'drum voices use silence between hits instead of rest events.');
      if (raw.midi !== null || raw.drumName !== null) fail(path, 'rest events require null midi and drumName values.');
    }
    const event = { phraseKey, barOffset, start16th, duration16ths, kind: raw.kind, midi, drumName };
    eventsByPhrase.get(phraseKey).push(event);
    return event;
  });
  for (const phrase of phrases) {
    const events = eventsByPhrase.get(phrase.key);
    if (!events.length || events.every(event => event.kind === 'rest')) fail(`song.phrases.${phrase.key}`, 'must contain at least one note or drum hit.');
    const track = trackByKey.get(phrase.trackKey);
    const sorted = [...events].sort((a, b) => a.barOffset - b.barOffset || a.start16th - b.start16th || (a.midi ?? -1) - (b.midi ?? -1));
    let previousBar = -1;
    let previousEnd = 0;
    for (const [eventIndex, event] of sorted.entries()) {
      if (event.barOffset !== previousBar) { previousBar = event.barOffset; previousEnd = 0; }
      if (!ROLE_DRUMS.has(track.role) && event.start16th < previousEnd) fail(`song.phraseEvents.${phrase.key}[${eventIndex}]`, 'overlaps an earlier event in the same phrase voice.');
      if (!ROLE_DRUMS.has(track.role)) previousEnd = event.start16th + event.duration16ths;
    }
  }

  if (!Array.isArray(song.placements) || song.placements.length < 1 || song.placements.length > 256) fail('song.placements', 'must contain 1 through 256 phrase placements.');
  const placements = song.placements.map((raw, index) => {
    const path = `song.placements[${index}]`;
    object(raw, path, ['phraseKey', 'sequenceId', 'firstBarOffset', 'repetitions', 'transposeSemitones']);
    const phraseKey = key(raw.phraseKey, `${path}.phraseKey`);
    const phrase = phraseByKey.get(phraseKey);
    if (!phrase) fail(`${path}.phraseKey`, 'must identify a compact phrase.');
    const sequenceId = text(raw.sequenceId, `${path}.sequenceId`, 64);
    const section = sections.find(item => sameId(item.sequenceId, sequenceId));
    if (!section) fail(`${path}.sequenceId`, 'must identify a current section occurrence.');
    const firstBarOffset = integer(raw.firstBarOffset, `${path}.firstBarOffset`, 0, section.barCount - 1);
    const repetitions = integer(raw.repetitions, `${path}.repetitions`, 1, 8);
    if (repetitions > 4) fail(`${path}.repetitions`, 'a compact phrase may not be padded more than four times.');
    if (firstBarOffset + phrase.lengthBars * repetitions > section.barCount) fail(path, 'phrase repetitions extend beyond their section.');
    return {
      phraseKey,
      sequenceId: section.sequenceId,
      firstBarOffset,
      repetitions,
      transposeSemitones: integer(raw.transposeSemitones, `${path}.transposeSemitones`, -12, 12)
    };
  });

  if (!Array.isArray(song.harmony) || song.harmony.length > 512) fail('song.harmony', 'must contain at most 512 chord events.');
  const harmony = song.harmony.map((raw, index) => {
    const path = `song.harmony[${index}]`;
    object(raw, path, ['sequenceId', 'barOffset', 'start16th', 'duration16ths', 'symbol', 'voicingMidi']);
    const sequenceId = text(raw.sequenceId, `${path}.sequenceId`, 64);
    const section = sections.find(item => sameId(item.sequenceId, sequenceId));
    if (!section) fail(`${path}.sequenceId`, 'must identify a current section occurrence.');
    const barOffset = integer(raw.barOffset, `${path}.barOffset`, 0, section.barCount - 1);
    const start16th = integer(raw.start16th, `${path}.start16th`, 0, ticksPerBar - 1);
    const duration16ths = integer(raw.duration16ths, `${path}.duration16ths`, 1, ticksPerBar - start16th);
    const symbol = text(raw.symbol, `${path}.symbol`, 24);
    if (!/^[A-G](?:#|b)?(?:(?:(?:maj|min|m|dim|aug|sus|add|M)?\d{0,2}(?:(?:sus[24]|add\d{1,2}|[b#](?:5|9|11|13)))*(?:\([A-Za-z0-9+#b,]+\))?)(?:\/[A-G](?:#|b)?)?)?$/.test(symbol)) fail(`${path}.symbol`, 'must be a safe chord symbol.');
    if (!Array.isArray(raw.voicingMidi) || raw.voicingMidi.length < 2 || raw.voicingMidi.length > 8) fail(`${path}.voicingMidi`, 'must contain 2 through 8 chord pitches.');
    const voicingMidi = raw.voicingMidi.map((pitch, pitchIndex) => integer(pitch, `${path}.voicingMidi[${pitchIndex}]`, 24, 88));
    if (voicingMidi.some((pitch, i) => i > 0 && pitch < voicingMidi[i - 1]) || new Set(voicingMidi).size !== voicingMidi.length) fail(`${path}.voicingMidi`, 'must contain unique pitches ordered low to high.');
    return { sequenceId: section.sequenceId, barOffset, start16th, duration16ths, symbol, voicingMidi };
  });
  const harmonyByBar = new Map();
  for (const [index, event] of harmony.entries()) {
    const k = `${event.sequenceId.toLowerCase()}:${event.barOffset}`;
    const previous = harmonyByBar.get(k) ?? 0;
    if (event.start16th < previous) fail(`song.harmony[${index}]`, 'overlaps an earlier chord in the same section bar.');
    harmonyByBar.set(k, event.start16th + event.duration16ths);
  }

  if (!Array.isArray(song.transitions) || song.transitions.length !== Math.max(0, sections.length - 1)) fail('song.transitions', 'must provide one musical transition between every adjacent section occurrence.');
  const transitions = song.transitions.map((raw, index) => {
    const path = `song.transitions[${index}]`;
    object(raw, path, ['fromSequenceId', 'toSequenceId', 'phraseKey', 'fromBars', 'toBars']);
    const from = sections[index];
    const to = sections[index + 1];
    if (!sameId(raw.fromSequenceId, from.sequenceId) || !sameId(raw.toSequenceId, to.sequenceId)) fail(path, 'must connect adjacent outline occurrences in order.');
    const phraseKey = key(raw.phraseKey, `${path}.phraseKey`);
    const phrase = phraseByKey.get(phraseKey);
    if (!phrase || phrase.relation !== 'transition') fail(`${path}.phraseKey`, 'must identify a transition phrase.');
    const fromBars = integer(raw.fromBars, `${path}.fromBars`, 1, 4);
    const toBars = integer(raw.toBars, `${path}.toBars`, 1, 4);
    if (phrase.lengthBars !== fromBars + toBars) fail(path, 'transition phrase length must equal fromBars plus toBars.');
    if (from.barCount < fromBars || to.barCount < toBars) fail(path, 'transition span must fit both adjacent sections.');
    const all = eventsByPhrase.get(phraseKey);
    if (!all.some(event => event.kind !== 'rest' && event.barOffset < fromBars)
        || !all.some(event => event.kind !== 'rest' && event.barOffset >= fromBars)) fail(path, 'transition needs actual events on both sides of the section handoff.');
    return { fromSequenceId: from.sequenceId, toSequenceId: to.sequenceId, phraseKey, fromBars, toBars };
  });

  if (!Array.isArray(song.ideaUses) || song.ideaUses.length > 32) fail('song.ideaUses', 'must contain at most 32 optional idea references.');
  const ideaUses = song.ideaUses.map((raw, index) => {
    const path = `song.ideaUses[${index}]`;
    object(raw, path, ['proposalId', 'contentSha256', 'sequenceId', 'use']);
    const proposalId = text(raw.proposalId, `${path}.proposalId`, 64);
    const contentSha256 = sha(raw.contentSha256, `${path}.contentSha256`);
    const sequenceId = text(raw.sequenceId, `${path}.sequenceId`, 64);
    if (!sequenceById.has(sequenceId.toLowerCase())) fail(`${path}.sequenceId`, 'must identify a current section occurrence.');
    if (!IDEA_USES.has(raw.use)) fail(`${path}.use`, 'must be optional_direction or deferred.');
    if (availableIdeas) {
      const available = availableIdeas.find(item => sameId(item.proposalId, proposalId)
        && (item.contentSha256 ?? item.passage?.contentSha256) === contentSha256);
      if (!available) fail(path, 'must cite an available idea with its exact proposal ID and content hash.');
      if (available.userAccepted !== false || !['proposed', 'stale', 'pending'].includes(available.status)) fail(path, 'must reference an unaccepted proposed or stale idea.');
      const ideaPassage = available.passage;
      if (ideaPassage && !sameId(ideaPassage.sequenceId, sequenceId)) fail(`${path}.sequenceId`, 'an optional passage direction must remain attached to its original occurrence.');
    }
    return { proposalId, contentSha256, sequenceId, use: raw.use };
  });

  if (!Array.isArray(song.preservedPassages) || song.preservedPassages.length > 128) fail('song.preservedPassages', 'must contain at most 128 literal retained-passage references.');
  const passageBySequence = new Map((draft.passages || []).map(passage => [String(passage.sequenceId).toLowerCase(), passage]));
  const preservedPassages = song.preservedPassages.map((raw, index) => {
    const path = `song.preservedPassages[${index}]`;
    object(raw, path, ['sequenceId', 'firstBarOffset', 'contentSha256']);
    const sequenceId = text(raw.sequenceId, `${path}.sequenceId`, 64);
    const passage = passageBySequence.get(sequenceId.toLowerCase());
    if (!passage) fail(`${path}.sequenceId`, 'must reference an existing retained passage in the current draft.');
    const canonical = validateConversationPassage(passage, { allowedSequenceIds: draft.sequence.map(item => item.id) });
    const contentSha256 = sha(raw.contentSha256, `${path}.contentSha256`);
    if (contentSha256 !== canonical.contentSha256) fail(`${path}.contentSha256`, 'must match the exact retained passage content.');
    const section = sections.find(item => sameId(item.sequenceId, sequenceId));
    const firstBarOffset = integer(raw.firstBarOffset, `${path}.firstBarOffset`, 0, section.barCount - canonical.barCount);
    if (canonical.meter.numerator !== numerator || canonical.meter.denominator !== denominator) fail(path, 'retained passage meter must match the connected song meter.');
    const globalStart = firstBarBySequence.get(sequenceId.toLowerCase()) + firstBarOffset;
    const startTempo = tempoAt(tempoMap, globalStart);
    for (let bar = globalStart + 1; bar < globalStart + canonical.barCount; bar += 1) {
      if (tempoAt(tempoMap, bar) !== startTempo) fail(path, 'tempo changes may not alter a literal retained passage.');
    }
    if (startTempo !== canonical.tempoBpm) fail(path, 'tempo must match the literal retained passage.');
    return { sequenceId: section.sequenceId, firstBarOffset, contentSha256 };
  });
  if (preservedPassages.length !== passageBySequence.size) fail('song.preservedPassages', 'must include every existing retained passage exactly once.');
  if (new Set(preservedPassages.map(item => item.sequenceId.toLowerCase())).size !== preservedPassages.length) fail('song.preservedPassages', 'must not duplicate a retained passage.');

  phraseEvents.sort((a, b) => a.phraseKey.localeCompare(b.phraseKey) || a.barOffset - b.barOffset || a.start16th - b.start16th || (a.midi ?? -1) - (b.midi ?? -1));
  for (const events of eventsByPhrase.values()) events.sort((a, b) => a.barOffset - b.barOffset || a.start16th - b.start16th || (a.midi ?? -1) - (b.midi ?? -1));
  return {
    title,
    sharedBrief: {
      key: songKey,
      meter: { numerator, denominator },
      baseTempoBpm,
      arc,
      feltPulse,
      hookPhraseKey,
      ...anchorIds
    },
    tempoMap,
    sections,
    tracks,
    phrases,
    phraseEvents,
    placements,
    harmony,
    transitions,
    ideaUses,
    preservedPassages
  };
}

function tempoAt(tempoMap, bar) {
  let bpm = tempoMap[0].bpm;
  for (const change of tempoMap) {
    if (change.bar > bar) break;
    bpm = change.bpm;
  }
  return bpm;
}

function notesForPhrase(phraseKey, eventsByPhrase) {
  return eventsByPhrase.get(phraseKey).filter(event => event.kind === 'note').sort((a, b) => a.barOffset - b.barOffset || a.start16th - b.start16th);
}

function rhythmicPitchCells(events) {
  const notes = events;
  const cells = new Set();
  for (let i = 0; i + 2 < notes.length; i += 1) {
    const a = notes[i]; const b = notes[i + 1]; const c = notes[i + 2];
    const absA = a.barOffset * 1024 + a.start16th;
    const absB = b.barOffset * 1024 + b.start16th;
    const absC = c.barOffset * 1024 + c.start16th;
    cells.add(stableJson([
      b.midi - a.midi, c.midi - b.midi,
      a.duration16ths, b.duration16ths,
      absB - absA, absC - absB
    ]));
  }
  return cells;
}

function assertHookAndPickedConnection(source, eventsByPhrase, expandedByTrack, firstBarBySequence) {
  const brief = source.sharedBrief;
  const hook = source.phrases.find(phrase => phrase.key === brief.hookPhraseKey);
  const opening = source.sections.find(section => sameId(section.sequenceId, brief.openingSequenceId));
  const ending = source.sections.find(section => sameId(section.sequenceId, brief.returnSequenceId));
  const hookPlacements = source.placements.filter(item => item.phraseKey === hook.key && item.transposeSemitones === 0);
  for (const section of [opening, ending]) {
    if (!hookPlacements.some(item => sameId(item.sequenceId, section.sequenceId))) fail('song.placements', 'the same untransposed hook phrase must appear in both the opening and return sections.');
  }
  const pickedPlacements = source.placements.filter(item => sameId(item.sequenceId, brief.pickedSequenceId));
  const connectedPhrases = source.phrases.filter(phrase => phrase.relation === 'picked_connection' && phrase.relatedPhraseKey === hook.key);
  const hookCells = rhythmicPitchCells(notesForPhrase(hook.key, eventsByPhrase));
  if (!connectedPhrases.some(phrase => pickedPlacements.some(placement => placement.phraseKey === phrase.key)
      && [...rhythmicPitchCells(notesForPhrase(phrase.key, eventsByPhrase))].some(cell => hookCells.has(cell)))) {
    fail('song.phrases', 'the picked section must use a placed phrase sharing a real three-note interval/rhythm cell with the hook.');
  }
}

function spelledPitch(midi) {
  const pitchClass = midi % 12;
  const octave = Math.floor(midi / 12) - 1;
  const spellings = [['=', 'C'], ['^', 'C'], ['=', 'D'], ['_', 'E'], ['=', 'E'], ['=', 'F'], ['_', 'G'], ['=', 'G'], ['_', 'A'], ['=', 'A'], ['_', 'B'], ['=', 'B']];
  const [accidental, baseLetter] = spellings[pitchClass];
  const octaveOffset = octave - 4;
  const letter = octaveOffset >= 1 ? baseLetter.toLowerCase() : baseLetter;
  const marks = octaveOffset >= 1 ? "'".repeat(octaveOffset - 1) : ','.repeat(Math.max(0, -octaveOffset));
  return `${accidental}${letter}${marks}`;
}

function durationSuffix(ticks) { return ticks === 1 ? '' : String(ticks); }
function safeVoiceName(value) { return value.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim() || 'Voice'; }

function expandedSong(source, draft) {
  const meter = source.sharedBrief.meter;
  const ticksPerBar = METER_TICKS.get(`${meter.numerator}/${meter.denominator}`);
  const firstBarBySequence = new Map();
  const sectionBySequence = new Map();
  let barCount = 0;
  for (const section of source.sections) {
    firstBarBySequence.set(section.sequenceId.toLowerCase(), barCount + 1);
    sectionBySequence.set(section.sequenceId.toLowerCase(), section);
    barCount += section.barCount;
  }
  const phraseByKey = new Map(source.phrases.map(item => [item.key, item]));
  const eventsByPhrase = new Map(source.phrases.map(item => [item.key, []]));
  for (const event of source.phraseEvents) eventsByPhrase.get(event.phraseKey).push(event);
  const trackMeta = new Map(source.tracks.map(item => [item.key, { id: item.key, name: item.name, role: item.role }]));
  const expandedByTrack = new Map(source.tracks.map(track => [track.key, []]));
  const addPhrase = (phraseKey, startBar, transposeSemitones = 0, sequenceId, sourceKind = 'phrase', placementOffset = 0, repetition = 0) => {
    const phrase = phraseByKey.get(phraseKey);
    for (const [eventIndex, event] of eventsByPhrase.get(phraseKey).entries()) {
      expandedByTrack.get(phrase.trackKey).push({
        eventId: stableUuid(`connected:${sequenceId}:${sourceKind}:${phraseKey}:${startBar + event.barOffset}:${event.start16th}:${placementOffset}:${repetition}:${eventIndex}`),
        voiceId: phrase.trackKey,
        sourceKind,
        sourceSequenceId: sequenceId,
        sourcePhraseKey: phraseKey,
        bar: startBar + event.barOffset,
        start16th: event.start16th,
        duration16ths: event.duration16ths,
        kind: event.kind,
        midi: event.midi === null ? null : event.midi + (event.kind === 'note' ? transposeSemitones : 0),
        drumName: event.drumName,
        symbol: null,
        voicingMidi: null,
        sourceEventIndex: eventIndex
      });
      const transposedMidi = event.midi === null ? null : event.midi + (event.kind === 'note' ? transposeSemitones : 0);
      if (event.kind === 'note' && (transposedMidi < 24 || transposedMidi > 96)) fail(`song.placements.${phraseKey}`, 'transposition moves a note outside the supported MIDI range.');
    }
  };
  for (const placement of source.placements) {
    const sectionFirst = firstBarBySequence.get(placement.sequenceId.toLowerCase());
    const phrase = phraseByKey.get(placement.phraseKey);
    for (let repetition = 0; repetition < placement.repetitions; repetition += 1) {
      addPhrase(phrase.key, sectionFirst + placement.firstBarOffset + repetition * phrase.lengthBars,
        placement.transposeSemitones, placement.sequenceId, 'phrase', placement.firstBarOffset, repetition);
    }
  }
  for (const transition of source.transitions) {
    const section = sectionBySequence.get(transition.fromSequenceId.toLowerCase());
    const transitionStart = firstBarBySequence.get(transition.fromSequenceId.toLowerCase()) + section.barCount - transition.fromBars;
    addPhrase(transition.phraseKey, transitionStart, 0, transition.fromSequenceId, 'transition', section.barCount - transition.fromBars, 0);
  }
  if (!expandedByTrack.has('harmony')) expandedByTrack.set('harmony', []);
  trackMeta.set('harmony', { id: 'harmony', name: 'Harmony', role: 'harmony' });
  for (const chord of source.harmony) {
    const bar = firstBarBySequence.get(chord.sequenceId.toLowerCase()) + chord.barOffset;
    expandedByTrack.get('harmony').push({
      eventId: stableUuid(`connected:${chord.sequenceId}:harmony:${bar}:${chord.start16th}:${chord.symbol}`),
      voiceId: 'harmony', sourceKind: 'harmony', sourceSequenceId: chord.sequenceId,
      sourcePhraseKey: null, sourceEventIndex: null,
      bar,
      start16th: chord.start16th,
      duration16ths: chord.duration16ths,
      kind: 'chord',
      midi: null,
      drumName: null,
      symbol: chord.symbol,
      voicingMidi: chord.voicingMidi
    });
  }
  const passagesBySequence = new Map((draft.passages || []).map(passage => [String(passage.sequenceId).toLowerCase(), passage]));
  source.preservedPassages.forEach((ref, index) => {
    const passage = passagesBySequence.get(ref.sequenceId.toLowerCase());
    const startBar = firstBarBySequence.get(ref.sequenceId.toLowerCase()) + ref.firstBarOffset;
    for (const track of passage.tracks) {
      const id = `kept_${index + 1}_${track.id}`.slice(0, 32);
      if (!expandedByTrack.has(id)) expandedByTrack.set(id, []);
      trackMeta.set(id, { id, name: `Kept ${track.name}`, role: track.role });
      for (const event of track.events) expandedByTrack.get(id).push({
        eventId: event.eventId,
        voiceId: id,
        sourceKind: 'kept_passage',
        sourceSequenceId: ref.sequenceId,
        sourcePhraseKey: null,
        sourceEventIndex: null,
        bar: startBar + event.barOffset,
        start16th: event.start16th,
        duration16ths: event.duration16ths,
        kind: event.kind,
        midi: event.midi ?? null,
        drumName: null,
        symbol: null,
        voicingMidi: null
      });
    }
    const id = `kept_${index + 1}_passage_harmony`.slice(0, 32);
    if (!expandedByTrack.has(id)) expandedByTrack.set(id, []);
    trackMeta.set(id, { id, name: 'Kept passage harmony', role: 'harmony' });
    for (const event of passage.harmony) expandedByTrack.get(id).push({
      eventId: event.eventId,
      voiceId: id,
      sourceKind: 'kept_passage',
      sourceSequenceId: ref.sequenceId,
      sourcePhraseKey: null,
      sourceEventIndex: null,
      bar: startBar + event.barOffset,
      start16th: event.start16th,
      duration16ths: event.duration16ths,
      kind: 'chord',
      midi: null,
      drumName: null,
      symbol: event.symbol,
      voicingMidi: event.voicingMidi
    });
  });

  for (const [trackId, events] of expandedByTrack) {
    events.sort((a, b) => a.bar - b.bar || a.start16th - b.start16th || (a.midi ?? -1) - (b.midi ?? -1));
    if (trackId !== 'harmony' && !trackId.includes('_passage_harmony')) {
      let lastBar = -1; let end = 0;
      for (const event of events) {
        if (event.bar !== lastBar) { lastBar = event.bar; end = 0; }
        const isDrums = ROLE_DRUMS.has(trackMeta.get(trackId)?.role);
        if (!isDrums && event.start16th < end) fail(`score.${trackId}`, `contains overlapping events at bar ${event.bar}.`);
        if (!isDrums) end = event.start16th + event.duration16ths;
      }
    }
  }
  assertTransitionsDoNotOverlap(expandedByTrack);
  assertHookAndPickedConnection(source, eventsByPhrase);
  assertDrumsLeadFastGuitar(source, expandedByTrack, firstBarBySequence, sectionBySequence, ticksPerBar, trackMeta);
  assertDevelopedLongMovement(source, expandedByTrack, firstBarBySequence, sectionBySequence, barCount, ticksPerBar);
  const authoredBars = new Set();
  for (const events of expandedByTrack.values()) for (const event of events) if (event.kind !== 'rest') authoredBars.add(event.bar);
  for (let bar = 1; bar <= barCount; bar += 1) if (!authoredBars.has(bar)) fail('song.placements', `bar ${bar} has no authored note, drum hit, or chord; empty space cannot be padded into a composition.`);
  const scoreEventCount = [...expandedByTrack.values()].reduce((sum, events) => sum + events.length, 0);
  if (scoreEventCount > 8192) fail('song', 'expands beyond the 8192-event connected draft bound.');
  return { expandedByTrack, trackMeta, firstBarBySequence, sectionBySequence, barCount, ticksPerBar };
}

function assertDrumsLeadFastGuitar(source, expandedByTrack, firstBarBySequence, sectionBySequence, ticksPerBar, trackMeta) {
  const id = source.sharedBrief.fastSequenceId.toLowerCase();
  const section = sectionBySequence.get(id);
  const firstBar = firstBarBySequence.get(id);
  const drumEvents = [];
  const guitarEvents = [];
  for (const [trackId, events] of expandedByTrack) {
    const role = trackMeta.get(trackId)?.role;
    for (const event of events) {
      if (event.bar < firstBar || event.bar >= firstBar + section.barCount) continue;
      if (ROLE_DRUMS.has(role) && event.kind === 'drum_hit') drumEvents.push(event);
      if (ROLE_GUITARS.has(role) && event.kind === 'note') guitarEvents.push(event);
    }
  }
  drumEvents.sort((a, b) => a.bar - b.bar || a.start16th - b.start16th);
  guitarEvents.sort((a, b) => a.bar - b.bar || a.start16th - b.start16th);
  if (!drumEvents.length || drumEvents[0].bar !== firstBar || drumEvents[0].start16th !== 0) fail('song.phraseEvents', 'the fast section must begin with an actual drum hit.');
  if (!guitarEvents.length || guitarEvents[0].bar < firstBar + 1) fail('song.phraseEvents', 'the fast section guitar must enter after the drums have introduced it for one full bar.');
}

function assertDevelopedLongMovement(source, expandedByTrack, firstBarBySequence, sectionBySequence, totalBars, ticksPerBar) {
  const section = sectionBySequence.get(source.sharedBrief.fastSequenceId.toLowerCase());
  if (section.barCount < 32) return;
  const firstBar = firstBarBySequence.get(section.sequenceId.toLowerCase());
  const halfBars = Math.floor(section.barCount / 2);
  const halfSignature = startBar => {
    const material = [];
    for (const [trackId, events] of expandedByTrack) {
      for (const event of events) {
        if (event.sourceKind === 'transition' || event.kind === 'rest') continue;
        if (event.bar < startBar || event.bar >= startBar + halfBars) continue;
        material.push([
          trackId, event.bar - startBar, event.start16th, event.duration16ths, event.kind,
          event.midi, event.drumName, event.symbol, event.voicingMidi
        ]);
      }
    }
    material.sort((a, b) => stableJson(a).localeCompare(stableJson(b)));
    return stableJson(material);
  };
  if (halfBars >= 16 && halfSignature(firstBar) === halfSignature(firstBar + halfBars)) {
    fail('song.placements', 'the long movement repeats an unchanged full-length half; develop the second half with changed musical material.');
  }
  const windows = [];
  for (let offset = 0; offset + 4 <= section.barCount; offset += 4) {
    const signature = [];
    for (const [trackId, events] of expandedByTrack) {
      const local = events.filter(event => event.bar >= firstBar + offset && event.bar < firstBar + offset + 4)
        .map(event => [event.bar - (firstBar + offset), event.start16th, event.duration16ths, event.kind, event.midi, event.symbol, event.voicingMidi]);
      if (local.length) signature.push([trackId, local]);
    }
    if (!signature.length) fail('song.placements', 'the long movement contains a silent four-bar span.');
    windows.push(stableJson(signature));
  }
  const required = Math.max(3, Math.floor(section.barCount / 8));
  const unique = new Set(windows);
  if (windows.length < required || unique.size < required) fail('song.placements', `the long movement needs at least ${required} distinct four-bar musical cells, not repeated four-bar padding.`);
  const repetitions = new Map();
  for (const signature of windows) repetitions.set(signature, (repetitions.get(signature) || 0) + 1);
  if ([...repetitions.values()].some(count => count > Math.max(2, Math.floor(section.barCount / 24)))) fail('song.placements', 'the long movement repeats an unchanged four-bar cell too many times.');
  const usedPhraseKeys = new Set(source.placements.filter(item => sameId(item.sequenceId, section.sequenceId)).map(item => item.phraseKey));
  if (usedPhraseKeys.size < Math.max(3, Math.floor(section.barCount / 16))) fail('song.placements', 'the long movement needs distinct phrase material across its development.');
}

function assertTransitionsDoNotOverlap(expandedByTrack) {
  for (const [trackId, events] of expandedByTrack) {
    const transitions = events.filter(event => event.sourceKind === 'transition');
    const authored = events.filter(event => event.sourceKind !== 'transition');
    for (const transition of transitions) {
      const conflict = authored.find(event => event.bar === transition.bar
        && transition.start16th < event.start16th + event.duration16ths
        && event.start16th < transition.start16th + transition.duration16ths);
      if (conflict) fail(`song.transitions.${trackId}`, `transition event at bar ${transition.bar}, tick ${transition.start16th} overlaps same-voice authored material.`);
    }
  }
}

function renderBar(events, ticksPerBar, { harmony = false, drums = false } = {}) {
  const tokens = [];
  let cursor = 0;
  const sorted = [...events].sort((a, b) => a.start16th - b.start16th || (a.midi ?? -1) - (b.midi ?? -1));
  for (let index = 0; index < sorted.length;) {
    const event = sorted[index];
    if (event.start16th > cursor) tokens.push(...renderRest(event.start16th - cursor));
    if (harmony || event.kind === 'chord') {
      tokens.push(...renderTiedDuration(event.duration16ths, (duration, continuation) =>
        `${continuation ? '' : `"${event.symbol}"`}[${event.voicingMidi.map(spelledPitch).join('')}]${durationSuffix(duration)}`));
    } else if (event.kind === 'rest') {
      tokens.push(...renderRest(event.duration16ths));
    } else if (drums) {
      const simultaneous = sorted.slice(index).filter(item => item.start16th === event.start16th);
      tokens.push(`[${simultaneous.map(item => spelledPitch(item.midi)).join('')}]${durationSuffix(event.duration16ths)}`);
      index += simultaneous.length - 1;
    } else {
      tokens.push(...renderTiedDuration(event.duration16ths, (duration) => `${spelledPitch(event.midi)}${durationSuffix(duration)}`));
    }
    cursor = event.start16th + event.duration16ths;
    index += 1;
  }
  if (cursor < ticksPerBar) tokens.push(...renderRest(ticksPerBar - cursor));
  return tokens.join(' ');
}

function durationPieces(ticks) {
  const pieces = [];
  let remaining = ticks;
  for (const duration of LEGAL_ABC_DURATIONS) {
    while (remaining >= duration) {
      pieces.push(duration);
      remaining -= duration;
    }
  }
  if (remaining !== 0) fail('score.duration', `cannot spell ${ticks} sixteenth ticks with supported ABC durations.`);
  return pieces;
}

function renderRest(ticks) {
  return durationPieces(ticks).map(duration => `z${durationSuffix(duration)}`);
}

function renderTiedDuration(ticks, spellSegment) {
  const pieces = durationPieces(ticks);
  return pieces.map((duration, index) => `${spellSegment(duration, index > 0)}${index < pieces.length - 1 ? '-' : ''}`);
}

function gmProgramForRole(role) {
  const normalized = String(role || '').toLowerCase();
  if (normalized.includes('picked') && normalized.includes('guitar')) return 24;
  if (normalized.includes('bass')) return 33;
  if (normalized.includes('guitar')) return 30;
  return 0;
}

function abcArtifact(textValue) {
  return { format: FORMAT, text: textValue, sha256: sha256Hex(textValue) };
}

function renderRange(source, expanded, { firstBar, barCount, title }) {
  const lastBar = firstBar + barCount - 1;
  const tempo = tempoAt(source.tempoMap, firstBar);
  const meter = source.sharedBrief.meter;
  const keyValue = source.sharedBrief.key;
  const tracks = [...expanded.trackMeta.values()].sort((a, b) => {
    const aDrums = ROLE_DRUMS.has(a.role) ? 0 : 1;
    const bDrums = ROLE_DRUMS.has(b.role) ? 0 : 1;
    return aDrums - bDrums;
  });
  const lines = [
    'X:1', `T:${title}`, `M:${meter.numerator}/${meter.denominator}`, 'L:1/16',
    `Q:1/4=${tempo}`, `K:${keyValue}`
  ];
  for (const track of tracks) {
    lines.push(`V:${track.id} name="${safeVoiceName(track.name)}"`);
  }
  for (const [trackIndex, track] of tracks.entries()) {
    lines.push(`[V:${track.id}]`);
    const channel = ROLE_DRUMS.has(track.role) ? 10 : (trackIndex % 9) + 1;
    lines.push(`%%MIDI channel ${channel}`);
    if (!ROLE_DRUMS.has(track.role)) lines.push(`%%MIDI program ${gmProgramForRole(track.role)}`);
    const events = expanded.expandedByTrack.get(track.id) || [];
    const bars = [];
    for (let absoluteBar = firstBar; absoluteBar <= lastBar; absoluteBar += 1) {
      const barEvents = events.filter(event => event.bar === absoluteBar);
      const tempoChange = tempoMapEntryAt(source.tempoMap, absoluteBar);
      const tempoDirective = trackIndex === 0 && tempoChange && absoluteBar !== firstBar ? `[Q:1/4=${tempoChange.bpm}] ` : '';
      bars.push(`${tempoDirective}${renderBar(barEvents, expanded.ticksPerBar, { harmony: track.role === 'harmony', drums: ROLE_DRUMS.has(track.role) })}${absoluteBar === lastBar ? ' |]' : ' |'}`);
    }
    lines.push(bars.join(' '));
  }
  return abcArtifact(`${lines.join('\n')}\n`);
}

/** Render a checked range from the current Plan event grid using the same
 * notation rules as the original connected-song compiler. This is the cache
 * compiler for proposal-first edits to an already imported v2 composition;
 * the immutable source recipe and its original ABC remain untouched. */
export function renderConnectedCompositionRange(composition, { firstBar, barCount, title }) {
  const lastBar = firstBar + barCount - 1;
  if (!Number.isSafeInteger(firstBar) || firstBar < 1 || !Number.isSafeInteger(barCount) || barCount < 1
      || lastBar > composition.barCount || typeof title !== 'string' || !title.trim() || title.length > 200) {
    throw new HttpError(400, 'invalid_connected_song_composition', 'The requested rehearsal range or title is invalid.');
  }
  const meter = composition.meter;
  const keyValue = composition.key;
  const tracks = [...composition.score.tracks].sort((a, b) => {
    const aDrums = ROLE_DRUMS.has(a.role) ? 0 : 1;
    const bDrums = ROLE_DRUMS.has(b.role) ? 0 : 1;
    return aDrums - bDrums || a.id.localeCompare(b.id);
  });
  const lines = [
    'X:1', `T:${title}`, `M:${meter.numerator}/${meter.denominator}`, 'L:1/16',
    `Q:1/4=${tempoAt(composition.tempoMap, firstBar)}`, `K:${keyValue}`
  ];
  for (const track of tracks) lines.push(`V:${track.id} name="${safeVoiceName(track.name)}"`);
  for (const [trackIndex, track] of tracks.entries()) {
    lines.push(`[V:${track.id}]`);
    const drums = ROLE_DRUMS.has(track.role);
    lines.push(`%%MIDI channel ${drums ? 10 : (trackIndex % 9) + 1}`);
    if (!drums) lines.push(`%%MIDI program ${gmProgramForRole(track.role)}`);
    const events = composition.score.events.filter(event => event.voiceId === track.id);
    const bars = [];
    for (let absoluteBar = firstBar; absoluteBar <= lastBar; absoluteBar += 1) {
      const barEvents = events.filter(event => event.bar === absoluteBar);
      const tempoChange = composition.tempoMap.find(entry => entry.bar === absoluteBar);
      const tempoDirective = trackIndex === 0 && tempoChange && absoluteBar !== firstBar ? `[Q:1/4=${tempoChange.bpm}] ` : '';
      bars.push(`${tempoDirective}${renderBar(barEvents, composition.score.ticksPerBar, { harmony: track.role === 'harmony', drums })}${absoluteBar === lastBar ? ' |]' : ' |'}`);
    }
    lines.push(bars.join(' '));
  }
  return abcArtifact(`${lines.join('\n')}\n`);
}

function tempoMapEntryAt(tempoMap, bar) { return tempoMap.find(entry => entry.bar === bar) || null; }

function durationSeconds(tempoMap, sections, firstBarBySequence, meter) {
  let seconds = 0;
  const quarterNotesPerBar = meter.numerator * 4 / meter.denominator;
  for (const section of sections) {
    const firstBar = firstBarBySequence.get(section.sequenceId.toLowerCase());
    const lastBar = firstBar + section.barCount - 1;
    for (let bar = firstBar; bar <= lastBar; bar += 1) {
      const bpm = tempoAt(tempoMap, bar);
      seconds += quarterNotesPerBar * 60 / bpm;
    }
  }
  return Math.round(seconds * 1000) / 1000;
}

function scoreArtifact(expanded) {
  const events = [];
  for (const [voiceId, voiceEvents] of expanded.expandedByTrack) {
    for (const event of voiceEvents) {
      events.push({
        eventId: event.eventId,
        voiceId,
        bar: event.bar,
        start16th: event.start16th,
        duration16ths: event.duration16ths,
        kind: event.kind,
        midi: event.midi ?? null,
        drumName: event.drumName ?? null,
        symbol: event.symbol ?? null,
        voicingMidi: event.voicingMidi ?? null,
        sourceKind: event.sourceKind,
        sourceSequenceId: event.sourceSequenceId,
        sourcePhraseKey: event.sourcePhraseKey,
        sourceEventIndex: event.sourceEventIndex
      });
    }
  }
  events.sort((a, b) => a.bar - b.bar || a.start16th - b.start16th || a.voiceId.localeCompare(b.voiceId) || a.eventId.localeCompare(b.eventId));
  if (new Set(events.map(event => event.eventId)).size !== events.length) fail('score.events', 'expanded event IDs must be unique.');
  return {
    format: 'connected-song-event-grid-v1',
    barCount: expanded.barCount,
    ticksPerBar: expanded.ticksPerBar,
    tracks: [...expanded.trackMeta.values()].map(({ id, name, role }) => ({ id, name, role })),
    events
  };
}

function buildArtifact(source, draft) {
  const expanded = expandedSong(source, draft);
  const sectionAbcs = source.sections.map(section => {
    const firstBar = expanded.firstBarBySequence.get(section.sequenceId.toLowerCase());
    const identity = draft.sectionIdentities.find(item => sameId(item.id, draft.sequence.find(entry => sameId(entry.id, section.sequenceId)).sectionId));
    const title = identity?.name || `Section ${section.sequenceId}`;
    return {
      sequenceId: section.sequenceId,
      title,
      firstBar,
      barCount: section.barCount,
      tempoBpm: tempoAt(source.tempoMap, firstBar),
      status: 'composed',
      abc: renderRange(source, expanded, { firstBar, barCount: section.barCount, title: `${source.title} · ${title}` })
    };
  });
  const transitionAbcs = source.transitions.map((transition, index) => {
    const from = source.sections[index];
    const firstBar = expanded.firstBarBySequence.get(from.sequenceId.toLowerCase()) + from.barCount - transition.fromBars;
    const barCount = transition.fromBars + transition.toBars;
    const fromName = sectionAbcs[index].title;
    const toName = sectionAbcs[index + 1].title;
    return {
      fromSequenceId: transition.fromSequenceId,
      toSequenceId: transition.toSequenceId,
      firstBar,
      barCount,
      abc: renderRange(source, expanded, { firstBar, barCount, title: `${source.title} · ${fromName} to ${toName}` })
    };
  });
  const body = {
    schemaVersion: 1,
    title: source.title,
    sharedBrief: source.sharedBrief,
    barCount: expanded.barCount,
    durationSeconds: durationSeconds(source.tempoMap, source.sections, expanded.firstBarBySequence, source.sharedBrief.meter),
    tempoMap: source.tempoMap,
    source,
    score: scoreArtifact(expanded),
    sections: sectionAbcs,
    transitions: transitionAbcs,
    abc: renderRange(source, expanded, { firstBar: 1, barCount: expanded.barCount, title: `${source.title} · full connected draft` }),
    reviewState: 'draft',
    userAccepted: false
  };
  const contentSha256 = sha256Hex(stableJson(body));
  return { ...body, contentSha256, id: stableUuid(`connected-song:${contentSha256}`) };
}

/** Compile compact phrase events and placements into a deterministic connected Song draft. */
export function compileConnectedSong(song, { draft, idSeed: _idSeed = null, availableIdeas = undefined } = {}) {
  const source = normalizeSong(song, { draft, availableIdeas });
  return buildArtifact(source, draft);
}

/** Expand a canonical raw song recipe into stable, inspectable note-level events. */
export function expandConnectedSongScore(song, { draft, availableIdeas = undefined } = {}) {
  const source = normalizeSong(song, { draft, availableIdeas });
  return scoreArtifact(expandedSong(source, draft));
}

/** Rebuild and verify the full and per-section ABC, hashes, ranges, and source recipe. */
export function validateConnectedSong(artifact, { draft } = {}) {
  try {
    const required = ['schemaVersion', 'title', 'sharedBrief', 'barCount', 'durationSeconds', 'tempoMap', 'source', 'score', 'sections', 'transitions', 'abc', 'reviewState', 'userAccepted', 'contentSha256', 'id'];
    object(artifact, 'connectedSong', required);
    const canonical = compileConnectedSong(artifact.source, { draft });
    if (stableJson(canonical) !== stableJson(artifact)) fail('connectedSong', 'does not match the canonical phrase placements, expanded ABC, section tunes, and content hash.', 400, 'invalid_plan');
    return canonical;
  } catch (error) {
    if (error instanceof HttpError && error.status === 400 && error.code === 'invalid_plan') throw error;
    throw new HttpError(400, 'invalid_plan', error?.message || 'connectedSong is not a canonical connected draft.');
  }
}

export const connectedSongAbcFormat = FORMAT;
