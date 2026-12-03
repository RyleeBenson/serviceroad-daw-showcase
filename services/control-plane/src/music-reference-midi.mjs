import { createHash } from 'node:crypto';
import { createMusicReferenceSnapshot } from './music-reference.mjs';
import { rational } from './music-reference-rational.mjs';

const MAX_TRACKS = 256;
const MAX_EVENTS = 500_000;
const MAX_TRACK_EVENTS = 1_000_000;
const MAX_MIDI_BYTES = 128 * 1024 * 1024;

function invalid(path, message) { throw new TypeError(`${path}: ${message}`); }

function readVlq(bytes, state, end, path) {
  let value = 0;
  for (let count = 0; count < 4; count += 1) {
    if (state.offset >= end) invalid(path, 'contains a truncated variable-length quantity.');
    const byte = bytes[state.offset++];
    value = value * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) return value;
  }
  invalid(path, 'variable-length quantity exceeds four bytes.');
}

function byte(bytes, state, end, path) {
  if (state.offset >= end) invalid(path, 'is truncated.');
  return bytes[state.offset++];
}

function readBytes(bytes, state, end, length, path) {
  if (!Number.isSafeInteger(length) || length < 0 || state.offset + length > end) invalid(path, 'is truncated.');
  const result = bytes.subarray(state.offset, state.offset + length);
  state.offset += length;
  return result;
}

function strictText(bytes, path) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { invalid(path, 'must contain valid UTF-8.'); }
}

function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

function midiKeySignature(data, path) {
  if (data.length !== 2) invalid(path, 'must contain exactly two bytes.');
  const signed = data[0] > 127 ? data[0] - 256 : data[0];
  if (signed < -7 || signed > 7 || data[1] > 1) invalid(path, 'contains an unsupported key signature.');
  return { sharpsFlats: signed, minor: data[1] === 1 };
}

function retainUnprojected(collector, header, trackIndex, eventOrdinal, tick, type, data) {
  const key = `${type}`;
  collector.unprojectedEventCounts[key] = (collector.unprojectedEventCounts[key] || 0) + 1;
  if (collector.unprojectedEvents.length < 50_000) {
    collector.unprojectedEvents.push({
      type,
      sourceTrackIndex: trackIndex,
      tick: String(tick),
      quarterNotePosition: rational(tick, header.ppqn),
      dataByteCount: String(data.length),
      dataSha256: createHash('sha256').update(data).digest('hex'),
      ...(data.length <= 256 ? { dataHex: Buffer.from(data).toString('hex') } : {}),
      sourceLocation: { trackIndex, eventOrdinal, tick }
    });
  }
}

