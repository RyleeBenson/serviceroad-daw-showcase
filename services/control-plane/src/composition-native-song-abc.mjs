import { validateAuthoredVoiceProjections } from './native-score-projection.mjs';
import { validateCompositionV3 } from './composition-v3.mjs';
import { sha256Hex, stableJson } from './domain.mjs';
import { NATIVE_YUE2_CHORD_PATTERN, validateNativeHarmonyChoice } from './native-yue2-harmony.mjs';
import { validateScoreRealizationSnapshot } from './score-realization-snapshot.mjs';

// Full-timeline projection into the documented YuE2 / SheetSage2 dialect.
// https://github.com/multimodal-art-projection/YuE/blob/main/skills/yue2-music/references/abc-editing.md
// This is advisory symbolic conditioning, never an exact audio execution contract.
export const NATIVE_SONG_ABC_VERSION = 'rational-composition-to-native-yue2-abc-v2';
export const NATIVE_SONG_HARMONY_ABC_VERSION = 'rational-composition-to-native-yue2-abc-v3';
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a < 0n ? -a : a || 1n; };
const q = (n, d = 1n) => { n = BigInt(n); d = BigInt(d); const g = gcd(n, d); return { n: n / g, d: d / g }; };
const read = value => q(value.n, value.d);
const add = (a, b) => q(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a, b) => q(a.n * b.d - b.n * a.d, a.d * b.d);
const cmp = (a, b) => a.n * b.d < b.n * a.d ? -1 : a.n * b.d > b.n * a.d ? 1 : 0;
const pub = value => {
  if (value.n > BigInt(Number.MAX_SAFE_INTEGER) || value.d > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Native lineage exceeds exact JSON integer storage; no timing was rounded.');
  return { n: Number(value.n), d: Number(value.d) };
};
const end = event => add(read(event.startBeat), read(event.durationBeats));
const clean = text => String(text).replace(/[\r\n\u0000-\u001f\u007f]/g, ' ');
const pitch = midi => {
  const names = ['=C', '^C', '=D', '^D', '=E', '=F', '^F', '=G', '^G', '=A', '^A', '=B'];
  const octave = Math.floor(midi / 12) - 5;
  return names[midi % 12] + (octave >= 0 ? "'".repeat(octave) : ','.repeat(-octave));
};
const nativeVoiceForPart = part => part.kind === 'vocal' ? 'Vocal' : 'Ins';

/** Selected stable parts remain whole Song parts, including every occurrence.
 * No source data is rewritten, voices flattened, final silence cropped, or
 * source waveform consumed. The original default omits native harmony. An
 * optional explicit canonical selection adds unchanged native chord symbols.
 */
export function renderNativeSongAbc(composition, selectedPartIds, harmonyChoice = undefined) {
  validateCompositionV3(composition);
  return renderNativeTimelineAbc(composition, selectedPartIds, harmonyChoice);
}

/** Exact derived legacy/v3 view. This entry never claims a legacy Song was
 * upgraded, approved, or heard; it reuses the identical native serializer. */
export function renderNativeRealizationAbc(snapshot, selectedPartIds, harmonyChoice = undefined, authoredVoiceProjections = undefined) {
  const timeline = validateScoreRealizationSnapshot(snapshot);
  if (!Array.isArray(selectedPartIds)) throw new Error('Choose explicit native melody part IDs from the saved score.');
  if (timeline.parts.some(part => selectedPartIds.includes(part.id) && part.kind === 'legacy_untyped_percussion')) throw new Error('Legacy pitched drum labels cannot become a native melodic or percussion performance.');
  if (authoredVoiceProjections !== undefined) validateAuthoredVoiceProjections(timeline, selectedPartIds, authoredVoiceProjections);
  return renderNativeTimelineAbc(timeline, selectedPartIds, harmonyChoice, authoredVoiceProjections);
}

function renderNativeTimelineAbc(composition, selectedPartIds, harmonyChoice = undefined, authoredVoiceProjections = undefined) {
  const selection = harmonyChoice === undefined ? null : validateNativeHarmonyChoice(harmonyChoice);
  const harmonyIds = new Set(selection?.eventIds || []);
  const harmony = composition.harmony.filter(event => harmonyIds.has(event.id))
    .sort((a, b) => cmp(read(a.startBeat), read(b.startBeat)) || a.id.localeCompare(b.id));
  if (harmony.length !== harmonyIds.size) throw new Error('A selected harmony event is missing from this exact canonical Song; refresh the selection without guessing replacements.');
  if (selection?.mode === 'canonical') {
    let cursor = q(0);
    for (const event of harmony) {
      if (!NATIVE_YUE2_CHORD_PATTERN.test(event.symbol)) throw new Error(`Harmony ${event.id} (${event.symbol}) is outside the native chord vocabulary; no chord substitute is invented.`);
      if (cmp(read(event.startBeat), cursor) !== 0) throw new Error(`Selected harmony does not cover the complete timeline contiguously at ${event.id}; no chord is implicitly extended, clipped or filled in.`);
      cursor = end(event);
    }
    if (cmp(cursor, read(composition.durationBeats)) !== 0) throw new Error('Selected canonical harmony must cover the whole Song exactly; no final chord is implicitly extended or clipped.');
  }
  if (!Array.isArray(selectedPartIds) || selectedPartIds.length < 1 || selectedPartIds.length > 2
    || new Set(selectedPartIds).size !== selectedPartIds.length) throw new Error('Native conditioning requires one or two distinct selected stable part IDs. This does not limit the canonical Song.');
  const selected = new Set(selectedPartIds);
  const parts = composition.parts.filter(part => selected.has(part.id));
  if (parts.length !== selectedPartIds.length) throw new Error('A selected native conditioning part is missing from the canonical Song.');
  const assignments = parts.map(part => ({ partId: part.id, nativeVoice: nativeVoiceForPart(part) }));
  const byVoice = new Map();
  for (const part of parts) {
    if (part.kind === 'percussion') throw new Error(`Native melody conditioning excludes selected percussion part ${part.id}; it remains in the canonical Song.`);
    const nativeVoice = nativeVoiceForPart(part);
    if (byVoice.has(nativeVoice)) throw new Error(`Selected parts both map to ${nativeVoice}. Select at most one vocal melody and one instrumental melody; instruments are never relabeled as vocals or merged.`);
    const projectedEventIds = authoredVoiceProjections ? new Set(authoredVoiceProjections.find(item => item.partId === part.id).eventIds) : null;
    const events = composition.events.filter(event => event.partId === part.id && (!projectedEventIds || projectedEventIds.has(event.id)))
      .sort((a, b) => cmp(read(a.startBeat), read(b.startBeat)) || a.id.localeCompare(b.id));
    let cursor = q(0);
    for (const event of events) {
      if (!['note', 'rest'].includes(event.kind)) throw new Error(`Native conditioning excludes ${event.kind} in selected part ${part.id}; chords are never flattened.`);
      if (cmp(read(event.startBeat), cursor) < 0) throw new Error(`Selected part ${part.id} contains polyphony; overlapping source voices are never merged.`);
      cursor = end(event);
    }
    if (!events.some(event => event.kind === 'note')) throw new Error(`Selected part ${part.id} has no pitched notes for native conditioning.`);
    byVoice.set(nativeVoice, { part, events });
  }

  const initialBpm = composition.tempoMap[0].bpm;
  if (!Number.isSafeInteger(initialBpm)) throw new Error('Native ABC requires an integer initial BPM; the canonical decimal tempo is retained without rounding.');
  const bars = [];
  for (const [index, meter] of composition.meterMap.entries()) {
    if (meter.denominator > 1024 || (meter.denominator & (meter.denominator - 1)) !== 0) throw new Error('Native meter denominator must be a power of two through 1024.');
    const stop = read(composition.meterMap[index + 1]?.atBeat || composition.durationBeats);
    const length = q(BigInt(meter.numerator) * 4n, meter.denominator);
    for (let at = read(meter.atBeat); cmp(at, stop) < 0;) {
      const to = add(at, length);
      if (cmp(to, stop) > 0) throw new Error('Native conditioning requires complete bars at each meter change and at the Song ending; no partial bar is padded or cropped.');
      bars.push({ start: at, end: to, meter });
      if (bars.length > 16384) throw new Error('Native conditioning exceeds the 16,384-bar application budget; the Song was not shortened.');
      at = to;
    }
  }
  const grid = [...bars.flatMap(bar => [bar.start, bar.end]),
    ...harmony.flatMap(event => [read(event.startBeat), end(event)]),
    ...[...byVoice.values()].flatMap(({ events }) => events.flatMap(event => [read(event.startBeat), end(event)]))];
  let denominator = 32n;
  const units = value => q(value.n * denominator, value.d * 4n);
  while (denominator <= 1024n && grid.some(value => units(value).d !== 1n)) denominator *= 2n;
  if (denominator > 1024n) throw new Error('Selected rational timing is outside the native power-of-two grid through L:1/1024; tuplets or other non-dyadic timing are never rounded. The complete score remains exportable.');

  const firstMeter = composition.meterMap[0];
  const lines = ['X:1', 'T:', `M:${firstMeter.numerator}/${firstMeter.denominator}`, `L:1/${denominator}`, `Q:1/4=${initialBpm}`,
    'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"', 'V: Ins clef=treble name="Ins Melody" snm="Inst."', 'K:C'];
  const lineage = [];
  const indices = { Vocal: 0, Ins: 0 };
  const cursors = { Vocal: 0, Ins: 0 };
  const emittedSections = new Set();
  let harmonyCursor = 0;
  for (const [barIndex, bar] of bars.entries()) {
    for (const occurrence of composition.occurrences.filter(occurrence => cmp(read(occurrence.startBeat), bar.start) === 0)) {
      lines.push(`% ${clean(occurrence.name)} (${occurrence.id})`);
      emittedSections.add(occurrence.id);
    }
    for (const nativeVoice of ['Vocal', 'Ins']) {
      lines.push(`V: ${nativeVoice}`);
      if (barIndex && bars[barIndex - 1].meter !== bar.meter) lines.push(`M:${bar.meter.numerator}/${bar.meter.denominator}`);
      const { part = null, events = [] } = byVoice.get(nativeVoice) || {};
      const body = [];
      let at = bar.start;
      while (cmp(at, bar.end) < 0) {
        while (events[cursors[nativeVoice]] && cmp(end(events[cursors[nativeVoice]]), at) <= 0) cursors[nativeVoice]++;
        const upcoming = events[cursors[nativeVoice]];
        const event = upcoming && cmp(read(upcoming.startBeat), at) <= 0 ? upcoming : null;
        const stop = event ? end(event) : upcoming ? read(upcoming.startBeat) : bar.end;
        let to = cmp(stop, bar.end) < 0 ? stop : bar.end;
        if (nativeVoice === 'Vocal') {
          if (harmony[harmonyCursor] && cmp(read(harmony[harmonyCursor].startBeat), at) === 0) {
            body.push(`"${harmony[harmonyCursor].symbol}"`);
            harmonyCursor++;
          }
          const nextHarmony = harmony[harmonyCursor];
          if (nextHarmony && cmp(read(nextHarmony.startBeat), to) < 0) to = read(nextHarmony.startBeat);
        }
        let remaining = units(sub(to, at)).n;
        while (remaining > 0n) {
          const n = [48n, 32n, 24n, 16n, 12n, 8n, 6n, 4n, 3n, 2n, 1n].find(value => value <= remaining);
          const duration = q(n * 4n, denominator), next = add(at, duration);
          const note = event?.kind === 'note';
          const nextEvent = events[cursors[nativeVoice] + 1];
          const continues = note && (cmp(next, end(event)) < 0 || Boolean(event.tieGroupId && nextEvent?.tieGroupId === event.tieGroupId));
          body.push(`${note ? pitch(event.midi) : 'z'}${n}${continues ? '-' : ''}`);
          // A notation-padding segment may cross a mid-bar section boundary.
          // Do not falsely attribute that whole segment to its starting section.
          const occurrence = event ? null : composition.occurrences.find(value => cmp(read(value.startBeat), at) <= 0 && cmp(end(value), next) >= 0);
          lineage.push({ trackId: nativeVoice, nativeVoice, partId: part?.id ?? null, segmentIndex: indices[nativeVoice]++,
            sourceEventId: event?.id ?? null, sourceVoiceId: event?.voiceId ?? null, occurrenceId: event?.occurrenceId ?? occurrence?.id ?? null,
            startBeat: pub(at), durationBeats: pub(duration), padding: !event });
          if (lineage.length > 65536) throw new Error('Native conditioning exceeds the 65,536-segment application budget; no score material was shortened.');
          remaining -= n; at = next;
        }
      }
      lines.push(`${body.join(' ')} |`);
    }
  }
  const laterTempos = composition.tempoMap.slice(1);
  const harmonyLineage = harmony.map(event => ({ sourceHarmonyId: event.id, occurrenceId: event.occurrenceId,
    nativeVoice: 'Vocal', symbol: event.symbol, startBeat: structuredClone(event.startBeat), durationBeats: structuredClone(event.durationBeats) }));
  return {
    text: `${lines.join('\n')}\n`, lineage, barCount: bars.length, assignments,
    ...(authoredVoiceProjections ? { authoredVoiceProjections: structuredClone(authoredVoiceProjections) } : {}),
    ...(selection ? {
      harmonyLineage,
      harmonySelection: { mode: selection.mode, eventIds: harmony.map(event => event.id),
        selectionSha256: sha256Hex(stableJson({ compositionSha256: sha256Hex(stableJson(composition)), mode: selection.mode, eventIds: harmony.map(event => event.id) })) }
    } : {}),
    nativeCompatibility: {
      dialect: 'source-inspected-native-vocal-ins', supported: true, advisoryOnly: true, exactScoreEnforcement: false,
      upstreamHelperExecuted: false, nativeSerializerExecuted: false, generatedAudioChecked: false,
      unitDenominator: Number(denominator), nativeVoices: ['Vocal', 'Ins'],
      tempo: { initialBpm, encoding: laterTempos.length ? 'initial_only_with_advisory_changes' : 'constant',
        omittedChanges: structuredClone(laterTempos), canonicalDurationSeconds: structuredClone(composition.durationSeconds),
        nativeNominalDurationSeconds: pub(q(read(composition.durationBeats).n * 60n, read(composition.durationBeats).d * BigInt(initialBpm))) },
      harmony: selection ? {
        encoding: selection.mode === 'canonical' ? 'canonical_symbols' : 'explicitly_omitted', selectedEventIds: harmony.map(event => event.id),
        omittedEventIds: composition.harmony.filter(event => !harmonyIds.has(event.id)).map(event => event.id),
        losses: harmony.flatMap(event => ['role', 'bassMidi', 'voicingMidi'].filter(control => event[control] != null).map(control => ({
          sourceHarmonyId: event.id, control, value: structuredClone(event[control]), reason: 'Retained in the canonical Song; the quoted native chord symbol does not encode exact voicing, bass MIDI or role.'
        })))
      } : { encoding: 'omitted_by_selected_parts_contract', omittedEventIds: composition.harmony.map(event => event.id) },
      sectionComments: [...emittedSections], sectionCommentOmissions: composition.occurrences.filter(value => !emittedSections.has(value.id)).map(value => value.id)
    }
  };
}
