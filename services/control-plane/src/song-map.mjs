/** Planning step 1: the song map read straight off a SheetSage2 ABC score.
 * Pure and deterministic; no model call. Tempo, meter, key and sections come
 * from the score's headers and `% section` markers, bars and chords from the
 * first voice. Missing facts stay null rather than guessed. */

const header = (abc, field) => abc.match(new RegExp(`^${field}:\\s*(.*)$`, 'm'))?.[1].trim() || null;

function tempoBpm(abc) {
  const value = header(abc, 'Q');
  const bpm = Number(value?.match(/=\s*(\d+(?:\.\d+)?)/)?.[1] ?? value?.match(/^(\d+)$/)?.[1]);
  return Number.isFinite(bpm) && bpm >= 30 && bpm <= 300 ? Math.round(bpm) : null;
}

function meter(abc) {
  const value = header(abc, 'M');
  if (value === 'C') return '4/4';
  if (value === 'C|') return '2/2';
  return /^\d+\/\d+$/.test(value ?? '') ? value : null;
}

function key(abc) {
  const value = header(abc, 'K')?.split(/\s+/)[0];
  return value && /^[A-G][#b]?(?:m|min|maj|dor|phr|lyd|mix|loc|aeo|ion)?$/i.test(value) ? value : null;
}

/** Bars in one voice's music line: each `|` closes a bar, `Zn` is an n-bar rest. */
function barsIn(line) {
  const bars = [];
  for (const raw of line.split('|').slice(0, -1)) {
    const multi = raw.trim().match(/^Z(\d*)$/);
    const chord = raw.match(/"([^"]+)"/)?.[1] ?? null;
    const count = multi ? Number(multi[1] || 1) : 1;
    for (let i = 0; i < count; i++) bars.push(chord);
  }
  return bars;
}

export function songMapFromAbc(abc) {
  if (typeof abc !== 'string' || !abc.trim()) throw new TypeError('A non-empty ABC score is required.');
  const lines = abc.split(/\r?\n/);
  const firstVoice = lines.find(line => /^V:/.test(line))?.match(/^V:\s*(\S+)/)?.[1] ?? null;
  const sections = [];
  let voice = null, current = null;
  const open = name => { current = { name, bars: 0, chords: [] }; sections.push(current); };
  for (const line of lines) {
    const marker = line.match(/^%\s*(\S.*)$/);
    if (marker) { open(marker[1].trim()); continue; }
    const voiceLine = line.match(/^V:\s*(\S+)\s*$/);
    if (voiceLine) { voice = voiceLine[1]; continue; }
    if (/^[A-Za-z]:/.test(line) || !line.includes('|')) continue;
    if (firstVoice && voice !== firstVoice) continue;
    if (!current) open('Section 1');
    for (const chord of barsIn(line)) {
      current.bars += 1;
      if (chord && current.chords.at(-1) !== chord) current.chords.push(chord);
    }
  }
  let startBar = 1;
  const placed = sections.filter(section => section.bars > 0).map(section => {
    const item = { ...section, startBar };
    startBar += section.bars;
    return item;
  });
  const bpm = tempoBpm(abc), time = meter(abc);
  const beatsPerBar = time ? Number(time.split('/')[0]) : null;
  const totalBars = startBar - 1;
  return {
    version: 1, source: 'transcription', tempoBpm: bpm, meter: time, key: key(abc),
    totalBars, durationSeconds: bpm && beatsPerBar ? Math.round((totalBars * beatsPerBar * 60 / bpm) * 10) / 10 : null,
    sections: placed
  };
}
