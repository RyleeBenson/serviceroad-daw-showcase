import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';

const ABC_FORMAT = 'abcjs-conversation-passage-v1';
const supportedMeters = new Map([
  ['4/4', { numerator: 4, denominator: 4, ticksPerBar: 16 }],
  ['3/4', { numerator: 3, denominator: 4, ticksPerBar: 12 }],
  ['6/8', { numerator: 6, denominator: 8, ticksPerBar: 12 }]
]);
const artifactKeys = [
  'schemaVersion', 'id', 'sequenceId', 'title', 'key', 'tempoBpm', 'meter', 'barCount',
  'tracks', 'harmony', 'abc', 'contentSha256'
];

function invalid(path, message, status = 400, code = 'invalid_conversation_passage') {
  throw new HttpError(status, code, `${path}: ${message}`);
}

function object(value, path, allowedKeys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'must be an object.');
  const unknown = Object.keys(value).filter(key => !allowedKeys.includes(key));
  if (unknown.length) invalid(path, `contains unsupported field(s): ${unknown.join(', ')}.`);
  return value;
}

function plainText(value, path, maximum, { required = true } = {}) {
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) {
    invalid(path, `must be ${required ? 'non-empty and ' : ''}plain text no longer than ${maximum} characters.`);
  }
  return value;
}

function integer(value, path, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    invalid(path, `must be an integer in [${minimum}, ${maximum}].`);
  }
  return value;
}

function uuid(value, path) {
  try { return requireUuid(value, path); }
  catch { invalid(path, 'must be a UUID.'); }
}

function meter(value, path) {
  object(value, path, ['numerator', 'denominator']);
  const numerator = integer(value.numerator, `${path}.numerator`, 1, 32);
  const denominator = integer(value.denominator, `${path}.denominator`, 1, 32);
  const result = supportedMeters.get(`${numerator}/${denominator}`);
  if (!result) invalid(path, 'must be 4/4, 3/4, or 6/8 on the 16th-note grid.');
  return { numerator, denominator, ticksPerBar: result.ticksPerBar };
}

function validateAllowedSequenceIds(sequenceIds) {
  if (sequenceIds === undefined) return null;
  if (!Array.isArray(sequenceIds)) invalid('allowedSequenceIds', 'must be an array of UUIDs.');
  return new Set(sequenceIds.map((id, index) => uuid(id, `allowedSequenceIds[${index}]`)));
}

function checkSequenceId(sequenceId, allowedSequenceIds) {
  if (allowedSequenceIds && !allowedSequenceIds.has(sequenceId)) {
    invalid('sequenceId', 'must identify a section occurrence in the current Song Plan.');
  }
}

function validatePitch(value, path, { high = 96 } = {}) {
  return integer(value, path, 24, high);
}

function normalizedTrack(raw, index, { ticksPerBar, barCount, sequenceId }) {
  const path = `passage.tracks[${index}]`;
  const track = object(raw, path, ['id', 'name', 'role', 'events']);
  const id = plainText(track.id, `${path}.id`, 24);
  if (!/^[a-z][a-z0-9_-]{0,23}$/.test(id) || id === 'harmony') {
    invalid(`${path}.id`, 'must be a unique lowercase voice ID other than harmony.');
  }
  const name = plainText(track.name, `${path}.name`, 100);
  const role = plainText(track.role, `${path}.role`, 80);
  if (!Array.isArray(track.events) || track.events.length < 1 || track.events.length > 128) {
    invalid(`${path}.events`, 'must contain 1 through 128 timed note or rest events.');
  }

  const events = track.events.map((rawEvent, eventIndex) => {
    const eventPath = `${path}.events[${eventIndex}]`;
    const event = object(rawEvent, eventPath, ['barOffset', 'start16th', 'duration16ths', 'kind', 'midi']);
    const barOffset = integer(event.barOffset, `${eventPath}.barOffset`, 0, barCount - 1);
    const start16th = integer(event.start16th, `${eventPath}.start16th`, 0, ticksPerBar - 1);
    const duration16ths = integer(event.duration16ths, `${eventPath}.duration16ths`, 1, ticksPerBar - start16th);
    if (event.kind === 'note') {
      const midi = validatePitch(event.midi, `${eventPath}.midi`);
      return { barOffset, start16th, duration16ths, kind: 'note', midi };
    }
    if (event.kind === 'rest') {
      if (Object.hasOwn(event, 'midi') && event.midi !== null) invalid(`${eventPath}.midi`, 'must be omitted or null for a rest.');
      return { barOffset, start16th, duration16ths, kind: 'rest' };
    }
    invalid(`${eventPath}.kind`, 'must equal note or rest.');
  });

  events.sort((a, b) => a.barOffset - b.barOffset || a.start16th - b.start16th);
  let noteCount = 0;
  let previousBar = -1;
  let previousEnd = 0;
  const onsetIndexByBar = new Map();
  for (const [eventIndex, event] of events.entries()) {
    if (event.barOffset !== previousBar) {
      previousBar = event.barOffset;
      previousEnd = 0;
      onsetIndexByBar.set(event.barOffset, 0);
    }
    if (event.start16th < previousEnd) invalid(`${path}.events[${eventIndex}]`, 'overlaps an earlier event in the same voice.');
    previousEnd = event.start16th + event.duration16ths;
    if (event.kind === 'note') noteCount += 1;
    const onsetIndex = onsetIndexByBar.get(event.barOffset);
    event.eventId = stableUuid(`${sequenceId}:track:${id}:bar:${event.barOffset}:onset:${event.start16th}:index:${onsetIndex}`);
    onsetIndexByBar.set(event.barOffset, onsetIndex + 1);
  }
  if (!noteCount) invalid(`${path}.events`, 'must contain at least one pitched note.');
  return { id, name, role, events };
}

