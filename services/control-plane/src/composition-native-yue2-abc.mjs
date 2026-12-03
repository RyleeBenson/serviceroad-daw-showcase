import { sha256Hex, stableJson } from './domain.mjs';
import { validateCompositionV3 } from './composition-v3.mjs';
import { NATIVE_YUE2_CHORD_PATTERN as CHORD } from './native-yue2-harmony.mjs';

// Preparation only. This module has no renderer, network, persistence or routing dependency.
const fail = (code, message, details = {}) => { throw Object.assign(new Error(message), { projectionCode: code, details }); };
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a < 0n ? -a : a || 1n; };
const q = (n, d = 1n) => { const g = gcd(n, d); return { n: n / g, d: d / g }; };
const read = v => {
  if (!v || !Number.isSafeInteger(v.n) || !Number.isSafeInteger(v.d) || v.n < 0 || v.d <= 0) fail('invalid_range', 'Beats must be nonnegative exact safe-integer fractions.');
  return q(BigInt(v.n), BigInt(v.d));
};
const add = (a, b) => q(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a, b) => q(a.n * b.d - b.n * a.d, a.d * b.d);
const cmp = (a, b) => a.n * b.d < b.n * a.d ? -1 : a.n * b.d > b.n * a.d ? 1 : 0;
const key = a => `${a.n}/${a.d}`;
const pub = a => {
  if (a.n > BigInt(Number.MAX_SAFE_INTEGER) || a.d > BigInt(Number.MAX_SAFE_INTEGER)) fail('lineage_overflow', 'Exact lineage exceeds JSON safe integers.');
  return { n: Number(a.n), d: Number(a.d) };
};
const end = e => add(read(e.startBeat), read(e.durationBeats));
const intersects = (e, a, b) => cmp(read(e.startBeat), b) < 0 && cmp(end(e), a) > 0;
const pitch = midi => {
  const names = ['=C', '^C', '=D', '^D', '=E', '=F', '^F', '=G', '^G', '=A', '^A', '=B'];
  const octave = Math.floor(midi / 12) - 5;
  return names[midi % 12] + (octave >= 0 ? "'".repeat(octave) : ','.repeat(-octave));
};
const uniqueIds = (ids, label) => {
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) fail('invalid_selection', `${label} must be an explicit array of unique IDs.`);
};

/** Exact, bounded projection of one explicitly chosen melody, never a new Song.
 * Input: {composition, planRevisionId, compositionSha256, occurrenceId,
 * range:{startBeat,endBeat}, purpose:'vocal'|'instrumental',
 * melody:{voiceId,eventIds}, harmony:{mode:'canonical'|'none',eventIds,approvalId}}.
 * Range uses absolute quarter-note fractions. Approval IDs are caller evidence references,
 * not proof of authorization; the trusted caller must resolve them before generation.
 */
