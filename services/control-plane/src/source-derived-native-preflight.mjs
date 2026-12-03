import { HttpError, stableJson } from './domain.mjs';
import { NATIVE_SCORE_AUTHORING_GUIDANCE } from './native-score-projection.mjs';
import { NATIVE_YUE2_CHORD_PATTERN } from './native-yue2-harmony.mjs';

// This descriptive, server-owned contract is pinned in the first planning
// request. It is not a new canonical schema or evidence of musical acceptance.
const manifest = {
  version: 'source-derived-native-output-v1',
  operation: 'source_derived_native_full_mix_interpretation',
  scope: 'complete_requested_alternative_not_fixed_length_chunks',
  tempo: { events: 1, integerBpm: true, minimumBpm: 30, maximumBpm: 300 },
  actualScoreDurationSeconds: { minimum: 4, maximum: 300 },
  meter: { powerOfTwoDenominatorMaximum: 1024, completeBarsAtMeterChangesAndEnd: true, maximumBars: 16384 },
  encodedTiming: { maximumWholeNoteUnitDenominator: 1024, nonDyadicTimingSupported: false, nonidentityGrooveSupported: false },
  melody: { instrumentalVoices: 1, optionalVocalVoices: 1, selection: 'primary_part_then_first_declared_voice_per_occurrence',
    monophonicNoteAndRestEventsOnly: true, chordMemberExtraction: false, substituteBassLead: false },
  harmony: { symbolPattern: NATIVE_YUE2_CHORD_PATTERN.source, whenPresent: 'unchanged_symbols_cover_complete_timeline_contiguously',
    exactVoicingOrBassMidiEnforced: false, pedalAndFifthOnlySymbolsSupported: false },
  otherAuthoredParts: 'retained_complete_in_editable_score_but_backing_is_generative_direction_not_written_event_execution',
  sourceWaveformConditioning: false, exactAcousticAdherence: false, independentStems: false,
  automaticFallbacks: [],
};

export const SOURCE_DERIVED_NATIVE_PLANNING_INSTRUCTIONS = 'The supplied capabilityManifest describes this alternative\'s current native output route, not a restriction on canonical composition. Preserve the complete owner request, all whole-source observations and the complete rich editable score. Make only genuinely delegated musical choices that fit both that evidence and real native controls; do not force a genre, pulse, duration or eight-second chunking. Changing rhythmic density, phrasing or half-time/double-time may express tempo feel only when faithful to the source and owner direction; never replace an explicit actual BPM-change requirement with those devices. If the requested music needs an unsupported control, retain that exact requirement in the Plan and explain the native-output gap in openChoices. Do not flatten a tempo map, extract chord tones, replace the primary guitar with bass, crop sources, drop voices, fill harmonic gaps or substitute major chords. The route conditions one already-authored monophonic instrumental lead and optional vocal lead plus supported full-coverage chord symbols; other authored parts remain complete but audible backing is generated, not exact execution. Do not claim waveform conditioning, complete-score performance, isolated stems or acoustic adherence; no general full-score ABC or sampled fallback is selected.';

export const SOURCE_DERIVED_NATIVE_AUTHORING_INSTRUCTIONS = `${NATIVE_SCORE_AUTHORING_GUIDANCE} The server-owned capabilityManifest describes the selected output route, not permission to change the retained Plan or its complete source requirements. Native timing admits only a power-of-two grid through L:1/1024 on the selected melodic voices and harmonic spans, and no nonidentity groove warp. Keep all other voices, events and parts in the canonical score; their audible backing is generative direction, not guaranteed execution of written events. Preserve actual BPM-change requirements rather than replacing them with rhythmic density. No general full-score ABC, sampled fallback, cropped source or shortened section is selected. Return only this stage's supplied schema. This stage has no report or openChoices field: retain essential unsupported musical material unchanged and let server admission report the output gap; do not add planning-only fields.`;

/** Historical absence is intentional, including older stage-contract-v2 runs.
 * Never migrate a saved request or a rate-limit successor into this contract. */
export function sourceDerivedNativeCapabilityManifest(retainedPlanning = null, retainedPrior = null) {
  const retained = retainedPlanning ?? retainedPrior;
  if (!retained) return structuredClone(manifest);
  if (!Object.hasOwn(retained.input ?? {}, 'capabilityManifest')) return null;
  if (stableJson(retained.input.capabilityManifest) !== stableJson(manifest)) {
    throw new HttpError(409, 'reinterpretation_stage_unconfirmed', 'The retained native-output contract changed; its original request remains unchanged.');
  }
  return structuredClone(manifest);
}

const read = value => ({ n: BigInt(value.n), d: BigInt(value.d) });
const add = (a, b) => ({ n: a.n * b.d + b.n * a.d, d: a.d * b.d });
const subtract = (a, b) => ({ n: a.n * b.d - b.n * a.d, d: a.d * b.d });
const fail = message => { throw new HttpError(409, 'reinterpretation_native_plan_unsupported', `${message} Your complete request and musical plan remain saved. No musical requirement was changed and no further music-authoring request was sent.`); };

/** Pure early admission of a validated Plan, before expensive palette/units.
 * Deliberately not a language parser or proof of complete native compatibility.
 * Occurrence boundaries and supporting-part timing are not native grid controls.
 * Existing full-score coverage, serializer and provider guards stay authoritative. */
export function assertSourceDerivedNativePlanCompatibility(plan) {
  if (plan.tempoMap.length !== 1) fail('The current audio renderer encodes only one tempo; actual BPM changes are unsupported, not replaced by changes in rhythmic density.');
  const bpm = plan.tempoMap[0].bpm;
  if (!Number.isSafeInteger(bpm) || bpm < 30 || bpm > 300) fail('The current audio renderer requires one integer tempo from 30 through 300 BPM; no tempo was rounded or clamped.');
  const last = plan.occurrences.at(-1), end = add(read(last.startBeat), read(last.durationBeats));
  // Use the score's exact musical extent, not the Plan's tolerance-bearing
  // decimal durationSeconds, just as the downstream composition compiler does.
  const seconds = { n: end.n * 60n, d: end.d * BigInt(bpm) };
  if (seconds.n < 4n * seconds.d || seconds.n > 300n * seconds.d) fail('The current audio renderer admits an actual score duration from 4 through 300 seconds; no source or score was cropped, split or retimed.');
  let bars = 0n;
  for (const [index, meter] of plan.meterMap.entries()) {
    if (meter.denominator > 1024 || (meter.denominator & (meter.denominator - 1)) !== 0) fail('The current audio renderer requires a power-of-two meter denominator through 1024.');
    const start = read(meter.atBeat), stop = index + 1 < plan.meterMap.length ? read(plan.meterMap[index + 1].atBeat) : end;
    const span = subtract(stop, start);
    const count = { n: span.n * BigInt(meter.denominator), d: span.d * BigInt(meter.numerator) * 4n };
    if (count.n % count.d !== 0n) fail('The current audio renderer needs complete bars at every meter change and at the Song ending; partial bars were not padded or cropped.');
    bars += count.n / count.d;
    if (bars > 16384n) fail('The current audio renderer has a 16,384-bar limit; the complete score was not shortened.');
    for (const point of [start, stop]) if (point.n * 256n % point.d !== 0n) fail('The current audio renderer requires meter timing on a power-of-two grid through 1/1024 of a whole note; no timing was rounded.');
  }
}