const chordSymbolPattern = /^[A-G](?:#|b)?(?:(?:(?:maj|min|m|dim|aug|sus|add|M)?\d{0,2}(?:(?:sus[24]|add\d{1,2}|[b#](?:5|9|11|13)))*(?:\([A-Za-z0-9+#b,]+\))?)(?:\/[A-G](?:#|b)?)?)?$/;

function normalizedHarmony(value, { ticksPerBar, barCount, sequenceId }) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 64) {
    invalid('passage.harmony', 'must contain 1 through 64 timed chord voicings.');
  }
  const events = value.map((rawEvent, index) => {
    const path = `passage.harmony[${index}]`;
    const event = object(rawEvent, path, ['barOffset', 'start16th', 'duration16ths', 'symbol', 'voicingMidi']);
    const barOffset = integer(event.barOffset, `${path}.barOffset`, 0, barCount - 1);
    const start16th = integer(event.start16th, `${path}.start16th`, 0, ticksPerBar - 1);
    const duration16ths = integer(event.duration16ths, `${path}.duration16ths`, 1, ticksPerBar - start16th);
    const symbol = plainText(event.symbol, `${path}.symbol`, 24);
    if (!chordSymbolPattern.test(symbol)) invalid(`${path}.symbol`, 'must be a safe chord symbol such as Am7, Am(add9), F#dim, or Bbmaj7.');
    if (!Array.isArray(event.voicingMidi) || event.voicingMidi.length < 2 || event.voicingMidi.length > 8) {
      invalid(`${path}.voicingMidi`, 'must contain 2 through 8 pitches for a playable chord voice.');
    }
    const voicingMidi = event.voicingMidi.map((pitch, pitchIndex) => validatePitch(pitch, `${path}.voicingMidi[${pitchIndex}]`, { high: 88 }));
    if (new Set(voicingMidi).size !== voicingMidi.length) invalid(`${path}.voicingMidi`, 'must not repeat pitches.');
    if (voicingMidi.some((pitch, pitchIndex) => pitchIndex > 0 && pitch < voicingMidi[pitchIndex - 1])) {
      invalid(`${path}.voicingMidi`, 'must be ordered from lowest to highest pitch.');
    }
    return { barOffset, start16th, duration16ths, symbol, voicingMidi };
  });

  events.sort((a, b) => a.barOffset - b.barOffset || a.start16th - b.start16th);
  let previousBar = -1;
  let previousEnd = 0;
  const onsetIndexByBar = new Map();
  for (const [eventIndex, event] of events.entries()) {
    if (event.barOffset !== previousBar) {
      previousBar = event.barOffset;
      previousEnd = 0;
      onsetIndexByBar.set(event.barOffset, 0);
    }
    if (event.start16th < previousEnd) invalid(`passage.harmony[${eventIndex}]`, 'overlaps an earlier chord event.');
    previousEnd = event.start16th + event.duration16ths;
    const onsetIndex = onsetIndexByBar.get(event.barOffset);
    event.eventId = stableUuid(`${sequenceId}:harmony:bar:${event.barOffset}:onset:${event.start16th}:index:${onsetIndex}`);
    onsetIndexByBar.set(event.barOffset, onsetIndex + 1);
  }
  return events;
}

function spelledPitch(midi) {
  const pitchClass = midi % 12;
  const octave = Math.floor(midi / 12) - 1;
  const spellings = [
    ['=', 'C'], ['^', 'C'], ['=', 'D'], ['_', 'E'], ['=', 'E'], ['=', 'F'],
    ['_', 'G'], ['=', 'G'], ['_', 'A'], ['=', 'A'], ['_', 'B'], ['=', 'B']
  ];
  const [accidental, baseLetter] = spellings[pitchClass];
  const octaveOffset = octave - 4;
  const letter = octaveOffset >= 1 ? baseLetter.toLowerCase() : baseLetter;
  const octaveMarks = octaveOffset >= 1 ? "'".repeat(octaveOffset - 1) : ','.repeat(Math.max(0, -octaveOffset));
  return `${accidental}${letter}${octaveMarks}`;
}

