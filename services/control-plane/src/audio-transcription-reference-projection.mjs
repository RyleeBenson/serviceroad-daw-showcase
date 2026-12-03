import { createHash } from 'node:crypto';
import { stableJson } from './domain.mjs';
import { readValidatedAuthorNativeEvidence } from './audio-transcription-author-response.mjs';
import { ABC_REFERENCE_PARSER_VERSION, parseMusicReferenceAbc } from './music-reference-abc.mjs';

export const RETAINED_NATIVE_REFERENCE_PROJECTION_VERSION = 'service-road-retained-native-reference-v1';
const kind = 'retained_native_reference_projection';
const sha = value => createHash('sha256').update(value).digest('hex');
const hash = value => sha(Buffer.from(stableJson(value)));
const clone = value => JSON.parse(JSON.stringify(value));
const fail = message => { throw Object.assign(new Error(message), { code: 'TRANSCRIPTION_REFERENCE_PROJECTION_INVALID' }); };
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
const gcd = (a, b) => b ? gcd(b, a % b) : a;
function quarters(steps) { const n = BigInt(steps), d = 4n, g = gcd(n, d); return `${n / g}/${d / g}`; }
function coordinate(value) { const n = BigInt(value.numerator), d = BigInt(value.denominator), g = gcd(n, d); return `${n / g}/${d / g}`; }
function pitchToken(midi) {
  const names = ['=C', '^C', '=D', '^D', '=E', '=F', '^F', '=G', '^G', '=A', '^A', '=B'];
  const octaves = Math.floor(midi / 12) - 5;
  return names[midi % 12] + (octaves < 0 ? ','.repeat(-octaves) : "'".repeat(octaves));
}

// M:4/4 is a serialization grid, not an inferred meter. No Q: is supplied:
// exact model quarter-note coordinates are NOT a fixed-tempo waveform clock.
function serialize(lanes, horizon) {
  const lines = ['X:1', 'T:Retained native note reference', 'M:4/4', 'L:1/16',
    '% Serialization lanes preserve native notes; they are not additional instruments.',
    '% No source meter or fixed audio tempo is inferred.', ...lanes.map(lane => `V:${lane.notationVoice}`), 'K:none'];
  let totalBytes = 0;
  for (const lane of lanes) {
    let cursor = 0n;
    const tokens = [];
    const emit = token => {
      totalBytes += Buffer.byteLength(token) + 1;
      if (totalBytes > 1000 * 1024) fail('Lossless reference notation exceeds the supported ABC byte bound.');
      tokens.push(token);
    };
    const restUntil = end => {
      while (cursor < end) {
        const remaining = end - cursor;
        if (cursor % 16n === 0n && remaining >= 16n) {
          const bars = remaining / 16n;
          emit(`Z${bars}|`); cursor += bars * 16n;
        } else {
          const room = 16n - cursor % 16n, length = remaining < room ? remaining : room;
          emit(`z${length}`); cursor += length;
          if (cursor % 16n === 0n) emit('|');
        }
      }
    };
    for (const note of lane.notes) {
      restUntil(BigInt(note.globalSubbeat));
      let remaining = BigInt(note.durationSteps);
      while (remaining > 0n) {
        const room = 16n - cursor % 16n, length = remaining < room ? remaining : room;
        remaining -= length;
        emit(`${pitchToken(note.pitch)}${length}${remaining ? '-' : ''}`);
        cursor += length;
        if (cursor % 16n === 0n) emit('|');
      }
    }
    restUntil(horizon);
    lines.push(`V:${lane.notationVoice}`, tokens.join(' '));
  }
  const abc = `${lines.join('\n')}\n`;
  if (Buffer.byteLength(abc) > 1024 * 1024) fail('Lossless reference notation exceeds the supported ABC byte bound.');
  return abc;
}

/** Pure CPU-only projection of already-retained author evidence. It never invokes
 * a provider, edits the original result, or qualifies a transcription as accurate.
 * The caller must independently authorize/verify the attempt and source binding.
 */
