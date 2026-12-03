import {midiRational,midiGcd,midiNormalize,midiAdd,midiSub,midiMul,midiDiv,midiCmp,midiFloor,midiBeatNumber,swingBeat} from './composition-timing.mjs';
import { isCompositionV3, validateCompositionV3 } from './composition-v3.mjs';
import { legacyScoreExportSnapshot, legacyUnmappedPercussion } from './composition-legacy-export.mjs';

const PPQN = 960;
const TICKS_PER_16TH = PPQN / 4;
const DRUM_CHANNEL = 9;

function invalid(path, message) {
  throw new TypeError(`${path}: ${message}`);
}

function object(value, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'must be an object.');
  return value;
}

function integer(value, path, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid(path, `must be an integer in [${min}, ${max}].`);
  return value;
}

function vlq(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0x0fffffff) invalid('MIDI delta time', 'exceeds the SMF variable-length quantity limit.');
  let buffer = value & 0x7f;
  const bytes = [];
  while ((value >>= 7) > 0) {
    buffer <<= 8;
    buffer |= ((value & 0x7f) | 0x80);
  }
  while (true) {
    bytes.push(buffer & 0xff);
    if (buffer & 0x80) buffer >>= 8;
    else break;
  }
  return bytes;
}

function chunk(tag, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([Buffer.from(tag, 'ascii'), length, data]);
}

function meta(type, bytes) {
  const payload = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, 'utf8');
  return [0xff, type, ...vlq(payload.length), ...payload];
}

function textMeta(type, value) {
  return meta(type, Buffer.from(value, 'utf8'));
}

function midiTrack(events, endTick = null) {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order || a.serial - b.serial);
  const bytes = [];
  let previousTick = 0;
  for (const event of events) {
    bytes.push(...vlq(event.tick - previousTick), ...event.bytes);
    previousTick = event.tick;
  }
  if (endTick !== null && (!Number.isSafeInteger(endTick) || endTick < previousTick)) invalid('document.composition', 'MIDI track end must preserve the full arranged duration.');
  bytes.push(...vlq(endTick === null ? 0 : endTick - previousTick), 0xff, 0x2f, 0x00);
  return chunk('MTrk', Buffer.from(bytes));
}

function event(tick, order, bytes, serial = 0) { return { tick, order, bytes, serial }; }

function absoluteTick(bar, start16th, ticksPerBar, barCount, path) {
  integer(bar, `${path}.bar`, 1, barCount);
  integer(start16th, `${path}.start16th`, 0, ticksPerBar - 1);
  return ((bar - 1) * ticksPerBar + start16th) * TICKS_PER_16TH;
}

