import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { SOURCE_TIMING_MAP_VERSION } from './source-timing-map.mjs';
import { parseMusicReferenceAbc } from './music-reference-abc.mjs';
import { validateNativeYue2Abc } from './native-yue2-abc-validation.mjs';
import { NATIVE_YUE2_CHORD_PATTERN } from './native-yue2-harmony.mjs';
import { midiNormalize as q, midiAdd as add, midiSub as sub, midiMul as mul,
  midiDiv as div, midiCmp as cmp } from './composition-timing.mjs';

export const SOURCE_TIMING_CONDITIONING_VERSION = 'source-frames-to-native-adaptive-conditioning-v2';
const GRID_DENOMINATORS = [16, 32, 64, 128, 256, 512, 1024];
const MAX_DIAGNOSTIC_FAILURES = 16;
const VOICES = ['Vocal', 'Ins'];
const LENGTHS = [48, 32, 24, 16, 12, 8, 6, 4, 3, 2, 1];
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const fail = (suffix, message, details) => { throw new HttpError(409, `source_conditioning_${suffix}`, message, details); };
const R = value => {
  if (!value || typeof value !== 'object' || !/^-?\d{1,40}$/.test(String(value.n)) || !/^[1-9]\d{0,39}$/.test(String(value.d))) {
    fail('number_invalid', 'Conditioning needs bounded exact rational timing evidence.');
  }
  return q(BigInt(value.n), BigInt(value.d));
};
const I = value => q(BigInt(value), 1n);
const S = value => ({ n: value.n.toString(), d: value.d.toString() });
const N = value => Number(value.n) / Number(value.d);
const abs = value => q(value.n < 0n ? -value.n : value.n, value.d);
const key = value => `${value.n}/${value.d}`;
const fromParsed = value => R({ n: value.numerator, d: value.denominator });
const round = value => {
  if (value.n < 0n) fail('range_invalid', 'A source-relative conditioning coordinate cannot be negative.');
  const rounded = (2n * value.n + value.d) / (2n * value.d);
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) fail('range_invalid', 'A conditioning coordinate exceeds exact integer storage.');
  return Number(rounded);
};
const pitchToken = midi => {
  const names = ['=C', '^C', '=D', '^D', '=E', '=F', '^F', '=G', '^G', '=A', '^A', '=B'];
  const octave = Math.floor(midi / 12) - 5;
  return names[midi % 12] + (octave >= 0 ? "'".repeat(octave) : ','.repeat(-octave));
};
const noteKey = (voice, pitch, onset, duration) => `${voice}:${pitch}:${key(onset)}:${key(duration)}`;
const pairKey = value => `${value.nativeVoice}:${value.pitch}:${value.startStep}:${value.endStep}`;
const sameSet = (a, b) => stableJson([...a].sort()) === stableJson([...b].sort());
const decimalSeconds = value => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.04 || value > 300) fail('duration_invalid', 'A requested output ceiling must be finite and from 0.04 through 300 seconds.');
  const text = String(value);
  if (!/^\d+(?:\.\d+)?$/.test(text)) fail('duration_invalid', 'The output ceiling must have an exact bounded decimal representation.');
  const [whole, fraction = ''] = text.split('.');
  return q(BigInt(whole + fraction), 10n ** BigInt(fraction.length));
};
function gridFailure(code, message, failures) {
  fail(code, message, { failedEventCount: failures.length, failures: failures.slice(0, MAX_DIAGNOSTIC_FAILURES),
    omittedFailureCount: Math.max(0, failures.length - MAX_DIAGNOSTIC_FAILURES) });
}