export function deriveRetainedAuthorReferenceProjection(retainedResult) {
  if (!retainedResult?.evidence?.rawResponse || !retainedResult.evidence.response || !retainedResult.evidence.preparation || !retainedResult.provider) fail('Original retained result, response, provider and preparation are required.');
  const checked = readValidatedAuthorNativeEvidence(retainedResult.evidence.rawResponse, {
    identity: retainedResult.provider, preparedInput: { receipt: retainedResult.evidence.preparation }
  });
  const { original, native, wholeSource, duration } = checked;
  if (stableJson(retainedResult.evidence.response) !== stableJson(original.evidence.response) ||
      stableJson(retainedResult.outcome) !== stableJson(original.outcome) || retainedResult.rawAbc !== original.rawAbc) fail('Retained result summaries disagree with the original validated response.');
  for (const field of ['schemaVersion', 'protocol', 'notation', 'projectionReport', 'projectionReportSha256', 'projectionReportHashKind', 'applicationImport', 'artifactManifest', 'claims']) {
    if (stableJson(retainedResult.evidence[field]) !== stableJson(original.evidence[field])) fail(`Retained ${field} evidence differs from its validated original response.`);
  }
  if (original.evidence.response.inference.tokenSaturated || native.decoderWarnings) fail('Saturated or decoder-warning native inference cannot become complete reference authority.');
  if (!native.notes.size) fail('No retained pitched native notes are available.');

  const perNote = [...native.notes].map(([selectedId, source]) => {
    const [eventIndex, noteIndex] = selectedId.split(':').map(Number);
    const { event, note } = source;
    const windowIndex = wholeSource ? event.window_index : 0;
    const rawEventIndex = wholeSource ? source.window.raw_decoded.events.findIndex(row => row.subbeat === event.source_subbeat) : null;
    return {
      sourceId: `window-${windowIndex}/event-${eventIndex}/note-${noteIndex}`,
      eventIndex, noteIndex, windowIndex, rawEventIndex,
      pitch: note.pitch, sourceTrack: note.track, nativeVoice: note.track === 0 ? 'Vocal' : 'Ins',
      sourceSubbeat: event.source_subbeat, globalSubbeat: event.global_subbeat, durationSteps: note.duration_steps,
      onsetQuarters: quarters(event.global_subbeat), durationQuarters: quarters(note.duration_steps),
      sourceTiming: { retainedOnsetSeconds: event.time, retainedClippedEndSeconds: note.end_time, windowStartSeconds: event.window_start }
    };
  });
  const lanes = [];
  for (const sourceTrack of [0, 1]) {
    const trackLanes = [];
    const ordered = perNote.filter(note => note.sourceTrack === sourceTrack)
      .sort((a, b) => a.globalSubbeat - b.globalSubbeat || a.eventIndex - b.eventIndex || a.noteIndex - b.noteIndex);
    for (const note of ordered) {
      const onset = BigInt(note.globalSubbeat);
      let lane = trackLanes.find(candidate => candidate.end <= onset);
      if (!lane) {
        lane = { notationVoice: `${note.nativeVoice}_${trackLanes.length + 1}`, sourceTrack,
          nativeVoice: note.nativeVoice, laneIndex: trackLanes.length, end: 0n, notes: [] };
        trackLanes.push(lane); lanes.push(lane);
      }
      note.notationVoice = lane.notationVoice;
      lane.notes.push(note); lane.end = onset + BigInt(note.durationSteps);
    }
  }
  const lastStep = lanes.reduce((end, lane) => lane.end > end ? lane.end : end, 0n);
  const horizon = ((lastStep + 15n) / 16n) * 16n;
  const rawAbc = serialize(lanes, horizon), rawAbcSha256 = sha(Buffer.from(rawAbc));
  const parsed = parseMusicReferenceAbc(Buffer.from(rawAbc));
  const wanted = perNote.map(note => `${note.notationVoice}:${note.pitch}:${note.onsetQuarters}:${note.durationQuarters}`).sort();
  const observed = parsed.tracks.flatMap(track => track.events.flatMap(event => {
    const pitches = event.kind === 'note' ? [event.midi] : event.kind === 'chord_notes' ? event.midiPitches : [];
    return pitches.map(pitch => `${track.id}:${pitch}:${coordinate(event.startQuarterNotes)}:${coordinate(event.durationQuarterNotes)}`);
  })).sort();
  if (stableJson(observed) !== stableJson(wanted)) fail('Generated reference ABC failed independent exact native-note round-trip verification.');
  const artifactManifest = original.evidence.artifactManifest.map(entry => clone(entry)).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const receipt = {
    schemaVersion: 1, kind, projectionVersion: RETAINED_NATIVE_REFERENCE_PROJECTION_VERSION,
    original: {
      resultSha256: hash(retainedResult), rawResponseSha256: retainedResult.evidence.rawResponse.bodySha256,
      responseSha256: hash(original.evidence.response), providerSha256: hash(retainedResult.provider),
      preparationSha256: hash(retainedResult.evidence.preparation), preparedWavSha256: original.evidence.response.preparedWav.sha256,
      artifactManifestSha256: hash(artifactManifest), artifactManifest,
      outcome: clone(original.outcome), notation: clone(original.evidence.notation)
    },
    noteCount: perNote.length, laneCount: lanes.length,
    voices: lanes.map(({ notationVoice, sourceTrack, nativeVoice, laneIndex }) => ({ notationVoice, sourceTrack, nativeVoice, laneIndex })),
    perNote,
    sourceSelectionSeconds: [0, duration],
    notation: { unitLengthWholeNotes: '1/16', serializationMeter: '4/4', tempo: null,
      sourceMeterInferred: false, fixedAudioTempoInferred: false, leadingShiftQuarters: '0/1',
      lastNativeNoteEndQuarters: quarters(lastStep), serializationEndQuarters: quarters(horizon),
      laneTrailingRests: lanes.map(lane => ({ notationVoice: lane.notationVoice, onsetQuarters: quarters(lane.end), durationQuarters: quarters(horizon - lane.end) })) },
    validation: { retainedResponseValidated: true, retainedArtifactHashesValidated: true, nativeWindowLineageValidated: true,
      inferenceComplete: true, tokenSaturated: false, decoderWarnings: false,
      nativeWindowCount: wholeSource ? native.windows.length : 1,
      exactNoteMappingVerified: true, parserVersion: ABC_REFERENCE_PARSER_VERSION, parsedNoteCount: observed.length },
    claims: { sourceTracksPreserved: true, notationVoicesAreSerializationLanes: true,
      sourceAudioTimingReconstructed: false, liveMusicalQualification: false, musicalCompletenessVerified: false,
      waveformConditioning: false, ownerAccepted: false, humanReviewRequired: true },
    abcSha256: rawAbcSha256
  };
  receipt.receiptSha256 = hash(receipt);
  return freeze({ schemaVersion: 1, kind, projectionVersion: RETAINED_NATIVE_REFERENCE_PROJECTION_VERSION,
    rawAbc, rawAbcSha256, receipt,
    uncertainty: { confidence: null, coverage: 'unknown', reviewRequired: true,
      warnings: [...clone(original.uncertainty.warnings), 'lossless_native_note_lane_projection_requires_review', 'notation_grid_is_not_source_audio_clock'],
      timeOrigin: 'The selected audio and its retained timestamps are unchanged. ABC preserves exact native quarter-note coordinates without inferring a fixed audio tempo.' } });
}

/** Deterministically re-prove any saved projection before adoption. */
export function verifyRetainedAuthorReferenceProjection(projection, retainedResult) {
  const expected = deriveRetainedAuthorReferenceProjection(retainedResult);
  if (stableJson(projection) !== stableJson(expected)) fail('Saved reference projection differs from its validated original evidence or versioned deterministic derivation.');
  return expected;
}