function parseTrack(bytes, start, length, trackIndex, header, collector) {
  const end = start + length;
  const state = { offset: start };
  let tick = 0;
  let runningStatus = null;
  let eventOrdinal = 0;
  let trackEventCount = 0;
  let endOfTrack = false;
  const openNotes = new Map();
  const channelPrograms = new Map();
  const trackInfo = { index: trackIndex, name: null, channelCount: new Set() };
  while (state.offset < end) {
    trackEventCount += 1;
    if (trackEventCount > MAX_TRACK_EVENTS) invalid(`track[${trackIndex}]`, `must not exceed ${MAX_TRACK_EVENTS} source events.`);
    const delta = readVlq(bytes, state, end, `track[${trackIndex}].delta`);
    tick += delta;
    if (!Number.isSafeInteger(tick)) invalid(`track[${trackIndex}]`, 'absolute MIDI tick exceeds the exact integer range.');
    let status = byte(bytes, state, end, `track[${trackIndex}].status`);
    let firstData = null;
    if (status < 0x80) {
      if (runningStatus == null) invalid(`track[${trackIndex}].status`, 'uses running status without a preceding channel event.');
      firstData = status;
      status = runningStatus;
    } else if (status < 0xf0) {
      runningStatus = status;
    } else {
      runningStatus = null;
    }

    if (status === 0xff) {
      const metaType = byte(bytes, state, end, `track[${trackIndex}].metaType`);
      const metaLength = readVlq(bytes, state, end, `track[${trackIndex}].metaLength`);
      const data = readBytes(bytes, state, end, metaLength, `track[${trackIndex}].metaData`);
      const location = { trackIndex, eventOrdinal, tick };
      if (metaType === 0x2f) {
        if (data.length !== 0) invalid(`track[${trackIndex}].endOfTrack`, 'must have an empty payload.');
        endOfTrack = true;
        if (state.offset !== end) invalid(`track[${trackIndex}]`, 'contains bytes after the end-of-track marker.');
      } else if (metaType === 0x03) {
        trackInfo.name = strictText(data, `track[${trackIndex}].name`);
      } else if (metaType === 0x51) {
        if (data.length !== 3) invalid(`track[${trackIndex}].tempo`, 'must contain three bytes.');
        const microsPerQuarter = data.readUIntBE(0, 3);
        if (microsPerQuarter === 0) invalid(`track[${trackIndex}].tempo`, 'must be greater than zero.');
        collector.tempoMap.push({ tick: String(tick), microsecondsPerQuarter: microsPerQuarter, quarterBpm: rational(60_000_000, microsPerQuarter), sourceLocation: location });
      } else if (metaType === 0x58) {
        if (data.length < 4 || data[1] > 7) invalid(`track[${trackIndex}].timeSignature`, 'has an invalid numerator or denominator exponent.');
        const numerator = data[0];
        const denominator = 2 ** data[1];
        if (numerator === 0) invalid(`track[${trackIndex}].timeSignature`, 'numerator must be greater than zero.');
        collector.timeSignatures.push({ tick: String(tick), numerator, denominator, metronomeClickClocks: data[2], thirtySecondsPerQuarter: data[3], sourceLocation: location });
      } else if (metaType === 0x59) {
        collector.keySignatures.push({ tick: String(tick), ...midiKeySignature(data, `track[${trackIndex}].keySignature`), sourceLocation: location });
      } else if (metaType !== 0x2f) {
        retainUnprojected(collector, header, trackIndex, eventOrdinal, tick, `meta_0x${metaType.toString(16).padStart(2, '0')}`, data);
      }
      eventOrdinal += 1;
      if (endOfTrack) break;
      continue;
    }

    if (status === 0xf0 || status === 0xf7) {
      const size = readVlq(bytes, state, end, `track[${trackIndex}].sysexLength`);
      const sysexData = readBytes(bytes, state, end, size, `track[${trackIndex}].sysexData`);
      retainUnprojected(collector, header, trackIndex, eventOrdinal, tick, status === 0xf0 ? 'system_exclusive' : 'system_exclusive_escape', sysexData);
      eventOrdinal += 1;
      continue;
    }
    if (status >= 0xf0) {
      const systemDataBytes = new Map([[0xf1, 1], [0xf2, 2], [0xf3, 1], [0xf6, 0], [0xf8, 0], [0xfa, 0], [0xfb, 0], [0xfc, 0], [0xfe, 0]]).get(status);
      if (systemDataBytes === undefined) invalid(`track[${trackIndex}].event`, `contains unsupported system status 0x${status.toString(16)}.`);
      const systemData = readBytes(bytes, state, end, systemDataBytes, `track[${trackIndex}].systemData`);
      retainUnprojected(collector, header, trackIndex, eventOrdinal, tick, `system_0x${status.toString(16)}`, systemData);
      eventOrdinal += 1;
      continue;
    }

    const command = status & 0xf0;
    const channel = status & 0x0f;
    trackInfo.channelCount.add(channel);
    const dataCount = command === 0xc0 || command === 0xd0 ? 1 : 2;
    const data = firstData === null
      ? Array.from(readBytes(bytes, state, end, dataCount, `track[${trackIndex}].channelData`))
      : [firstData, ...Array.from(readBytes(bytes, state, end, dataCount - 1, `track[${trackIndex}].channelData`))];
    if (data.some(value => value > 127)) invalid(`track[${trackIndex}].channelData`, 'contains a data byte with the high bit set.');
    if (command === 0xc0) {
      channelPrograms.set(channel, data[0]);
      retainUnprojected(collector, header, trackIndex, eventOrdinal, tick, 'program_change', Buffer.from(data));
    }

    const isNoteOn = command === 0x90 && data[1] > 0;
    const isNoteOff = command === 0x80 || (command === 0x90 && data[1] === 0);
    if (isNoteOn || isNoteOff) {
      const pitch = data[0];
      const key = `${channel}:${pitch}`;
      const location = { trackIndex, eventOrdinal, tick };
      if (isNoteOn) {
        const queue = openNotes.get(key) || [];
        queue.push({ startTick: tick, pitch, channel, velocity: data[1], program: channelPrograms.get(channel) ?? null, sourceLocation: location });
        openNotes.set(key, queue);
      } else {
        const queue = openNotes.get(key) || [];
        const open = queue.shift();
        if (!open) collector.warnings.push({ code: 'unmatched_note_off', sourceLocation: location, channel, midi: pitch });
        else {
          collector.events.push({
            kind: 'note',
            sourceTrackIndex: trackIndex,
            sourceChannel: channel,
            sourceProgram: open.program,
            midi: pitch,
            velocity: open.velocity,
            releaseVelocity: command === 0x80 ? data[1] : 0,
            startTick: String(open.startTick),
            durationTicks: String(tick - open.startTick),
            startQuarterNotes: rational(open.startTick, header.ppqn),
            durationQuarterNotes: rational(tick - open.startTick, header.ppqn),
            sourceLocation: open.sourceLocation,
            releaseLocation: location
          });
        }
      }
    } else {
      retainUnprojected(collector, header, trackIndex, eventOrdinal, tick, ({
        0xa0: 'polyphonic_aftertouch', 0xb0: 'control_change', 0xd0: 'channel_pressure', 0xe0: 'pitch_bend'
      })[command] || `channel_0x${command.toString(16)}`, Buffer.from(data));
    }
    eventOrdinal += 1;
    if (collector.events.length > MAX_EVENTS) invalid('events', `must not exceed ${MAX_EVENTS} paired note events.`);
  }
  for (const queue of openNotes.values()) {
    for (const open of queue) collector.warnings.push({ code: 'unmatched_note_on', sourceLocation: open.sourceLocation, channel: open.channel, midi: open.pitch });
  }
  if (!endOfTrack) invalid(`track[${trackIndex}]`, 'is missing its end-of-track marker.');
  trackInfo.channelCount = [...trackInfo.channelCount].sort((a, b) => a - b);
  return trackInfo;
}