function validateComposition(composition) {
  object(composition, 'composition');
  if (composition.schemaVersion !== 2) invalid('composition.schemaVersion', 'must equal 2.');
  const meter = object(composition.meter, 'composition.meter');
  const numerator = integer(meter.numerator, 'composition.meter.numerator', 1, 32);
  const denominator = integer(meter.denominator, 'composition.meter.denominator', 1, 32);
  if (meter.unit !== 'quarter-note') invalid('composition.meter.unit', 'must equal quarter-note.');
  const ticksPerBar = numerator * 16 / denominator;
  if (!Number.isInteger(ticksPerBar) || composition.score?.ticksPerBar !== ticksPerBar) {
    invalid('composition.score.ticksPerBar', 'must match the meter on the 16th-note grid.');
  }
  const barCount = integer(composition.score.barCount, 'composition.score.barCount', 1, 512);
  if (composition.score.format !== 'service-road-event-grid-v2') invalid('composition.score.format', 'must equal service-road-event-grid-v2.');
  const tracks = composition.score.tracks;
  if (!Array.isArray(tracks) || tracks.length < 1) invalid('composition.score.tracks', 'must contain at least one named part.');
  const trackByPart = new Map();
  for (const [index, raw] of tracks.entries()) {
    const path = `composition.score.tracks[${index}]`;
    object(raw, path);
    if (typeof raw.partId !== 'string' || !raw.partId) invalid(`${path}.partId`, 'must be a non-empty string.');
    if (typeof raw.name !== 'string' || !raw.name.trim()) invalid(`${path}.name`, 'must be a non-empty string.');
    if (trackByPart.has(raw.partId)) invalid(`${path}.partId`, 'must be unique.');
    trackByPart.set(raw.partId, raw);
  }
  const events = composition.score.events;
  if (!Array.isArray(events)) invalid('composition.score.events', 'must be an array.');
  const tempoMap = composition.tempoMap;
  if (!Array.isArray(tempoMap) || tempoMap.length < 1) invalid('composition.tempoMap', 'must contain an initial tempo.');
  let previousBar = 0;
  for (const [index, tempo] of tempoMap.entries()) {
    const path = `composition.tempoMap[${index}]`;
    object(tempo, path);
    integer(tempo.bar, `${path}.bar`, 1, barCount);
    integer(tempo.bpm, `${path}.bpm`, 30, 300);
    if (tempo.bar <= previousBar) invalid(`${path}.bar`, 'must be strictly increasing.');
    previousBar = tempo.bar;
  }
  if (tempoMap[0].bar !== 1) invalid('composition.tempoMap[0].bar', 'must begin at bar 1.');
  return { numerator, denominator, ticksPerBar, barCount, tracks, trackByPart, events, tempoMap };
}


function midiTick(beat, ppqn, path) {
  const scaled = beat.n * BigInt(ppqn);
  if (scaled % beat.d !== 0n) invalid(path, 'cannot be represented exactly by a Standard MIDI File tick division.');
  const ticks = scaled / beat.d;
  if (ticks < 0n || ticks > BigInt(Number.MAX_SAFE_INTEGER)) invalid(path, 'exceeds safe MIDI tick storage.');
  return Number(ticks);
}

function exactPpqn(beats) {
  let ppqn = 1n;
  for (const beat of beats) {
    ppqn = ppqn / midiGcd(ppqn, beat.d) * beat.d;
    if (ppqn > 32767n) invalid('document.composition', 'exact rational timing requires a MIDI PPQN greater than the Standard MIDI File limit of 32767.');
  }
  return Number(ppqn);
}

function namedPercussionMidi(event, path) {
  if (event.hitMidi != null) return event.hitMidi;
  const common = { kick: 36, snare: 38, closed_hat: 42, open_hat: 46, tom: 47, crash: 49, ride: 51 };
  if (Object.hasOwn(common, event.hitName)) return common[event.hitName];
  invalid(path, `percussion sound ${JSON.stringify(event.hitName)} needs an explicit hitMidi for exact MIDI export.`);
}

function hasStrictlySeparatedIntervals(left, right) {
  for (const interval of right.soundingIntervals) {
    let low = 0;
    let high = left.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (left[middle].start < interval.start) low = middle + 1;
      else high = middle;
    }
    const previous = left[low - 1];
    const next = left[low];
    if ((previous && previous.end >= interval.start) || (next && next.start <= interval.end)) return false;
  }
  return true;
}

function insertTrackIntervals(channelIntervals, track) {
  for (const interval of track.soundingIntervals) {
    let low = 0;
    let high = channelIntervals.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (channelIntervals[middle].start < interval.start) low = middle + 1;
      else high = middle;
    }
    channelIntervals.splice(low, 0, interval);
  }
}