function sourceEvidence(map, mapSha256, sourceAbc, targetTempoBpm) {
  if (map?.version !== SOURCE_TIMING_MAP_VERSION || map.schemaVersion !== 1 || !/^[a-f0-9]{64}$/.test(mapSha256 ?? '') || hash(map) !== mapSha256) {
    fail('map_changed', 'Use the exact rebuilt and retained source timing map.');
  }
  for (const name of ['songId', 'referenceId', 'transcriptionRequestId', 'baseRevisionId']) requireUuid(map[name], name);
  for (const name of ['referenceContentHash', 'transcriptionRecordHash', 'transcriptionExtractionHash', 'transcriptionSelectionHash', 'projectionReportSha256', 'sourceAbcSha256']) {
    if (!/^[a-f0-9]{64}$/.test(map[name] ?? '')) fail('identity_missing', 'The source timing map is missing immutable transcription provenance.', { field: name });
  }
  if (typeof sourceAbc !== 'string' || sha256Hex(sourceAbc) !== map.sourceAbcSha256) fail('notation_changed', 'The original transcription text no longer matches this source timing map.');
  if (!Number.isSafeInteger(targetTempoBpm) || targetTempoBpm < 30 || targetTempoBpm > 300 || targetTempoBpm !== map.requestedTempoBpm) {
    fail('tempo_invalid', 'Choose the same explicit integer target tempo, from 30 through 300 BPM, used by the timing map. No tempo is rounded or inferred.');
  }
  const source = map.source;
  requireUuid(source?.assetId, 'sourceAssetId');
  if (!/^[a-f0-9]{64}$/.test(source.sha256 ?? '') || ![source.startSample, source.endSample, source.sampleRateHz].every(Number.isSafeInteger)
    || source.startSample < 0 || source.endSample <= source.startSample || source.sampleRateHz < 1 || source.sampleRateHz > 768000) {
    fail('range_invalid', 'Conditioning requires the exact immutable selected source and decoded frame bounds.');
  }
  const duration = q(BigInt(source.endSample - source.startSample), BigInt(source.sampleRateHz));
  if (cmp(duration, I(1)) < 0 || cmp(duration, I(60)) > 0) fail('extent_unsupported', 'This native contextual conditioning path preserves complete selections from 1 through 60 seconds; it does not crop the source.');
  if (!Array.isArray(map.notes) || !map.notes.length || map.notes.length > 4096 || !Array.isArray(map.padding) || map.padding.length > 16384) {
    fail('evidence_bound', 'A complete bounded source-note and explicit serializer-padding map is required.');
  }
  const validation = validateNativeYue2Abc(sourceAbc);
  if (validation.status !== 'validated') fail('notation_unsupported', validation.reason);
  let parsed;
  try { parsed = parseMusicReferenceAbc(Buffer.from(sourceAbc)); }
  catch (error) { fail('notation_unsupported', `The retained source notation cannot be independently read without dropping information: ${error.message}`); }
  if (parsed.lyricsAnnotations.length || parsed.annotations.some(item => item.kind !== 'chord_symbol' || item.sourceLocation.voice !== 'Vocal')) {
    fail('notation_unsupported', 'Source lyrics, non-chord annotations, or harmony outside Vocal need a separately supported mapping; none are silently omitted.');
  }
  const observed = parsed.tracks.flatMap(track => track.events.flatMap(event => {
    if (event.kind === 'rest') return [];
    if (event.kind !== 'note') fail('polyphony_unsupported', 'Source chord stacks cannot be flattened into native melody conditioning.');
    return [noteKey(track.id, event.midi, fromParsed(event.startQuarterNotes), fromParsed(event.durationQuarterNotes))];
  }));
  const expected = map.notes.map(note => noteKey(note.nativeVoice, note.pitch, R(note.notation?.startQuarter), R(note.notation?.durationQuarters)));
  if (!sameSet(observed, expected)) fail('note_mapping_changed', 'The complete original ABC note, voice, pitch, duration and tie mapping differs from its retained source evidence.');
  return { source, duration, parsed, validation };
}

function mapHarmony(map, parsed, source, toStep, endpoint) {
  if (!parsed.annotations.length) return [];
  if (!Array.isArray(map.nativeClock) || !map.nativeClock.length || map.nativeClock.length > 32768) fail('harmony_clock_missing', 'Retained native clock evidence is required to carry every source harmony symbol.');
  const knots = map.nativeClock.map(knot => ({ at: R(knot.nativeQuarter), frame: knot.sourceFrame }));
  for (let i = 0; i < knots.length; i++) {
    if (!Number.isSafeInteger(knots[i].frame) || knots[i].frame < source.startSample || knots[i].frame > source.endSample
      || knots[i].at.n < 0n || i && (cmp(knots[i - 1].at, knots[i].at) >= 0 || knots[i - 1].frame >= knots[i].frame)) {
      fail('harmony_clock_invalid', 'Harmony needs the retained strictly increasing native clock; no timing is extrapolated.');
    }
  }
  const padding = map.padding.map(item => ({ from: R(item.notationStartQuarter), to: R(item.notationEndQuarter) })).sort((a, b) => cmp(a.from, b.from));
  for (let i = 0; i < padding.length; i++) if (padding[i].from.n < 0n || cmp(padding[i].from, padding[i].to) >= 0
    || i && cmp(padding[i - 1].to, padding[i].from) > 0) fail('padding_invalid', 'Serializer-only padding must be an explicit nonoverlapping notation interval.');
  const output = parsed.annotations.map((annotation, index) => {
    if (!NATIVE_YUE2_CHORD_PATTERN.test(annotation.text)) fail('harmony_unsupported', 'A source harmony symbol is outside the unchanged native vocabulary.');
    const notationQuarter = fromParsed(annotation.startQuarterNotes);
    let nativeQuarter = notationQuarter;
    for (const item of padding) {
      if (cmp(notationQuarter, item.from) > 0 && cmp(notationQuarter, item.to) < 0) fail('harmony_padding_ambiguous', 'A source harmony change lies inside serializer-only silence; its source time is not established.');
      if (cmp(notationQuarter, item.to) >= 0) nativeQuarter = sub(nativeQuarter, sub(item.to, item.from));
    }
    if (cmp(nativeQuarter, knots[0].at) < 0 || cmp(nativeQuarter, knots.at(-1).at) > 0) fail('harmony_outside_clock', 'A source harmony change has no bracketing native timing evidence. It was not extrapolated or omitted.');
    let left = knots[0], right = left;
    for (const knot of knots) { if (cmp(knot.at, nativeQuarter) <= 0) left = knot; if (cmp(knot.at, nativeQuarter) >= 0) { right = knot; break; } }
    const absoluteFrame = cmp(left.at, right.at) === 0 ? I(left.frame)
      : add(I(left.frame), mul(div(sub(nativeQuarter, left.at), sub(right.at, left.at)), I(right.frame - left.frame)));
    const relativeFrame = sub(absoluteFrame, I(source.startSample)), startStep = toStep(relativeFrame);
    const timing = endpoint(relativeFrame, startStep);
    return { sourceHarmonyIndex: index, symbol: annotation.text, nativeVoice: 'Vocal', sourceLocation: clone(annotation.sourceLocation),
      notationQuarter: S(notationQuarter), nativeQuarter: S(nativeQuarter), sourceRelativeFrame: S(relativeFrame), startStep,
      sourceTimeInterpolated: cmp(left.at, nativeQuarter) !== 0 && cmp(right.at, nativeQuarter) !== 0,
      nativeClockBracket: { leftQuarter: S(left.at), rightQuarter: S(right.at) }, ...timing };
  }).sort((a, b) => a.startStep - b.startStep || a.sourceHarmonyIndex - b.sourceHarmonyIndex);
  const collisions = [];
  for (let i = 1; i < output.length; i++) if (output[i - 1].startStep >= output[i].startStep) {
    collisions.push({ kind: 'harmony', sourceHarmonyIndex: output[i].sourceHarmonyIndex, symbol: output[i].symbol,
      nativeVoice: 'Vocal', sourceSeconds: N(R(output[i].sourceSeconds)), startStep: output[i].startStep,
      previousSourceHarmonyIndex: output[i - 1].sourceHarmonyIndex, previousStartStep: output[i - 1].startStep });
  }
  if (collisions.length) gridFailure('harmony_collapsed', 'Distinct source harmony annotations collapse onto one target-grid position. None were merged or discarded.', collisions);
  return output;
}