function eventGridAlignment(events, ppqn, timeSignature) {
  if (ppqn % 4 !== 0 || !timeSignature) return { status: 'exact_rational_only', reason: 'no compatible sixteenth-note grid and meter are available.' };
  const ticksPerSixteenth = ppqn / 4;
  const sixteenthsPerBarNumerator = timeSignature.numerator * 16;
  if (sixteenthsPerBarNumerator % timeSignature.denominator !== 0) {
    return { status: 'exact_rational_only', reason: 'meter does not resolve to an integer 16th-note bar.' };
  }
  const sixteenthsPerBar = sixteenthsPerBarNumerator / timeSignature.denominator;
  const offGrid = events.find(event => Number(event.startTick) % ticksPerSixteenth !== 0 || Number(event.durationTicks) % ticksPerSixteenth !== 0);
  if (offGrid) return { status: 'exact_rational_only', reason: 'one or more note positions or durations do not land on the sixteenth-note grid.' };
  if (events.some(event => BigInt(event.durationTicks) === 0n)) return { status: 'exact_rational_only', reason: 'one or more source notes have zero duration.' };
  const crossesBar = events.find(event => {
    const start = Number(event.startTick) / ticksPerSixteenth;
    const duration = Number(event.durationTicks) / ticksPerSixteenth;
    return start % sixteenthsPerBar + duration > sixteenthsPerBar;
  });
  return crossesBar
    ? { status: 'exact_rational_only', reason: 'one or more notes cross a bar boundary and require explicit editable-event splitting.' }
    : { status: 'exact_grid_candidate', sixteenthsPerBar };
}