export function projectNativeYue2Abc(input = {}) {
  const base = {
    format: 'service-road-native-yue2-projection-v1', abc: null, abcSha256: null,
    readiness: { status: 'blocked', productionReady: false, exactScoreEnforcement: false },
    validation: { nativeDialect: 'source-inspected-contract', upstreamHelperExecuted: false, nativeSerializerExecuted: false, generatedAudioChecked: false },
    lineage: [], retained: [], omitted: [], unsupported: []
  };
  try {
    const { composition: c, planRevisionId, compositionSha256, occurrenceId, range, purpose, melody, harmony } = input;
    validateCompositionV3(c);
    if (planRevisionId !== c.sourcePlanRevisionId || compositionSha256 !== sha256Hex(stableJson(c))) fail('stale_source', 'Explicit revision and full composition SHA-256 must match the canonical v3 source.');
    if (!['vocal', 'instrumental'].includes(purpose)) fail('missing_purpose', 'Choose vocal or instrumental purpose explicitly.');
    const occurrence = c.occurrences.find(o => o.id === occurrenceId);
    if (!occurrence) fail('invalid_occurrence', 'Select an exact canonical occurrence.');
    const a = read(range?.startBeat), b = read(range?.endBeat);
    if (cmp(a, b) >= 0 || cmp(a, read(occurrence.startBeat)) < 0 || cmp(b, end(occurrence)) > 0) fail('invalid_range', 'Range must fit wholly within the selected occurrence.');
    base.source = { planRevisionId, compositionSha256, occurrenceId, range: { startBeat: pub(a), endBeat: pub(b) }, purpose, melody: structuredClone(melody), harmony: structuredClone(harmony) };
    const voice = c.voices.find(v => v.id === melody?.voiceId && v.occurrenceId === occurrenceId);
    if (!voice || voice.kind === 'percussion') fail('invalid_voice', 'Select one declared non-percussion melody voice.');
    uniqueIds(melody.eventIds, 'Melody eventIds');
    const events = c.events.filter(e => e.voiceId === voice.id && intersects(e, a, b)).sort((x, y) => cmp(read(x.startBeat), read(y.startBeat)));
    if (stableJson([...melody.eventIds].sort()) !== stableJson(events.map(e => e.id).sort())) fail('incomplete_selection', 'Explicit event IDs must exactly cover this voice in the selected range, including rests.');
    let cursor = a;
    for (const e of events) {
      if (cmp(read(e.startBeat), a) < 0 || cmp(end(e), b) > 0) fail('boundary_crossing', 'Selected boundary crosses an event; no truncation is performed.', { eventId: e.id });
      if (!['note', 'rest'].includes(e.kind)) fail('polyphonic_event', 'Chord stacks and percussion are not flattened into a melody.', { eventId: e.id });
      if (e.tuplet) fail('tuplet', 'Tuplet notation is outside this bounded native projection; no timing is rounded.', { eventId: e.id });
      if (e.tieGroupId) fail('source_tie_group', 'Authored tie groups require a separately qualified mapping; no attacks are guessed.', { eventId: e.id });
      if (cmp(read(e.startBeat), cursor) < 0) fail('overlap', 'Selected melody events overlap; voices are never merged.');
      cursor = end(e);
    }
    if (!events.some(e => e.kind === 'note')) fail('no_melody', 'The selection must contain a pitched melody note.');
    uniqueIds(harmony?.eventIds, 'Harmony eventIds');
    if (!['canonical', 'none'].includes(harmony.mode) || typeof harmony.approvalId !== 'string' || !harmony.approvalId.trim()) fail('unapproved_harmony', 'Identify the explicitly approved canonical harmony selection or approved omission.');
    if (harmony.mode === 'none' && harmony.eventIds.length) fail('invalid_harmony', 'An explicit no-harmony selection must contain no harmony IDs.');
    const chords = harmony.mode === 'canonical' ? harmony.eventIds.map(id => c.harmony.find(h => h.id === id && h.occurrenceId === occurrenceId)) : [];
    if (chords.some(h => !h)) fail('invalid_harmony', 'Harmony IDs must resolve in the selected occurrence.');
    chords.sort((x, y) => cmp(read(x.startBeat), read(y.startBeat)));
    cursor = a;
    for (const h of chords) {
      if (!CHORD.test(h.symbol)) fail('unsupported_harmony', 'Harmony symbol is outside the native vocabulary; no replacement is invented.', { eventId: h.id, symbol: h.symbol });
      if (cmp(read(h.startBeat), cursor) !== 0 || cmp(end(h), b) > 0) fail('harmony_coverage', 'Approved harmony must cover the exact range contiguously; no chord is extended or clipped.');
      cursor = end(h);
    }
    if (harmony.mode === 'canonical' && (!chords.length || cmp(cursor, b) !== 0)) fail('harmony_coverage', 'Approved harmony must cover the entire range exactly.');
    const active = map => map.filter(m => cmp(read(m.atBeat), a) <= 0).at(-1);
    const meter = active(c.meterMap), tempo = active(c.tempoMap);
    if ([c.meterMap, c.tempoMap].some(map => map.some(m => cmp(read(m.atBeat), a) > 0 && cmp(read(m.atBeat), b) < 0))) fail('timeline_change', 'Meter/tempo changes within a selection need a later native mapping.');
    if (!Number.isSafeInteger(tempo.bpm) || tempo.bpm <= 0) fail('tempo', 'Native tempo must be a positive integer; no rounding is performed.');
    if (meter.denominator > 1024 || (meter.denominator & (meter.denominator - 1)) !== 0) fail('meter', 'Native meter denominator must be a power of two through 1024.');
    const bar = q(BigInt(meter.numerator) * 4n, BigInt(meter.denominator));
    const exactBars = value => { const ratio = q(value.n * bar.d, value.d * bar.n); return ratio.d === 1n ? ratio.n : null; };
    const count = exactBars(sub(b, a));
    if (exactBars(sub(a, read(meter.atBeat))) === null || count === null || count < 1n || count > 4n) fail('bar_range', 'This bounded helper requires 1–4 complete meter-aligned bars; no padding or cropping of the requested range.');
    const boundaries = new Map([[key(a), a], [key(b), b]]);
    for (const e of [...events, ...chords]) for (const t of [read(e.startBeat), end(e)]) boundaries.set(key(t), t);
    for (let t = a; cmp(t, b) < 0; t = add(t, bar)) boundaries.set(key(t), t);
    const cuts = [...boundaries.values()].sort(cmp);
    let denominator = 32n;
    const units = t => q(t.n * denominator, t.d * 4n);
    while (denominator <= 1024n && cuts.some(t => units(sub(t, a)).d !== 1n)) denominator *= 2n;
    if (denominator > 1024n) fail('rhythmic_grid', 'Selected rational timing cannot be represented by the native power-of-two grid through L:1/1024.');
    const selectedIds = new Set(events.map(e => e.id)), chordIds = new Set(chords.map(h => h.id));
    const target = purpose === 'vocal' ? 'Vocal' : 'Ins';
    const bodies = { Vocal: [], Ins: [] };
    for (const nativeVoice of ['Vocal', 'Ins']) {
      for (let i = 0; i < cuts.length - 1; i++) {
        const from = cuts[i], to = cuts[i + 1];
        const e = nativeVoice === target ? events.find(e => cmp(read(e.startBeat), from) <= 0 && cmp(end(e), from) > 0) : null;
        const h = nativeVoice === 'Vocal' ? chords.find(h => cmp(read(h.startBeat), from) === 0) : null;
        if (h) bodies[nativeVoice].push(`"${h.symbol}"`);
        let remaining = units(sub(to, from)).n, at = from;
        while (remaining > 0n) {
          const n = [48n, 32n, 24n, 16n, 12n, 8n, 6n, 4n, 3n, 2n, 1n].find(n => n <= remaining);
          const duration = q(n * 4n, denominator), next = add(at, duration);
          const note = e?.kind === 'note';
          bodies[nativeVoice].push(`${note ? pitch(e.midi) : 'z'}${n}${note && cmp(next, end(e)) < 0 ? '-' : ''}`);
          base.lineage.push({ nativeVoice, sourceEventId: e?.id ?? null, sourceVoiceId: e?.voiceId ?? null, occurrenceId, startBeat: pub(at), relativeStartBeat: pub(sub(at, a)), durationBeats: pub(duration), padding: !e });
          remaining -= n; at = next;
          if (base.lineage.length > 16384) fail('segment_limit', 'Projection exceeds the bounded 16,384-segment budget.');
        }
        if (exactBars(sub(to, a)) !== null) bodies[nativeVoice].push('|');
      }
    }
    const lines = ['X:1', 'T:', `M:${meter.numerator}/${meter.denominator}`, `L:1/${denominator}`, `Q:1/4=${tempo.bpm}`, 'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"', 'V: Ins clef=treble name="Ins Melody" snm="Inst."', 'K:C', 'V: Vocal', bodies.Vocal.join(' '), 'V: Ins', bodies.Ins.join(' ')];
    base.abc = `${lines.join('\n')}\n`; base.abcSha256 = sha256Hex(base.abc);
    base.harmonyLineage = chords.map(h => ({ sourceHarmonyId: h.id, occurrenceId, nativeVoice: 'Vocal', symbol: h.symbol, startBeat: structuredClone(h.startBeat), relativeStartBeat: pub(sub(read(h.startBeat), a)), durationBeats: structuredClone(h.durationBeats) }));
    base.retained = [
      ...events.map(e => ({ sourceEventId: e.id, controls: ['midi', 'startBeat', 'durationBeats', 'kind'].filter(k => k in e), targetVoice: target })),
      ...chords.map(h => ({ sourceHarmonyId: h.id, controls: ['symbol', 'startBeat', 'durationBeats'], nativeVoice: 'Vocal' })),
      { controls: ['selected meter', 'selected integer tempo', 'exact selected range'] }
    ];
    base.omitted = [
      ...c.events.filter(e => !selectedIds.has(e.id)).map(e => ({ sourceEventId: e.id, reason: intersects(e, a, b) ? 'unselected voice; retained in canonical Song' : 'outside selected range; retained in canonical Song' })),
      ...c.harmony.filter(h => !chordIds.has(h.id)).map(h => ({ sourceHarmonyId: h.id, reason: 'not in explicitly approved native harmony selection' })),
      ...events.flatMap(e => ['velocity', 'motifId'].filter(k => e[k] != null).map(k => ({ sourceEventId: e.id, control: k, value: structuredClone(e[k]), reason: 'sidecar only; not transmitted as native notation' }))),
      ...chords.flatMap(h => ['role', 'bassMidi', 'voicingMidi'].filter(k => h[k] != null).map(k => ({ sourceHarmonyId: h.id, control: k, value: structuredClone(h[k]), reason: 'not encoded by the quoted chord symbol' }))),
      ...['title', 'parts', 'voices', 'occurrences', 'lyrics', 'grooveMap', 'motifPlacements', 'transitions', 'ending', 'rehearsal'].filter(k => c[k] != null).map(k => ({ control: k, reason: 'canonical source only; not a native ABC control', sourcePath: k }))
    ];
    base.unsupported = [{ code: 'audio_adherence', message: 'Native symbolic representation is not exact generated-score enforcement or waveform preservation.' }, { code: 'source_spelling', message: 'Canonical MIDI pitches are written with explicit accidentals in K:C; original enharmonic spelling/key intent is not inferred.' }];
    base.readiness.status = 'prepared_with_losses';
    base.readiness.reason = 'Bounded native candidate only; review omissions, qualify current renderer, and verify generated sound before connecting production.';
    base.selectionSha256 = sha256Hex(stableJson(base.source));
    return base;
  } catch (error) {
    base.abc = null; base.abcSha256 = null; base.lineage = []; base.retained = [];
    base.unsupported.push({ code: error.projectionCode ?? 'invalid_canonical_source', message: error.message, ...(error.details ?? {}) });
    base.readiness.reason = error.message;
    return base;
  }
}