function voiceGaps(notes, source, totalSteps) {
  const gaps = [], collapsed = [];
  for (const nativeVoice of VOICES) {
    let frame = source.startSample, step = 0, previousSourceNoteId = null;
    const events = notes.filter(note => note.nativeVoice === nativeVoice).sort((a, b) => a.sourceFrames.start - b.sourceFrames.start || a.sourceFrames.end - b.sourceFrames.end);
    for (const event of [...events, { sourceFrames: { start: source.endSample, end: source.endSample }, startStep: totalSteps, endStep: totalSteps }]) {
      if (event.sourceFrames.start < frame || event.startStep < step) fail('overlap_unsupported', 'Overlapping notes in one native voice cannot be merged or shortened to fit this conditioning grid.',
        { nativeVoice, previousSourceNoteId, sourceNoteId: event.sourceNoteId ?? null, sourceFrames: clone(event.sourceFrames) });
      if (event.sourceFrames.start > frame) {
        if (event.startStep <= step) collapsed.push({ kind: 'gap', nativeVoice, previousSourceNoteId, sourceNoteId: event.sourceNoteId ?? null,
          sourceFrames: { start: frame, end: event.sourceFrames.start }, startStep: step, endStep: event.startStep,
          sourceStartSeconds: (frame - source.startSample) / source.sampleRateHz,
          sourceEndSeconds: (event.sourceFrames.start - source.startSample) / source.sampleRateHz });
        gaps.push({ nativeVoice, sourceFrames: { start: frame, end: event.sourceFrames.start }, startStep: step, endStep: event.startStep });
      } else if (event.startStep !== step) fail('gap_changed', 'Adjacent retained source events acquired an unexplained target gap.');
      frame = event.sourceFrames.end; step = event.endStep; previousSourceNoteId = event.sourceNoteId ?? null;
    }
  }
  if (collapsed.length) gridFailure('rest_collapsed', 'A positive retained source gap collapses on this grid. No gap was deleted or replaced by a minimum duration.', collapsed);
  return gaps;
}

function encode(notes, harmony, totalSteps, bpm, unitDenominator) {
  const firstLength = Math.min(unitDenominator, totalSteps), firstMeter = firstLength === unitDenominator ? '4/4' : key(q(BigInt(firstLength), BigInt(unitDenominator)));
  const lines = ['X:1', 'T:', `M:${firstMeter}`, `L:1/${unitDenominator}`, `Q:1/4=${bpm}`,
    'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"', 'V: Ins clef=treble name="Ins Melody" snm="Inst."', 'K:C'];
  const byVoice = Object.fromEntries(VOICES.map(voice => [voice, notes.filter(note => note.nativeVoice === voice).sort((a, b) => a.startStep - b.startStep)]));
  const cursor = { Vocal: 0, Ins: 0 }; let harmonyIndex = 0, segments = 0;
  for (let barStart = 0; barStart < totalSteps; barStart += unitDenominator) {
    const barEnd = Math.min(barStart + unitDenominator, totalSteps);
    for (const nativeVoice of VOICES) {
      lines.push(`V: ${nativeVoice}`);
      if (barStart && barEnd - barStart < unitDenominator) lines.push(`M:${key(q(BigInt(barEnd - barStart), BigInt(unitDenominator)))}`);
      const events = byVoice[nativeVoice], body = []; let at = barStart;
      while (at < barEnd) {
        while (events[cursor[nativeVoice]]?.endStep <= at) cursor[nativeVoice]++;
        const next = events[cursor[nativeVoice]], event = next?.startStep <= at ? next : null;
        let stop = Math.min(barEnd, event ? event.endStep : next?.startStep ?? barEnd);
        if (nativeVoice === 'Vocal') {
          if (harmony[harmonyIndex]?.startStep === at) body.push(`"${harmony[harmonyIndex++].symbol}"`);
          if (harmony[harmonyIndex]) stop = Math.min(stop, harmony[harmonyIndex].startStep);
        }
        if (stop <= at) fail('serialization_invalid', 'An event could not be represented without dropping a conditioning boundary.');
        while (at < stop) {
          const count = LENGTHS.find(length => length <= stop - at), to = at + count;
          body.push(`${event ? pitchToken(event.pitch) : 'z'}${count}${event && to < event.endStep ? '-' : ''}`);
          if (++segments > 65536) fail('evidence_bound', 'The complete conditioning score exceeds the native segment bound. No notes were shortened.');
          at = to;
        }
      }
      lines.push(`${body.join(' ')} |`);
    }
  }
  if (harmonyIndex !== harmony.length) fail('harmony_outside_extent', 'A source harmony annotation falls outside the complete derived selection extent.');
  return `${lines.join('\n')}\n`;
}