function durationSuffix(duration16ths) {
  return duration16ths === 1 ? '' : String(duration16ths);
}

function eventsByBar(events, barCount) {
  const bars = Array.from({ length: barCount }, () => []);
  for (const event of events) bars[event.barOffset].push(event);
  return bars;
}

function renderVoiceBars(events, barCount, ticksPerBar, { harmony = false } = {}) {
  return eventsByBar(events, barCount).map((barEvents, barIndex) => {
    const parts = [];
    let cursor = 0;
    for (const event of barEvents) {
      if (event.start16th > cursor) parts.push(`z${durationSuffix(event.start16th - cursor)}`);
      if (harmony) {
        const chord = `[${event.voicingMidi.map(spelledPitch).join('')}]${durationSuffix(event.duration16ths)}`;
        parts.push(`"${event.symbol}"${chord}`);
      } else if (event.kind === 'rest') {
        parts.push(`z${durationSuffix(event.duration16ths)}`);
      } else {
        parts.push(`${spelledPitch(event.midi)}${durationSuffix(event.duration16ths)}`);
      }
      cursor = event.start16th + event.duration16ths;
    }
    if (cursor < ticksPerBar) parts.push(`z${durationSuffix(ticksPerBar - cursor)}`);
    return `${parts.join(' ')}${barIndex === barCount - 1 ? ' |]' : ' |'}`;
  }).join(' ');
}

function abcVoiceName(value) {
  return value.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim() || 'Voice';
}

function renderPassageAbc(passage, ticksPerBar) {
  const lines = [
    'X:1',
    `T:${passage.title}`,
    `M:${passage.meter.numerator}/${passage.meter.denominator}`,
    'L:1/16',
    `Q:1/4=${passage.tempoBpm}`,
    `K:${passage.key}`
  ];
  for (const track of passage.tracks) lines.push(`V:${track.id} name="${abcVoiceName(track.name)}"`);
  lines.push('V:harmony name="Harmony"');
  for (const track of passage.tracks) {
    lines.push(`[V:${track.id}] ${renderVoiceBars(track.events, passage.barCount, ticksPerBar)}`);
  }
  lines.push(`[V:harmony] ${renderVoiceBars(passage.harmony, passage.barCount, ticksPerBar, { harmony: true })}`);
  return `${lines.join('\n')}\n`;
}

function passageContentSha256(artifact) {
  const { contentSha256: _omitted, ...content } = artifact;
  return sha256Hex(stableJson(content));
}