function pitchedChannelsByTrack(playableTracks, usedChannels) {
  const pitchedTracks = playableTracks.filter(track => track.part.kind !== 'percussion');
  const assigned = new Map();

  // Preserve the established sequential channel mapping, and therefore its
  // exact MIDI bytes, for compositions that fit without temporal reuse.
  if (pitchedTracks.length <= usedChannels.length) {
    pitchedTracks.forEach((track, index) => assigned.set(track.key, usedChannels[index]));
    return assigned;
  }

  // In larger scores, keep every named MTrk but share a channel only when the
  // lanes never sound together. Track-level names and source-event metadata
  // remain independent even though MIDI channel state is shared. This is safe
  // for the current pitched exporter, which emits no program changes or
  // channel controllers. If channel-wide setup/control events are added, this
  // allocator must account for them before continuing to reuse channels.
  for (const track of pitchedTracks) track.soundingIntervals.sort((left, right) => left.start - right.start || left.end - right.end);
  const stableTracks = pitchedTracks.map(track => ({
    track,
    firstStart: track.soundingIntervals[0]?.start ?? Number.POSITIVE_INFINITY
  })).sort((left, right) => left.firstStart - right.firstStart
    || (left.track.key < right.track.key ? -1 : left.track.key > right.track.key ? 1 : 0));
  const intervalsByChannel = new Map(usedChannels.map(channel => [channel, []]));
  for (const { track } of stableTracks) {
    const channel = usedChannels.find(candidate => hasStrictlySeparatedIntervals(intervalsByChannel.get(candidate), track));
    if (channel === undefined) {
      invalid('document.composition.voices', 'more than 15 pitched lanes require overlapping MIDI channels; temporal channel reuse is safe only when note intervals are strictly separated.');
    }
    assigned.set(track.key, channel);
    insertTrackIntervals(intervalsByChannel.get(channel), track);
  }
  return assigned;
}