/** A separate exact-byte decoder of this serializer's narrow output, in addition
 * to the shared native wire validator. It reads actual M changes, rests and ties;
 * it never removes a header or supplies a differently timed validation view. */
function decode(text) {
  const lines = text.trimEnd().split('\n'), initial = /^(\d+)\/(\d+)$/.exec(lines[2].slice(2));
  const unit = /^L:1\/(\d+)$/.exec(lines[3]), unitDenominator = Number(unit?.[1]);
  if (!initial || !GRID_DENOMINATORS.includes(unitDenominator) || lines[7] !== 'K:C') fail('roundtrip_failed', 'Unexpected derived notation headers.');
  const states = Object.fromEntries(VOICES.map(voice => [voice, { at: 0, meterSteps: Number(initial[1]) * unitDenominator / Number(initial[2]), pending: null }]));
  const notes = [], rests = [], harmony = []; let segmentCount = 0, tiedSegmentCount = 0;
  for (let line = 8; line < lines.length;) {
    const nativeVoice = lines[line++].slice(3), state = states[nativeVoice];
    if (!state) fail('roundtrip_failed', 'Unexpected native voice in the exact derived bytes.');
    if (lines[line]?.startsWith('M:')) {
      const meter = /^M:(\d+)\/(\d+)$/.exec(lines[line++]);
      if (!meter) fail('roundtrip_failed', 'Malformed final derived meter.');
      state.meterSteps = Number(meter[1]) * unitDenominator / Number(meter[2]);
    }
    const body = lines[line++];
    if (!body?.endsWith(' |')) fail('roundtrip_failed', 'A derived voice is missing its complete measure.');
    const pattern = /"([^"\n]*)"|((?:=|\^)[A-G][,']*|z)(\d+)(-?)/y;
    let at = 0, barSteps = 0;
    while (at < body.length - 2) {
      if (/\s/.test(body[at])) { at++; continue; }
      pattern.lastIndex = at; const token = pattern.exec(body);
      if (!token) fail('roundtrip_failed', 'The exact derived bytes contain an unexpected token.');
      at = pattern.lastIndex;
      if (token[1] !== undefined) { harmony.push({ nativeVoice, symbol: token[1], startStep: state.at }); continue; }
      const count = Number(token[3]), startStep = state.at, endStep = startStep + count;
      if (!LENGTHS.includes(count)) fail('roundtrip_failed', 'The exact derived duration is outside the supported vocabulary.');
      segmentCount++; barSteps += count; state.at = endStep;
      if (token[2] === 'z') {
        if (state.pending || token[4]) fail('roundtrip_failed', 'A derived rest interrupts a note tie.');
        const prior = rests.at(-1);
        if (prior?.nativeVoice === nativeVoice && prior.endStep === startStep) prior.endStep = endStep;
        else rests.push({ nativeVoice, startStep, endStep });
      } else {
        const spelling = token[2], natural = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
        const pitch = 60 + natural[spelling[1]] + Number(spelling[0] === '^') + 12 * ((spelling.match(/'/g) ?? []).length - (spelling.match(/,/g) ?? []).length);
        if (state.pending && (state.pending.pitch !== pitch || state.pending.endStep !== startStep)) fail('roundtrip_failed', 'A derived tie changed its exact pitch or time.');
        const event = state.pending ?? { nativeVoice, pitch, startStep, endStep };
        if (state.pending) tiedSegmentCount++;
        event.endStep = endStep;
        if (token[4]) state.pending = event;
        else { notes.push(event); state.pending = null; }
      }
    }
    if (barSteps !== state.meterSteps) fail('roundtrip_failed', 'A derived measure does not fill its actual native meter.');
  }
  if (VOICES.some(voice => states[voice].pending)) fail('roundtrip_failed', 'The derived score ends with an incomplete tie.');
  // Paired voice blocks can separate adjacent rest fragments across barlines.
  const mergedRests = [];
  for (const nativeVoice of VOICES) for (const rest of rests.filter(item => item.nativeVoice === nativeVoice)) {
    const prior = mergedRests.at(-1);
    if (prior?.nativeVoice === nativeVoice && prior.endStep === rest.startStep) prior.endStep = rest.endStep;
    else mergedRests.push({ ...rest });
  }
  return { notes, rests: mergedRests, harmony, voiceExtentSteps: Object.fromEntries(VOICES.map(voice => [voice, states[voice].at])), segmentCount, tiedSegmentCount };
}

/** Explicitly lossy *new-music conditioning*, never source retiming or exact
 * performance. The trusted caller must rebuild map from the same completed
 * transcription, obtain approval of this receipt, and recheck current revision,
 * source, requested output duration and decision before dispatch. A hash proves
 * immutable contents, not authorization. This function performs no IO, provider
 * request, source mutation or generation. */
function buildAtGrid({ map, mapSha256, targetTempoBpm, maximumDurationSeconds }, evidence, unitDenominator) {
  const { source, duration, parsed, validation: originalValidation } = evidence;
  const unitsPerQuarter = unitDenominator / 4;
  const stepSeconds = q(240n, BigInt(targetTempoBpm * unitDenominator)), halfStep = div(stepSeconds, I(2));
  const sourceFrameSeconds = q(1n, BigInt(source.sampleRateHz));
  const toStep = relativeFrames => round(div(mul(relativeFrames, sourceFrameSeconds), stepSeconds));
  const endpoint = (relativeFrames, step) => {
    const sourceSeconds = mul(relativeFrames, sourceFrameSeconds), derivedSeconds = mul(I(step), stepSeconds), residual = sub(derivedSeconds, sourceSeconds);
    if (cmp(abs(residual), halfStep) > 0) fail('residual_exceeded', 'A projected endpoint exceeded the explicit half-grid-step rounding bound.');
    return { sourceSeconds: S(sourceSeconds), derivedSeconds: S(derivedSeconds), residualSeconds: S(residual), residualMilliseconds: N(residual) * 1000 };
  };
  const totalSteps = toStep(I(source.endSample - source.startSample)), derivedDuration = mul(I(totalSteps), stepSeconds);
  if (totalSteps < 1 || cmp(derivedDuration, I(60)) > 0) fail('extent_unsupported', 'The complete derived selection exceeds the current 60-second conditioning limit; it was not cropped.');
  const ids = new Set(), collapsedNotes = [];
  const notes = map.notes.map(note => {
    if (typeof note.sourceNoteId !== 'string' || !note.sourceNoteId || note.sourceNoteId.length > 192 || ids.has(note.sourceNoteId)
      || !VOICES.includes(note.nativeVoice) || !Number.isInteger(note.pitch) || note.pitch < 0 || note.pitch > 127) fail('note_identity_invalid', 'Every selected source note needs one unique unchanged identity, native voice and MIDI pitch.');
    ids.add(note.sourceNoteId);
    const frames = note.sourceFrames;
    if (!frames || ![frames.start, frames.end].every(Number.isSafeInteger) || frames.start < source.startSample || frames.end > source.endSample || frames.end <= frames.start) {
      fail('note_range_invalid', 'A retained source note has no positive selected source-frame interval.');
    }
    const nativeOnset = R(note.native?.estimatedOnsetSeconds), predictedEnd = R(note.native?.predictedEndSeconds);
    if (nativeOnset.n < 0n || cmp(predictedEnd, nativeOnset) <= 0 || !['within_selection', 'right_censored'].includes(note.native?.boundary)
      || (cmp(predictedEnd, duration) > 0) !== (note.native.boundary === 'right_censored')) fail('native_evidence_invalid', 'A note has inconsistent native onset, release or source-boundary evidence.');
    const audibleEnd = cmp(predictedEnd, duration) > 0 ? duration : predictedEnd;
    if (source.startSample + round(mul(nativeOnset, I(source.sampleRateHz))) !== frames.start
      || source.startSample + round(mul(audibleEnd, I(source.sampleRateHz))) !== frames.end) {
      fail('native_evidence_changed', 'The retained source frames do not match the native onset and explicitly source-clipped release estimates. No endpoint was guessed.');
    }
    const startStep = toStep(I(frames.start - source.startSample)), endStep = toStep(I(frames.end - source.startSample));
    if (endStep > totalSteps || startStep < 0) fail('note_outside_selection', 'A projected note lies beyond the selected source extent. This is an inconsistent mapping, not a short-note rounding case.',
      { sourceNoteId: note.sourceNoteId, sourceFrames: clone(frames), startStep, endStep, totalSteps });
    if (endStep <= startStep) collapsedNotes.push({ kind: 'note', sourceNoteId: note.sourceNoteId, nativeVoice: note.nativeVoice,
      pitch: note.pitch, sourceFrames: clone(frames), startStep, endStep,
      sourceStartSeconds: (frames.start - source.startSample) / source.sampleRateHz,
      sourceEndSeconds: (frames.end - source.startSample) / source.sampleRateHz,
      projectedStartSeconds: N(mul(I(startStep), stepSeconds)), projectedEndSeconds: N(mul(I(endStep), stepSeconds)) });
    const onset = endpoint(I(frames.start - source.startSample), startStep), release = endpoint(I(frames.end - source.startSample), endStep);
    return { sourceNoteId: note.sourceNoteId, nativeVoice: note.nativeVoice, pitch: note.pitch, sourceFrames: clone(frames),
      native: clone(note.native), sourceNotation: clone(note.notation), startStep, endStep,
      startQuarter: S(q(BigInt(startStep), BigInt(unitsPerQuarter))), durationQuarters: S(q(BigInt(endStep - startStep), BigInt(unitsPerQuarter))), onset, release,
      nativeOnsetResidualSeconds: S(sub(R(onset.derivedSeconds), nativeOnset)),
      nativeAudibleReleaseResidualSeconds: S(sub(R(release.derivedSeconds), audibleEnd)),
      sourceBoundaryTailSeconds: S(sub(predictedEnd, audibleEnd)),
      quantizationChanged: R(onset.residualSeconds).n !== 0n || R(release.residualSeconds).n !== 0n };
  });
  if (collapsedNotes.length) gridFailure('note_collapsed', 'Positive source-note endpoints round to the same grid position. No note was discarded, enlarged or moved to an invented minimum duration.', collapsedNotes);
  const gaps = voiceGaps(notes, source, totalSteps), harmony = mapHarmony(map, parsed, source, toStep, endpoint);
  const terminalHarmony = harmony.filter(item => item.startStep >= totalSteps);
  if (terminalHarmony.length) gridFailure('harmony_outside_extent', 'A source harmony change rounds to the selection end, leaving no representable following interval.',
    terminalHarmony.map(item => ({ kind: 'harmony', sourceHarmonyIndex: item.sourceHarmonyIndex, symbol: item.symbol,
      nativeVoice: 'Vocal', sourceSeconds: N(R(item.sourceSeconds)), startStep: item.startStep, endStep: totalSteps })));
  if (maximumDurationSeconds !== null) {
    const maximum = decimalSeconds(maximumDurationSeconds), outside = [
      ...notes.filter(note => cmp(R(note.release.derivedSeconds), maximum) > 0).map(note => ({ kind: 'note',
        sourceNoteId: note.sourceNoteId, nativeVoice: note.nativeVoice, pitch: note.pitch, sourceFrames: clone(note.sourceFrames),
        startStep: note.startStep, endStep: note.endStep, sourceStartSeconds: N(R(note.onset.sourceSeconds)),
        sourceEndSeconds: N(R(note.release.sourceSeconds)), projectedStartSeconds: N(R(note.onset.derivedSeconds)), projectedEndSeconds: N(R(note.release.derivedSeconds)) })),
      ...harmony.filter(item => cmp(R(item.derivedSeconds), maximum) > 0).map(item => ({ kind: 'harmony',
        sourceHarmonyIndex: item.sourceHarmonyIndex, symbol: item.symbol, nativeVoice: 'Vocal',
        sourceSeconds: N(R(item.sourceSeconds)), startStep: item.startStep, projectedStartSeconds: N(R(item.derivedSeconds)) }))
    ];
    if (outside.length) gridFailure('output_ceiling_exceeded', 'This grid places a sounding note or harmony change beyond the unchanged requested output ceiling. It was not cropped or extended.', outside);
  }
  const abc = encode(notes, harmony, totalSteps, targetTempoBpm, unitDenominator), abcSha256 = sha256Hex(abc);
  const validation = validateNativeYue2Abc(abc);
  if (validation.status !== 'validated') fail('native_validation_failed', validation.reason);
  const observed = decode(abc);
  const restKey = rest => `${rest.nativeVoice}:${rest.startStep}:${rest.endStep}`;
  const harmonyKey = item => `${item.nativeVoice}:${item.symbol}:${item.startStep}`;
  if (!sameSet(observed.notes.map(pairKey), notes.map(pairKey)) || !sameSet(observed.rests.map(restKey), gaps.map(restKey))
    || !sameSet(observed.harmony.map(harmonyKey), harmony.map(harmonyKey)) || VOICES.some(voice => observed.voiceExtentSteps[voice] !== totalSteps)
    || cmp(R(validation.durationBeats), q(BigInt(totalSteps), BigInt(unitsPerQuarter))) !== 0) {
    fail('roundtrip_failed', 'The exact executable derived bytes failed complete note, rest, tie, harmony or selection-extent verification.');
  }
  const maximumResidual = field => notes.reduce((maximum, note) => {
    const residual = abs(R(note[field].residualSeconds)); return cmp(residual, maximum) > 0 ? residual : maximum;
  }, I(0));
  const maximumHarmonyResidual = harmony.reduce((maximum, item) => {
    const residual = abs(R(item.residualSeconds)); return cmp(residual, maximum) > 0 ? residual : maximum;
  }, I(0));
  const extentDelta = sub(derivedDuration, duration), finalNoteStep = Math.max(...notes.map(note => note.endStep));
  const partialMeter = totalSteps % unitDenominator ? q(BigInt(totalSteps % unitDenominator), BigInt(unitDenominator)) : null;
  const receipt = {
    schemaVersion: 1, version: SOURCE_TIMING_CONDITIONING_VERSION, kind: 'explicit_lossy_target_grid_conditioning',
    provenance: { mapSha256, songId: map.songId, baseRevisionId: map.baseRevisionId, referenceId: map.referenceId,
      referenceContentHash: map.referenceContentHash, transcriptionRequestId: map.transcriptionRequestId,
      transcriptionRecordHash: map.transcriptionRecordHash, transcriptionExtractionHash: map.transcriptionExtractionHash,
      transcriptionSelectionHash: map.transcriptionSelectionHash, projectionReportSha256: map.projectionReportSha256,
      sourceAbcSha256: map.sourceAbcSha256, source: clone(source) },
    abcSha256, targetTempoBpm, originalNotationTempoBpm: originalValidation.initialBpm,
    grid: { unitDenominator, unitsPerQuarter, stepSeconds: S(stepSeconds), rounding: 'absolute_source_relative_endpoints_to_nearest_native_grid_unit_ties_up',
      maximumEndpointResidualSeconds: S(halfStep), maximumNativeEstimateResidualSeconds: S(add(halfStep, div(sourceFrameSeconds, I(2)))),
      selectionPolicy: 'coarsest_valid_documented_native_grid',
      mode: 'absolute_retained_source_frames_no_half_or_double_time_scaling', grouping: 'notation_only_4_4_with_exact_partial_final_measure' },
    summary: { actualGridDenominator: unitDenominator, selectedNoteCount: notes.length, derivedNoteCount: observed.notes.length, changedNoteCount: notes.filter(note => note.quantizationChanged).length,
      abcUtf8Bytes: Buffer.byteLength(abc, 'utf8'),
      sourceHarmonyCount: harmony.length, derivedHarmonyCount: observed.harmony.length, sourceGapCount: gaps.length,
      changedHarmonyCount: harmony.filter(item => R(item.residualSeconds).n !== 0n).length,
      interpolatedHarmonyCount: harmony.filter(item => item.sourceTimeInterpolated).length,
      maxHarmonyResidualSeconds: N(maximumHarmonyResidual), maxHarmonyResidualMilliseconds: N(maximumHarmonyResidual) * 1000,
      maxOnsetResidualSeconds: N(maximumResidual('onset')), maxReleaseResidualSeconds: N(maximumResidual('release')),
      maxOnsetResidualMilliseconds: N(maximumResidual('onset')) * 1000, maxReleaseResidualMilliseconds: N(maximumResidual('release')) * 1000,
      sourceSelectionSeconds: N(duration), derivedExtentSeconds: N(derivedDuration), extentDifferenceSeconds: N(extentDelta),
      tailPaddingDifferenceSeconds: N(extentDelta), serializerAddedSilenceSteps: 0,
      lastDerivedNoteEndSeconds: N(mul(I(finalNoteStep), stepSeconds)),
      lastDerivedHarmonyChangeSeconds: harmony.length ? N(mul(I(harmony.at(-1).startStep), stepSeconds)) : null,
      finalDerivedSilenceSeconds: N(mul(I(totalSteps - finalNoteStep), stepSeconds)),
      originalMeter: clone(parsed.meter), originalKey: parsed.key, derivedPitchSpellingKey: 'C',
      meterGroupingChanged: parsed.meter.numerator !== 4 || parsed.meter.denominator !== 4 || partialMeter !== null,
      finalPartialMeter: partialMeter ? { numerator: Number(partialMeter.n), denominator: Number(partialMeter.d) } : null,
      sourceBoundaryClippedNoteCount: notes.filter(note => note.native.boundary === 'right_censored').length },
    coverage: { allSelectedNotesRetained: true, pitchesAndNativeVoicesUnchanged: true, allSourceHarmonySymbolsRetained: true,
      allPositiveModeledGapsRepresented: true, sourceSelection: clone(source), sourceSelectionDurationSeconds: S(duration),
      derivedSelectionDurationSeconds: S(derivedDuration), selectionEndpointResidualSeconds: S(extentDelta),
      totalGridSteps: totalSteps, voiceExtentSteps: observed.voiceExtentSteps,
      requestedGeneratedOutputDurationChecked: maximumDurationSeconds !== null, maximumDurationSeconds,
      harmonyDurationsInferred: false,
      audioTranscriptionCompletenessVerified: false, meaning: 'Complete retained note and modeled-gap evidence is represented with disclosed endpoint quantization; this is not acoustic transcription coverage or generated-audio adherence.' },
    originalSerializerPadding: clone(map.padding), notes, gaps, harmony,
    validation: { native: validation, exactEmittedBytesRoundTrip: true, everyNoteRestTieHarmonyAndExtentChecked: true,
      serializedSegmentCount: observed.segmentCount, tiedContinuationSegmentCount: observed.tiedSegmentCount,
      sourceNoteMappingVerified: true, outputByteSha256: abcSha256, upstreamHelperExecuted: false },
    losses: [
      `This is a distinct lossy target-grid notation artifact for new accompaniment. Endpoints are rounded to 1/${unitDenominator}-note units, bounded by half a grid step plus at most half a source frame relative to the retained native estimates. No minimum note or gap duration was invented.`,
      'Native transcription timestamps and the original single-tempo ABC are model estimates. Neither is an established acoustic beat grid or calibrated musical truth.',
      'Original serializer-only padding is not a source-audio interval. The new notation is rebuilt from source frames; every genuine modeled gap is retained on the chosen grid and none is silently deleted.',
      'Source-boundary-clipped notes retain their predicted tails in this receipt. Conditioning covers their already evidenced audible selected interval; original native durations and source audio are unchanged.',
      'Explicit MIDI pitches use K:C enharmonic spelling. Bar grouping is notation-only 4/4 with an exact partial last measure; original key spelling, meter and beat accents are not asserted or copied.',
      'Harmony symbols are unchanged; their source times use exact native clock knots or disclosed interpolation. No voicing, duration or harmonic confidence is invented.',
      'The genuine native generator receives symbolic conditioning, not source waveform timing. Generated timing, instrument identity, separation quality and musical fit require audition.'
    ],
    claims: { sourceAudioModified: false, originalAbcModified: false, nativeTimingEvidenceModified: false,
      sourceRecordingRetimed: false, sourceAligned: false, sourceWaveformConsumed: false, exactScoreEnforced: false,
      sampledInstrumentSubstitution: false, generationStarted: false, musicalQualityVerified: false, ownerAccepted: false,
      decisionRequiredBeforeGeneration: true }
  };
  if (Buffer.byteLength(stableJson(receipt), 'utf8') > 6 * 1024 * 1024) fail('evidence_bound', 'The complete immutable conditioning receipt exceeds its bounded storage size; no note evidence was dropped.');
  return { abc, abcSha256, receipt, receiptSha256: hash(receipt) };
}

/** Search the documented native units without changing any musical event to
 * make a grid succeed. Each trial starts from the same immutable source frames;
 * failed projections never become inputs to finer trials. The first complete
 * valid candidate is the coarsest resolution necessary to preserve these events.
 * A source-integrity/overlap failure is not repaired by a resolution change. */
export function buildSourceTimingConditioning({ map, mapSha256, sourceAbc, targetTempoBpm, maximumDurationSeconds = null }) {
  const evidence = sourceEvidence(map, mapSha256, sourceAbc, targetTempoBpm);
  if (maximumDurationSeconds !== null) decimalSeconds(maximumDurationSeconds);
  const attemptedResolutions = [];
  const refinable = new Set(['source_conditioning_note_collapsed', 'source_conditioning_rest_collapsed',
    'source_conditioning_harmony_collapsed', 'source_conditioning_harmony_outside_extent', 'source_conditioning_output_ceiling_exceeded']);
  for (const unitDenominator of GRID_DENOMINATORS) {
    const stepSeconds = q(240n, BigInt(targetTempoBpm * unitDenominator));
    try {
      const built = buildAtGrid({ map, mapSha256, targetTempoBpm, maximumDurationSeconds }, evidence, unitDenominator);
      attemptedResolutions.push({ unitDenominator, status: 'ready', stepSeconds: S(stepSeconds), reasonCode: null, message: null,
        failedEventCount: 0, failures: [], omittedFailureCount: 0 });
      built.receipt.grid.attemptedResolutions = clone(attemptedResolutions);
      built.receipt.grid.documentedUnitDenominators = [...GRID_DENOMINATORS];
      built.receipt.claims.noMinimumDurationExpansion = true;
      built.receipt.claims.noEventsDiscarded = true;
      if (Buffer.byteLength(stableJson(built.receipt), 'utf8') > 6 * 1024 * 1024) fail('evidence_bound', 'The complete adaptive conditioning receipt exceeds its bounded storage size. No diagnostics or note evidence were dropped.');
      built.receiptSha256 = hash(built.receipt);
      return built;
    } catch (error) {
      if (!(error instanceof HttpError) || !refinable.has(error.code)) throw error;
      attemptedResolutions.push({ unitDenominator, status: 'blocked', stepSeconds: S(stepSeconds), reasonCode: error.code,
        message: error.message, failedEventCount: error.details?.failedEventCount ?? 0,
        failures: clone(error.details?.failures ?? []), omittedFailureCount: error.details?.omittedFailureCount ?? 0 });
    }
  }
  const conditioningDiagnostics = { schemaVersion: 1, version: SOURCE_TIMING_CONDITIONING_VERSION, status: 'blocked',
    targetTempoBpm, maximumDurationSeconds, sourceSelection: clone(evidence.source), sourceSelectionSeconds: N(evidence.duration),
    mapSha256, sourceAbcSha256: map.sourceAbcSha256, projectionReportSha256: map.projectionReportSha256,
    selectedNoteCount: map.notes.length, selectionPolicy: 'coarsest_valid_documented_native_grid', attemptedResolutions,
    noEventsDiscarded: true, noMinimumDurationExpansion: true, sourceAudioModified: false, generationStarted: false,
    nextSteps: ['Keep the original recording and its retained transcription unchanged.',
      'Review the listed source-note, gap or harmony timing and the saved output duration before choosing a different interpretation.',
      'This result does not authorize dropping events, extending notes, changing the output limit or starting generation.'] };
  fail('grid_unrepresentable', 'The complete retained timing cannot fit the supported native grids and unchanged output limit. Review the specific events shown; no notes or gaps were discarded or enlarged.', { conditioningDiagnostics });
}