export function parseMusicReferenceMidi(originalBytes) {
  if (!Buffer.isBuffer(originalBytes) && !(originalBytes instanceof Uint8Array)) invalid('originalBytes', 'must be a MIDI byte buffer.');
  const bytes = Buffer.from(originalBytes);
  if (bytes.length > MAX_MIDI_BYTES) invalid('originalBytes', `must not exceed ${MAX_MIDI_BYTES} bytes.`);
  if (bytes.length < 14 || bytes.toString('ascii', 0, 4) !== 'MThd') invalid('MIDI.header', 'must begin with an MThd header.');
  const headerLength = bytes.readUInt32BE(4);
  if (headerLength < 6 || 8 + headerLength > bytes.length) invalid('MIDI.header', 'contains an invalid header length.');
  const format = bytes.readUInt16BE(8);
  const trackCount = bytes.readUInt16BE(10);
  const rawDivision = bytes.readUInt16BE(12);
  if (![0, 1].includes(format)) invalid('MIDI.format', 'only synchronous format-0 and format-1 files are supported.');
  if (!trackCount || trackCount > MAX_TRACKS || (format === 0 && trackCount !== 1)) invalid('MIDI.trackCount', `must be in [1, ${MAX_TRACKS}] and agree with its format.`);
  if (rawDivision & 0x8000) invalid('MIDI.division', 'SMPTE time division is unsupported; PPQN timing is required.');
  if (!rawDivision) invalid('MIDI.division', 'PPQN must be greater than zero.');
  const ppqn = rawDivision;
  let offset = 8 + headerLength;
  const collector = { events: [], tempoMap: [], timeSignatures: [], keySignatures: [], warnings: [], unprojectedEvents: [], unprojectedEventCounts: {} };
  const tracks = [];
  for (let trackIndex = 0; trackIndex < trackCount; trackIndex += 1) {
    if (offset + 8 > bytes.length || bytes.toString('ascii', offset, offset + 4) !== 'MTrk') invalid(`MIDI.track[${trackIndex}]`, 'is missing its MTrk chunk.');
    const length = bytes.readUInt32BE(offset + 4);
    offset += 8;
    if (offset + length > bytes.length) invalid(`MIDI.track[${trackIndex}]`, 'chunk is truncated.');
    tracks.push(parseTrack(bytes, offset, length, trackIndex, { ppqn }, collector));
    offset += length;
  }
  if (offset !== bytes.length) invalid('MIDI', 'contains bytes outside its declared tracks.');
  const sourceHash = sha256(bytes);
  const events = collector.events.map((event, index) => ({
    eventId: `midi-${sourceHash.slice(0, 16)}-e${String(index + 1).padStart(6, '0')}`,
    trackName: tracks[event.sourceTrackIndex]?.name || `Track ${event.sourceTrackIndex + 1}`,
    ...event
  })).sort((left, right) => Number(left.startTick) - Number(right.startTick)
    || left.sourceTrackIndex - right.sourceTrackIndex
    || left.sourceLocation.eventOrdinal - right.sourceLocation.eventOrdinal);
  const sortByTick = (left, right) => Number(left.tick) - Number(right.tick)
    || left.sourceLocation.trackIndex - right.sourceLocation.trackIndex
    || left.sourceLocation.eventOrdinal - right.sourceLocation.eventOrdinal;
  collector.tempoMap.sort(sortByTick);
  collector.timeSignatures.sort(sortByTick);
  collector.keySignatures.sort(sortByTick);
  const initialTimeSignature = collector.timeSignatures.find(item => item.tick === '0') || null;
  const conflictingInitialMeter = new Set(collector.timeSignatures.filter(item => item.tick === '0').map(item => `${item.numerator}/${item.denominator}`)).size > 1;
  const hasMeterChanges = collector.timeSignatures.some(item => item.tick !== '0');
  const hasConflictingTempo = new Set(collector.tempoMap.filter(item => item.tick === '0').map(item => item.microsecondsPerQuarter)).size > 1;
  if (hasConflictingTempo) collector.warnings.push({ code: 'conflicting_initial_tempo', message: 'Multiple tracks declare different tempos at tick zero; all declarations are preserved.' });
  const gridAlignment = conflictingInitialMeter
    ? { status: 'exact_rational_only', reason: 'MIDI tracks declare conflicting meters at tick zero.' }
    : hasMeterChanges
      ? { status: 'exact_rational_only', reason: 'meter changes are retained exactly but require explicit event-to-bar mapping.' }
      : eventGridAlignment(events, ppqn, initialTimeSignature);
  if (collector.unprojectedEvents.length || Object.values(collector.unprojectedEventCounts).some(Boolean)) {
    collector.warnings.push({ code: 'non_note_midi_data_retained_as_reference', message: 'Non-note MIDI events are hash-bound and retained for review; they are not projected into the editable note grid.' });
  }
  return {
    format: 'standard_midi_file',
    parserVersion: 'service-road-midi-reference-v1',
    sha256: sourceHash,
    midiFormat: format,
    ppqn,
    tracks,
    tempoMap: collector.tempoMap,
    timeSignatures: collector.timeSignatures,
    keySignatures: collector.keySignatures,
    events,
    unprojectedEvents: collector.unprojectedEvents,
    unprojectedEventCounts: collector.unprojectedEventCounts,
    importReadiness: collector.warnings.some(item => item.code === 'unmatched_note_on' || item.code === 'unmatched_note_off')
      ? 'reference_only_unmatched_notes'
      : collector.unprojectedEvents.length
        ? gridAlignment.status === 'exact_grid_candidate' ? 'needs_review_source_extras' : 'reference_only_unprojected_events'
        : gridAlignment.status === 'exact_grid_candidate' ? 'review_required_exact_grid_candidate' : 'reference_only_exact_rational',
    warnings: collector.warnings,
    editableGrid: gridAlignment,
    reviewState: 'needs_review',
    claims: { exactRationalTiming: true, transcribedFromAudio: false, humanMusicalReviewRecorded: false }
  };
}

export function importMusicReferenceMidi(originalBytes, options) {
  const bytes = Buffer.from(originalBytes);
  const imported = parseMusicReferenceMidi(bytes);
  return createMusicReferenceSnapshot({
    kind: 'midi',
    source: options?.source,
    originalBytes: bytes,
    selection: options?.selection,
    intendedRole: options?.intendedRole,
    provenance: options?.provenance,
    imported
  });
}