// The caller validates the original representation. A legacy timeline is a
// derived export view, never relabelled or persisted as a v3 composition.
function exportTimelineMidi(composition, { legacy = false } = {}) {
  const grooveMap = [...composition.grooveMap].sort((left, right) => midiCmp(midiRational(left.atBeat), midiRational(right.atBeat)));
  const swingEvents = composition.events.map(event => {
    const start = swingBeat(midiRational(event.startBeat), grooveMap);
    const end = swingBeat(midiAdd(midiRational(event.startBeat), midiRational(event.durationBeats)), grooveMap);
    if (midiCmp(end, start) <= 0) invalid(`document.composition.events.${event.id}`, 'swing mapping must preserve positive event duration.');
    return { ...event, midiStart: start, midiEnd: end };
  });
  const tempoEvents = composition.tempoMap.map(item => ({ ...item, midiBeat: swingBeat(midiRational(item.atBeat), grooveMap) }));
  const meterEvents = composition.meterMap.map(item => ({ ...item, midiBeat: swingBeat(midiRational(item.atBeat), grooveMap) }));
  const occurrenceEvents = composition.occurrences.map(item => ({ ...item, midiBeat: swingBeat(midiRational(item.startBeat), grooveMap) }));
  const totalBeat = swingBeat(midiRational(composition.durationBeats), grooveMap);
  const timingValues = [totalBeat, ...tempoEvents.map(item => item.midiBeat), ...meterEvents.map(item => item.midiBeat),
    ...occurrenceEvents.map(item => item.midiBeat), ...swingEvents.flatMap(item => [item.midiStart, item.midiEnd])];
  const ppqn = legacy ? PPQN : exactPpqn(timingValues);
  const conductor = [event(0, 0, textMeta(0x03, `${composition.title} — Conductor`))];
  for (const [index, meter] of meterEvents.entries()) {
    const exponent = Math.log2(meter.denominator);
    if (!Number.isInteger(exponent) || exponent < 0 || exponent > 7) invalid(`document.composition.meterMap[${index}].denominator`, 'cannot be represented by SMF time-signature metadata.');
    conductor.push(event(midiTick(meter.midiBeat, ppqn, `document.composition.meterMap[${index}].atBeat`), 1,
      meta(0x58, Buffer.from([meter.numerator, exponent, 24, 8])), index));
  }
  for (const [index, tempo] of tempoEvents.entries()) {
    const tick = midiTick(tempo.midiBeat, ppqn, `document.composition.tempoMap[${index}].atBeat`);
    const micros = Math.round(60_000_000 / tempo.bpm);
    if (micros < 1 || micros > 0xffffff) invalid(`document.composition.tempoMap[${index}].bpm`, 'cannot be represented by SMF tempo metadata.');
    conductor.push(event(tick, 2, meta(0x51, Buffer.from([micros >>> 16, (micros >>> 8) & 0xff, micros & 0xff])), index));
  }
  for (const [index, occurrence] of occurrenceEvents.entries()) {
    conductor.push(event(midiTick(occurrence.midiBeat, ppqn, `document.composition.occurrences[${index}].startBeat`), 3,
      textMeta(0x06, `${occurrence.name} [${occurrence.id}]`), index));
  }
  for (const harmony of composition.harmony) {
    const start = swingBeat(midiRational(harmony.startBeat), grooveMap);
    const tick = midiTick(start, ppqn, `document.composition.harmony.${harmony.id}.startBeat`);
    conductor.push(event(tick, 4, textMeta(0x01, JSON.stringify({ harmonyId: harmony.id, occurrenceId: harmony.occurrenceId, symbol: harmony.symbol, role: harmony.role, voicingMidi: harmony.voicingMidi ?? null, bassMidi: harmony.bassMidi ?? null,
      ...(legacy ? { startBeat: harmony.startBeat, durationBeats: harmony.durationBeats } : {}) }))));
  }

  const voiceById = new Map(composition.voices.map(voice => [voice.id, voice]));
  const partById = new Map(composition.parts.map(part => [part.id, part]));
  const trackByKey = new Map();
  const laneKeyByVoiceId = new Map();
  const occurrenceLaneOrdinals = new Map();
  for (const voice of composition.voices) {
    const part = partById.get(voice.partId);
    const occurrenceKey = JSON.stringify([voice.occurrenceId, voice.partId, voice.name]);
    const ordinal = occurrenceLaneOrdinals.get(occurrenceKey) ?? 0;
    occurrenceLaneOrdinals.set(occurrenceKey, ordinal + 1);
    const key = JSON.stringify([voice.partId, voice.name, ordinal]);
    laneKeyByVoiceId.set(voice.id, key);
    if (!trackByKey.has(key)) {
      const voiceName = ordinal === 0 ? voice.name : `${voice.name} (voice ${ordinal + 1})`;
      trackByKey.set(key, { key, part, voiceName, events: [], soundingIntervals: [] });
    }
  }
  const collapsed = [];
  const tieGroups = new Map();
  for (const item of swingEvents) {
    if (item.tieGroupId) {
      const list = tieGroups.get(item.tieGroupId) ?? [];
      list.push(item);
      tieGroups.set(item.tieGroupId, list);
    } else collapsed.push({ ...item, sourceEventIds: [item.id] });
  }
  for (const members of tieGroups.values()) {
    members.sort((left, right) => midiCmp(midiRational(left.startBeat), midiRational(right.startBeat)));
    collapsed.push({
      ...members[0],
      midiEnd: members.at(-1).midiEnd,
      sourceEventIds: members.map(item => item.id)
    });
  }

  for (const [index, item] of collapsed.entries()) {
    const voice = voiceById.get(item.voiceId);
    const part = partById.get(item.partId);
    if (!voice || !part) invalid(`document.composition.events[${index}]`, 'references an undeclared voice or part.');
    const track = trackByKey.get(laneKeyByVoiceId.get(voice.id));
    if (!track) invalid(`document.composition.events[${index}]`, 'references a voice without a MIDI lane.');
    const start = midiTick(item.midiStart, ppqn, `document.composition.events[${index}].startBeat`);
    const end = midiTick(item.midiEnd, ppqn, `document.composition.events[${index}].endBeat`);
    if (end <= start) invalid(`document.composition.events[${index}]`, 'must have positive MIDI duration after swing mapping.');
    if (item.kind === 'rest') {
      if (legacy) track.events.push(event(start, 2, textMeta(0x01, JSON.stringify({ eventIds: item.sourceEventIds,
        occurrenceId: item.occurrenceId, kind: 'rest', durationTicks: end - start })), index));
      continue;
    }
    const payload = textMeta(0x01, JSON.stringify({ eventIds: item.sourceEventIds, occurrenceId: item.occurrenceId }));
    if (item.kind === 'percussion') {
      const pitch = namedPercussionMidi(item, `document.composition.events[${index}]`);
      track.events.push(event(start, 2, payload, index), event(start, 3, [0x99, pitch, item.velocity ?? 96], index), event(end, 0, [0x89, pitch, 0], index));
    } else {
      track.soundingIntervals.push({ start, end });
      const pitches = item.kind === 'note' ? [item.midi] : item.pitchesMidi;
      for (const pitch of pitches) {
        track.events.push(event(start, 2, payload, index), event(start, 3, [0x90, pitch, item.velocity ?? (item.kind === 'chord' ? 82 : 96)], index), event(end, 0, [0x80, pitch, 0], index));
      }
    }
  }

  const playableTracks = [...trackByKey.values()];
  const usedChannels = Array.from({ length: 16 }, (_, index) => index).filter(channel => channel !== DRUM_CHANNEL);
  const channelByTrackKey = pitchedChannelsByTrack(playableTracks, usedChannels);
  const totalTick = midiTick(totalBeat, ppqn, 'document.composition.durationBeats');
  const midiTracks = [midiTrack(conductor, totalTick)];
  const usedTrackNames = new Set();
  for (const track of playableTracks) {
    const percussion = track.part.kind === 'percussion';
    const channel = percussion ? DRUM_CHANNEL : channelByTrackKey.get(track.key);
    const baseName = legacy ? track.part.name : `${track.part.name} — ${track.voiceName}`;
    let trackName = baseName;
    let disambiguator = 2;
    while (usedTrackNames.has(trackName)) trackName = `${baseName} (lane ${disambiguator++})`;
    usedTrackNames.add(trackName);
    const output = [event(0, 0, textMeta(0x03, trackName))];
    if (legacy) output.push(event(0, 1, textMeta(0x01, JSON.stringify({ sourceSchemaVersion: 1,
      sourceTrackId: track.part.id, role: track.part.role, instrumentProgram: null,
      performance: 'symbolic_notes_only_no_instrument_timbre_or_dynamics_claim' }))));
    for (const item of track.events) {
      if (item.bytes[0] === 0x90 || item.bytes[0] === 0x80) item.bytes[0] = (item.bytes[0] & 0xf0) | channel;
      output.push(item);
    }
    midiTracks.push(midiTrack(output, totalTick));
  }
  const header = Buffer.alloc(6);
  header.writeUInt16BE(1, 0);
  header.writeUInt16BE(midiTracks.length, 2);
  header.writeUInt16BE(ppqn, 4);
  return Buffer.concat([chunk('MThd', header), ...midiTracks]);
}

