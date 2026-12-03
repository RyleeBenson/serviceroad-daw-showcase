// Exact rational score projection. This is an input qualification policy, not a
// statement about the model's intrinsic musical capacity. No MIDI/tick grid.
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a < 0n ? -a : a || 1n; };
const q = (n, d = 1n) => { n = BigInt(n); d = BigInt(d); const g = gcd(n, d); return { n: n / g, d: d / g }; };
const read = v => q(v.n, v.d);
const add = (a, b) => q(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a, b) => q(a.n * b.d - b.n * a.d, a.d * b.d);
const cmp = (a, b) => a.n * b.d < b.n * a.d ? -1 : a.n * b.d > b.n * a.d ? 1 : 0;
const key = a => `${a.n}/${a.d}`;
const length = a => a.d === 1n ? `${a.n}` : `${a.n}/${a.d}`;
const publicQ = a => {
  if (a.n > BigInt(Number.MAX_SAFE_INTEGER) || a.d > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Exact rational segment lineage exceeds safe JSON integer storage; no timing was rounded.');
  return { n: Number(a.n), d: Number(a.d) };
};
const text = value => String(value).replace(/[\r\n\u0000-\u001f\u007f]/g, ' ');
function pitch(midi) {
  const names = ['=C', '^C', '=D', '^D', '=E', '=F', '^F', '=G', '^G', '=A', '^A', '=B'];
  return names[midi % 12] + (midi >= 72 ? "'".repeat(Math.floor(midi / 12) - 5) : ','.repeat(Math.max(0, 5 - Math.floor(midi / 12))));
}
export function renderRationalCompositionAbc(composition, selectedPartIds) {
  const end = read(composition.durationBeats);
  const boundaries = new Map([[key(q(0)), q(0)], [key(end), end]]);
  const bars = new Set();
  const meters = new Map(composition.meterMap.map(m => [key(read(m.atBeat)), m]));
  const tempos = new Map(composition.tempoMap.map(t => [key(read(t.atBeat)), t]));
  for (const tempo of composition.tempoMap) {
    if (!Number.isInteger(tempo.bpm)) throw new Error('Service Road rational ABC qualification currently requires integer BPM; the canonical decimal tempo is retained without rounding.');
    boundaries.set(key(read(tempo.atBeat)), read(tempo.atBeat));
  }
  for (const [i, meter] of composition.meterMap.entries()) {
    const limit = read(composition.meterMap[i + 1]?.atBeat || composition.durationBeats);
    let at = read(meter.atBeat);
    boundaries.set(key(at), at);
    while (cmp(at, limit) < 0) {
      at = add(at, q(BigInt(meter.numerator) * 4n, meter.denominator));
      if (cmp(at, limit) <= 0) { boundaries.set(key(at), at); bars.add(key(at)); }
      if (boundaries.size > 16384) throw new Error('Service Road rational ABC qualification exceeds 16,384 timeline boundaries; no events were shortened.');
    }
  }
  const orderedBoundaries = [...boundaries.values()].sort(cmp);
  const firstMeter = composition.meterMap[0];
  const lines = ['X:1', `T:${text(composition.title)} - selected rational score`, `M:${firstMeter.numerator}/${firstMeter.denominator}`, 'L:1/4', `Q:1/4=${composition.tempoMap[0].bpm}`, 'K:C'];
  const lineage = [];
  const selectedParts = selectedPartIds.map(id => composition.parts.find(p => p.id === id));
  selectedParts.forEach((part, i) => lines.push(`V:P${i + 1} name="${text(part.name).replace(/["\\]/g, '')}"`));
  selectedParts.forEach((part, partIndex) => {
    if (part.kind === 'percussion') throw new Error(`Service Road ABC qualification excludes percussion part ${part.id}; it remains in the canonical score.`);
    const events = composition.events.filter(e => e.partId === part.id).sort((a, b) => cmp(read(a.startBeat), read(b.startBeat)) || a.id.localeCompare(b.id));
    if (!events.some(e => e.kind === 'note')) throw new Error(`Selected part ${part.id} has no pitched notes for conditioning.`);
    let cursor = q(0);
    const body = [];
    let segmentIndex = 0;
    const emit = (from, to, event, tiedToNext = false) => {
      let at = from;
      const cuts = [...orderedBoundaries.filter(b => cmp(b, from) > 0 && cmp(b, to) < 0), to];
      for (const cut of cuts) {
        const k = key(at);
        if (cmp(at, q(0)) > 0) {
          if (bars.has(k)) body.push('|');
          const meter = meters.get(k); if (meter) body.push(`[M:${meter.numerator}/${meter.denominator}]`);
          const tempo = tempos.get(k); if (tempo) body.push(`[Q:1/4=${tempo.bpm}]`);
        }
        const duration = sub(cut, at);
        const isNote = event?.kind === 'note';
        body.push(`${isNote ? pitch(event.midi) : 'z'}${length(duration)}${isNote && (cmp(cut, to) < 0 || tiedToNext) ? '-' : ''}`);
        lineage.push({ trackId: `P${partIndex + 1}`, partId: part.id, segmentIndex: segmentIndex++, sourceEventId: event?.id || null, sourceVoiceId: event?.voiceId || null, occurrenceId: event?.occurrenceId || null, startBeat: publicQ(at), durationBeats: publicQ(duration), padding: !event });
        if (lineage.length > 65536) throw new Error('Service Road rational ABC qualification exceeds 65,536 notation segments.');
        at = cut;
      }
    };
    for (const [i, event] of events.entries()) {
      if (!['note', 'rest'].includes(event.kind)) throw new Error(`Service Road ABC qualification excludes ${event.kind} in selected part ${part.id}; chords are never flattened.`);
      const start = read(event.startBeat); const stop = add(start, read(event.durationBeats));
      if (cmp(start, cursor) < 0) throw new Error(`Service Road ABC qualification requires a non-overlapping selected part; ${part.id} contains polyphony. Select another part; the rich score remains unchanged.`);
      if (cmp(start, cursor) > 0) emit(cursor, start, null);
      const next = events[i + 1];
      emit(start, stop, event, Boolean(event.tieGroupId && next?.tieGroupId === event.tieGroupId));
      cursor = stop;
    }
    if (cmp(cursor, end) < 0) emit(cursor, end, null);
    lines.push(`[V:P${partIndex + 1}]`, `${body.join(' ')} |]`);
  });
  return { text: `${lines.join('\n')}\n`, lineage, barCount: bars.size };
}