function operationArtifact(operation, { allowedSequenceIds = undefined } = {}) {
  object(operation, 'operation', ['type', 'sequenceId', 'passage', 'baseContentSha256']);
  if (!['create_passage', 'revise_passage'].includes(operation.type)) invalid('operation.type', 'must equal create_passage or revise_passage.');
  const sequenceId = uuid(operation.sequenceId, 'operation.sequenceId');
  const allowed = validateAllowedSequenceIds(allowedSequenceIds);
  checkSequenceId(sequenceId, allowed);

  const input = object(operation.passage, 'operation.passage', ['title', 'key', 'tempoBpm', 'meter', 'barCount', 'tracks', 'harmony']);
  const title = plainText(input.title, 'passage.title', 160);
  const key = plainText(input.key, 'passage.key', 8);
  if (!/^[A-G](?:#|b)?m?$/.test(key)) invalid('passage.key', 'must be a supported major or minor key name.');
  const tempoBpm = integer(input.tempoBpm, 'passage.tempoBpm', 30, 300);
  const parsedMeter = meter(input.meter, 'passage.meter');
  const meterValue = { numerator: parsedMeter.numerator, denominator: parsedMeter.denominator };
  const barCount = integer(input.barCount, 'passage.barCount', 1, 8);
  if (!Array.isArray(input.tracks) || input.tracks.length < 1 || input.tracks.length > 8) {
    invalid('passage.tracks', 'must contain 1 through 8 pitched voice tracks.');
  }
  const tracks = input.tracks.map((track, index) => normalizedTrack(track, index, {
    ticksPerBar: parsedMeter.ticksPerBar,
    barCount,
    sequenceId
  }));
  if (new Set(tracks.map(track => track.id)).size !== tracks.length) invalid('passage.tracks', 'track IDs must be unique.');
  const eventCount = tracks.reduce((sum, track) => sum + track.events.length, 0);
  if (eventCount > 256) invalid('passage.tracks', 'must contain at most 256 note and rest events.');
  const harmony = normalizedHarmony(input.harmony, {
    ticksPerBar: parsedMeter.ticksPerBar,
    barCount,
    sequenceId
  });
  if (eventCount + harmony.length > 256) invalid('passage', 'must contain at most 256 total timed events.');

  const score = {
    schemaVersion: 1,
    id: stableUuid(`conversation-passage:${sequenceId}`),
    sequenceId,
    title,
    key,
    tempoBpm,
    meter: meterValue,
    barCount,
    tracks,
    harmony,
    abc: { format: ABC_FORMAT, text: '', sha256: '' }
  };
  score.abc.text = renderPassageAbc(score, parsedMeter.ticksPerBar);
  score.abc.sha256 = sha256Hex(score.abc.text);
  score.contentSha256 = passageContentSha256(score);
  return score;
}

function validateRevisionBase(operation, { existingPassage = null, allowedSequenceIds = undefined } = {}) {
  if (operation.type === 'create_passage') {
    if (Object.hasOwn(operation, 'baseContentSha256')) invalid('operation.baseContentSha256', 'is only valid for revise_passage.');
    if (existingPassage != null) invalid('operation.type', 'cannot create a second passage over an existing passage; use revise_passage.');
    return;
  }

  if (typeof operation.baseContentSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(operation.baseContentSha256)) {
    invalid('operation.baseContentSha256', 'must be the current passage content SHA-256 for revise_passage.');
  }
  if (!existingPassage) invalid('existingPassage', 'is required to revise a passage.');
  const current = validateConversationPassage(existingPassage, { allowedSequenceIds });
  const sequenceId = uuid(operation.sequenceId, 'operation.sequenceId');
  if (current.sequenceId !== sequenceId) invalid('existingPassage.sequenceId', 'must match operation.sequenceId.');
  if (current.contentSha256 !== operation.baseContentSha256) {
    invalid('operation.baseContentSha256', 'does not match the current passage revision.', 409, 'stale_conversation_passage');
  }
}

/**
 * Compile model-supplied notes and chord voicings into a bounded, playable ABCJS passage.
 * This is a pure proposal compiler; callers decide whether to retain the result.
 */
export function compileConversationPassage(operation, options = {}) {
  object(options, 'options', ['allowedSequenceIds', 'existingPassage']);
  object(operation, 'operation', ['type', 'sequenceId', 'passage', 'baseContentSha256']);
  validateRevisionBase(operation, options);
  return operationArtifact(operation, options);
}

/** Validate an immutable passage artifact and verify its event IDs, ABC, and content digest. */
export function validateConversationPassage(value, options = {}) {
  object(options, 'options', ['allowedSequenceIds']);
  const { allowedSequenceIds = undefined } = options;
  object(value, 'passage', artifactKeys);
  if (value.schemaVersion !== 1) invalid('passage.schemaVersion', 'must equal 1.');
  if (!Array.isArray(value.tracks) || !Array.isArray(value.harmony)) invalid('passage', 'tracks and harmony must be arrays.');
  const tracks = value.tracks.map((rawTrack, trackIndex) => {
    const path = `passage.tracks[${trackIndex}]`;
    object(rawTrack, path, ['id', 'name', 'role', 'events']);
    if (!Array.isArray(rawTrack.events)) invalid(`${path}.events`, 'must be an array.');
    return {
      id: rawTrack.id,
      name: rawTrack.name,
      role: rawTrack.role,
      events: rawTrack.events.map((rawEvent, eventIndex) => {
        const eventPath = `${path}.events[${eventIndex}]`;
        object(rawEvent, eventPath, ['eventId', 'barOffset', 'start16th', 'duration16ths', 'kind', 'midi']);
        uuid(rawEvent.eventId, `${eventPath}.eventId`);
        const { eventId: _eventId, ...event } = rawEvent;
        return event;
      })
    };
  });
  const harmony = value.harmony.map((rawEvent, eventIndex) => {
    const path = `passage.harmony[${eventIndex}]`;
    object(rawEvent, path, ['eventId', 'barOffset', 'start16th', 'duration16ths', 'symbol', 'voicingMidi']);
    uuid(rawEvent.eventId, `${path}.eventId`);
    const { eventId: _eventId, ...event } = rawEvent;
    return event;
  });
  const operation = {
    type: 'create_passage',
    sequenceId: value.sequenceId,
    passage: {
      title: value.title,
      key: value.key,
      tempoBpm: value.tempoBpm,
      meter: value.meter,
      barCount: value.barCount,
      tracks,
      harmony
    }
  };
  const canonical = operationArtifact(operation, { allowedSequenceIds });
  if (stableJson(canonical) !== stableJson(value)) invalid('passage', 'is not the canonical artifact for its notes, harmony, ABC, and hashes.');
  return canonical;
}

export const conversationPassageAbcFormat = ABC_FORMAT;