/** Export the complete validated written score, without changing its schema. */
export function exportCompositionMidi(composition, document = null) {
  if (isCompositionV3(composition)) {
    validateCompositionV3(composition);
    return exportTimelineMidi(composition);
  }
  if (composition?.schemaVersion === 1) {
    const { timeline } = legacyScoreExportSnapshot(composition, document);
    const percussion = legacyUnmappedPercussion(composition, timeline);
    if (percussion.length) invalid('composition.score', `Legacy percussion has no declared drum-hit mapping: ${percussion.map(part => part.name).join(', ')}. Export the written ABC or resolve explicit percussion mapping before MIDI; no kit sounds were guessed.`);
    const parts = new Map(timeline.parts.map(part => [part.id, part]));
    return exportTimelineMidi({ ...timeline, voices: timeline.voices.map(voice => ({ ...voice, name: parts.get(voice.partId).name })) }, { legacy: true });
  }
  const { numerator, denominator, ticksPerBar, barCount, tracks, trackByPart, events, tempoMap } = validateComposition(composition);
  const conductor = [];
  conductor.push(event(0, 0, textMeta(0x03, `${composition.title || 'Composition'} — Conductor`)));
  const denomExponent = Math.log2(denominator);
  if (!Number.isInteger(denomExponent) || denomExponent < 0 || denomExponent > 7) invalid('composition.meter.denominator', 'cannot be represented by SMF time-signature metadata.');
  conductor.push(event(0, 1, meta(0x58, Buffer.from([numerator, denomExponent, 24, 8]))));
  for (const [index, tempo] of tempoMap.entries()) {
    const tick = (tempo.bar - 1) * ticksPerBar * TICKS_PER_16TH;
    const micros = Math.round(60_000_000 / tempo.bpm);
    if (micros < 1 || micros > 0xffffff) invalid(`composition.tempoMap[${index}].bpm`, 'cannot be represented by SMF tempo metadata.');
    conductor.push(event(tick, 2, meta(0x51, Buffer.from([micros >>> 16, (micros >>> 8) & 0xff, micros & 0xff])), index));
  }
  for (const [index, section] of (composition.sections || []).entries()) {
    object(section, `composition.sections[${index}]`);
    const bar = integer(section.firstBar, `composition.sections[${index}].firstBar`, 1, barCount);
    const name = typeof section.name === 'string' ? section.name : 'Section';
    const identity = typeof section.sectionInstanceId === 'string' ? ` [${section.sectionInstanceId}]` : '';
    conductor.push(event((bar - 1) * ticksPerBar * TICKS_PER_16TH, 3,
      textMeta(0x06, `${name}${identity}`), index));
  }

  const usedChannels = [];
  for (let channel = 0; channel < 16; channel += 1) if (channel !== DRUM_CHANNEL) usedChannels.push(channel);
  const playableTracks = tracks.map((track, index) => ({ track, index }));
  const byPartEvents = new Map(playableTracks.map(({ track }) => [track.partId, []]));
  const eventIds = new Set();
  let serial = 0;
  for (const [index, raw] of events.entries()) {
    const path = `composition.score.events[${index}]`;
    object(raw, path);
    if (!trackByPart.has(raw.partId)) invalid(`${path}.partId`, 'does not identify a declared score track.');
    if (typeof raw.eventId !== 'string' || !raw.eventId) invalid(`${path}.eventId`, 'must be a non-empty source identity.');
    if (eventIds.has(raw.eventId)) invalid(`${path}.eventId`, 'must be unique.');
    eventIds.add(raw.eventId);
    const track = trackByPart.get(raw.partId);
    const start = absoluteTick(raw.bar, raw.start16th, ticksPerBar, barCount, path);
    const duration = integer(raw.duration16ths, `${path}.duration16ths`, 1, ticksPerBar);
    if (raw.start16th + duration > ticksPerBar) invalid(`${path}.duration16ths`, 'extends past its bar.');
    const end = start + duration * TICKS_PER_16TH;
    const output = byPartEvents.get(raw.partId);
    if (raw.kind === 'rest') {
      if (raw.midi !== null || raw.drumName !== null || (raw.voicingMidi != null) || (raw.symbol != null)) invalid(path, 'rests require null pitch, drum, and chord fields.');
      continue;
    }
    if (raw.kind === 'note') {
      if (['drums', 'percussion'].includes(String(track.role).toLowerCase())) invalid(`${path}.kind`, 'drum parts cannot contain pitched notes.');
      if (raw.drumName !== null || raw.voicingMidi != null || raw.symbol != null) invalid(path, 'pitched notes cannot carry drum or chord fields.');
      integer(raw.midi, `${path}.midi`, 24, 96);
      output.push(event(start, 2, textMeta(0x01, JSON.stringify({ eventId: raw.eventId, sectionInstanceId: raw.sectionInstanceId ?? null })), serial++));
      output.push(event(start, 3, [0x90, raw.midi, 96], serial++));
      output.push(event(end, 0, [0x80, raw.midi, 0], serial++));
      continue;
    }
    if (raw.kind === 'drum_hit') {
      if (!['drums', 'percussion'].includes(String(track.role).toLowerCase())) invalid(`${path}.kind`, 'drum hits require a drum or percussion part.');
      integer(raw.midi, `${path}.midi`, 35, 81);
      if (duration !== 1) invalid(`${path}.duration16ths`, 'drum hits must occupy one grid tick.');
      const drumPitches = { kick: [35, 36], snare: [38, 40], closed_hat: [42, 44], open_hat: [46], tom: [41, 43, 45, 47, 48, 50], crash: [49, 57], ride: [51, 53] };
      if (typeof raw.drumName !== 'string' || (!Object.hasOwn(drumPitches, raw.drumName) && raw.drumName !== 'other')) invalid(`${path}.drumName`, 'must identify a supported General MIDI drum sound.');
      if (drumPitches[raw.drumName] && !drumPitches[raw.drumName].includes(raw.midi)) invalid(`${path}.midi`, 'does not match its named General MIDI drum sound.');
      if (raw.voicingMidi != null || raw.symbol != null) invalid(path, 'drum hits cannot carry chord fields.');
      output.push(event(start, 2, textMeta(0x01, JSON.stringify({ eventId: raw.eventId, sectionInstanceId: raw.sectionInstanceId ?? null })), serial++));
      output.push(event(start, 3, [0x99, raw.midi, 96], serial++));
      output.push(event(end, 0, [0x89, raw.midi, 0], serial++));
      continue;
    }
    if (raw.kind === 'chord') {
      if (raw.midi !== null || raw.drumName !== null || !Array.isArray(raw.voicingMidi) || raw.voicingMidi.length < 2) invalid(path, 'chords require null note/drum fields and at least two voicing pitches.');
      const pitches = raw.voicingMidi;
      for (let pitch = 0; pitch < pitches.length; pitch += 1) {
        integer(pitches[pitch], `${path}.voicingMidi[${pitch}]`, 24, 88);
        if (pitch && pitches[pitch] <= pitches[pitch - 1]) invalid(`${path}.voicingMidi`, 'must be unique and ordered low to high.');
      }
      output.push(event(start, 2, textMeta(0x01, JSON.stringify({ eventId: raw.eventId, sectionInstanceId: raw.sectionInstanceId ?? null, symbol: raw.symbol ?? null })), serial++));
      for (const midi of pitches) {
        output.push(event(start, 3, [0x90, midi, 82], serial++));
        output.push(event(end, 0, [0x80, midi, 0], serial++));
      }
      continue;
    }
    invalid(`${path}.kind`, `unsupported event kind ${JSON.stringify(raw.kind)}.`);
  }
  if (playableTracks.length > usedChannels.length) invalid('composition.score.tracks', 'more than 15 named parts cannot be assigned distinct non-percussion MIDI channels.');

  const midiTracks = [midiTrack(conductor)];
  for (const { track, index } of playableTracks) {
    const channel = ['drums', 'percussion'].includes(String(track.role).toLowerCase()) ? DRUM_CHANNEL : usedChannels[index];
    const output = [event(0, 0, textMeta(0x03, track.name))];
    for (const item of byPartEvents.get(track.partId)) {
      if (item.bytes[0] === 0x90 || item.bytes[0] === 0x80) item.bytes[0] = (item.bytes[0] & 0xf0) | channel;
      output.push(item);
    }
    midiTracks.push(midiTrack(output));
  }
  const header = Buffer.alloc(6);
  header.writeUInt16BE(1, 0);
  header.writeUInt16BE(midiTracks.length, 2);
  header.writeUInt16BE(PPQN, 4);
  return Buffer.concat([chunk('MThd', header), ...midiTracks]);
}

export const compositionToMidi = exportCompositionMidi;
