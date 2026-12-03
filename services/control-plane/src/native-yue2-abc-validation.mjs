// Bounded, dependency-free admission validation of the documented native ABC
// dialect. This is not a general ABC parser or a generated-audio adherence test.
// Contract: YuE skills/yue2-music/references/abc-editing.md and abc_tools.py.
import { sha256Hex, stableJson } from './domain.mjs';
import { NATIVE_YUE2_CHORD_PATTERN as chordPattern } from './native-yue2-harmony.mjs';

export const NATIVE_ABC_VALIDATOR_VERSION = 'native-yue2-abc-admission-v1';
const voiceNames = ['Vocal', 'Ins'];
const declarations = ['V: Vocal clef=treble name="Vocal Melody" snm="Vocal"', 'V: Ins clef=treble name="Ins Melody" snm="Inst."'];
const lengths = new Set([1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48]);
const tokenPattern = /"([^"\n]*)"|\[K:([^\]\n]+)\]|(\^\^|__|\^|_|=)?([A-Ga-gz])([,']*)([0-9]*)(-?)/y;
const natural = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const alterations = { '=': 0, '^': 1, '^^': 2, '_': -1, '__': -2 };
const keySignatures = new Map();
for (const names of [
  ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'],
  ['Abm', 'Ebm', 'Bbm', 'Fm', 'Cm', 'Gm', 'Dm', 'Am', 'Em', 'Bm', 'F#m', 'C#m', 'G#m', 'D#m', 'A#m']
]) names.forEach((name, index) => keySignatures.set(name, index - 7));
const fail = message => { throw new Error(message); };
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a || 1n; };
const q = (n, d = 1n) => { n = BigInt(n); d = BigInt(d); const g = gcd(n, d); return { n: n / g, d: d / g }; };
const add = (a, b) => q(a.n * b.d + b.n * a.d, a.d * b.d);
const cmp = (a, b) => a.n * b.d < b.n * a.d ? -1 : a.n * b.d > b.n * a.d ? 1 : 0;
const serial = value => `${value.n}/${value.d}`;
const pub = value => {
  if (value.n > BigInt(Number.MAX_SAFE_INTEGER) || value.d > BigInt(Number.MAX_SAFE_INTEGER)) fail('Native timeline exceeds exact safe-integer storage.');
  return { n: Number(value.n), d: Number(value.d) };
};
function meter(value) {
  const match = /^([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(value);
  if (!match) fail('Native M: requires an explicit positive fractional meter.');
  const numerator = Number(match[1]), denominator = Number(match[2]);
  if (!Number.isSafeInteger(numerator) || denominator > 1024 || (denominator & (denominator - 1)) !== 0) fail('Native meter requires a safe numerator and power-of-two denominator through 1024.');
  return { numerator, denominator };
}
function key(value) {
  if (!keySignatures.has(value)) fail(`Unsupported native key ${value}; use a documented major or minor key without changing the intended notes.`);
  return value;
}
function keyAlteration(signature, letter) {
  const count = keySignatures.get(signature);
  return (count > 0 ? 'FCGDAEB' : 'BEADGCF').slice(0, Math.abs(count)).includes(letter) ? Math.sign(count) : 0;
}

export function validateNativeYue2Abc(text, { includeEventExtent = false } = {}) {
  const result = { version: NATIVE_ABC_VALIDATOR_VERSION, status: 'blocked', abcSha256: typeof text === 'string' ? sha256Hex(text) : null,
    nativeSerializerExecuted: false, upstreamHelperExecuted: false, generatedAudioChecked: false, exactScoreEnforcement: false };
  try {
    if (typeof text !== 'string' || !text.length || Buffer.byteLength(text, 'utf8') > 1024 * 1024) fail('Native ABC must be nonempty and within the 1 MiB admission budget.');
    const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    if (lines.length < 12 || lines[0] !== 'X:1' || lines[1] !== 'T:') fail('Native ABC requires X:1 and a blank T: header; an arbitrary titled score is not qualified native notation.');
    if (!lines[2].startsWith('M:')) fail('Native ABC is missing its M: header.');
    const initialMeter = meter(lines[2].slice(2));
    const unit = /^L:1\/([1-9][0-9]*)$/.exec(lines[3]);
    const denominator = unit ? Number(unit[1]) : 0;
    if (!denominator || denominator > 1024 || (denominator & (denominator - 1)) !== 0) fail('Native L: must be a power-of-two unit through 1/1024.');
    const tempo = /^Q:1\/4=([1-9][0-9]*)$/.exec(lines[4]);
    const bpm = tempo ? Number(tempo[1]) : 0;
    if (!Number.isSafeInteger(bpm) || bpm <= 0) fail('Native Q: must be a positive integer quarter-note tempo.');
    if (lines[5] !== declarations[0] || lines[6] !== declarations[1]) fail('Native ABC requires the documented Vocal and Ins voice declarations; custom voices cannot be dispatched as native melody lanes.');
    if (!lines[7].startsWith('K:')) fail('Native ABC is missing its K: header.');
    const initialKey = key(lines[7].slice(2));
    const voices = Object.fromEntries(voiceNames.map(name => [name, { meter: initialMeter, key: initialKey, time: q(0), pending: null,
      bars: [], keyChanges: [['0/1', initialKey]], soundingNotes: 0, chordCount: 0, lastSoundingEnd: q(0), lastHarmonyAt: q(0) }]));
    let lineIndex = 8, groupCount = 0, tokenCount = 0;
    while (lineIndex < lines.length) {
      while (lines[lineIndex]?.startsWith('% ')) lineIndex++;
      if (lineIndex >= lines.length) fail('Native section comment has no following music.');
      groupCount++;
      const counts = [];
      for (const name of voiceNames) {
        const context = `Group ${groupCount}, ${name}`;
        if (lines[lineIndex++] !== `V: ${name}`) fail(`${context}: expected the paired native V: ${name} block.`);
        const voice = voices[name], fields = new Set();
        while (/^(M|K):/.test(lines[lineIndex] || '')) {
          const field = lines[lineIndex][0], value = lines[lineIndex++].slice(2);
          if (fields.has(field)) fail(`${context}: duplicate ${field}: change.`);
          fields.add(field);
          if (field === 'M') voice.meter = meter(value);
          else { voice.key = key(value); voice.keyChanges.push([serial(voice.time), voice.key]); }
        }
        let measureCount = 0;
        // The pinned native formatter wraps a section every four bars without
        // repeating its voice selector. Keep parsing that same explicit lane;
        // line layout does not reset its meter, key, tie or timeline state.
        do {
          const music = lines[lineIndex++];
          if (!music?.endsWith('|')) fail(`${context}: music must end in a plain barline; repeat/double/ending syntax is unqualified.`);
          const measures = music.slice(0, -1).split('|').flatMap(bar => {
            const body = bar.trim(), compressed = /^Z([2-4])?$/.exec(body);
            if (!body) fail(`${context}: empty measure or unsupported repeat/double barline.`);
            return compressed ? Array(Number(compressed[1] || 1)).fill('Z') : [body];
          });
          if (measures.length < 1 || measures.length > 4) fail(`${context}: each native music line must contain 1–4 complete measures.`);
          for (const body of measures) {
            const barLength = q(BigInt(voice.meter.numerator) * 4n, voice.meter.denominator);
            let offset = q(0), at = 0, local = {};
            if (body === 'Z') {
              if (voice.pending) fail(`${context}: a tie cannot enter a full-bar rest.`);
              offset = barLength;
            } else while (at < body.length) {
              if (/\s/.test(body[at])) { at++; continue; }
              tokenPattern.lastIndex = at;
              const match = tokenPattern.exec(body);
              if (!match || cmp(offset, barLength) >= 0) fail(`${context}: unsupported token or event beyond the measure at character ${at + 1}.`);
              at = tokenPattern.lastIndex;
              if (++tokenCount > 65536) fail('Native ABC exceeds the 65,536-token admission budget.');
              if (match[1] !== undefined) {
                if (name !== 'Vocal' || !chordPattern.test(match[1])) fail(`${context}: chord symbols must use the documented vocabulary in Vocal.`);
                voice.chordCount++; voice.lastHarmonyAt=add(voice.time,offset); continue;
              }
              if (match[2] !== undefined) { voice.key = key(match[2]); voice.keyChanges.push([serial(add(voice.time, offset)), voice.key]); local = {}; continue; }
              const [, , , accidental, note, octave, writtenLength, tie] = match;
              const count = Number(writtenLength || 1);
              if (!lengths.has(count)) fail(`${context}: duration ${writtenLength} is outside the native integer vocabulary; no timing is guessed.`);
              const duration = q(BigInt(count) * 4n, denominator);
              if (cmp(add(offset, duration), barLength) > 0) fail(`${context}: note/rest exceeds its full measure.`);
              if (octave.includes(',') && octave.includes("'")) fail(`${context}: mixed octave marks.`);
              if (note === 'z') {
                if (accidental || octave || tie || voice.pending) fail(`${context}: a rest cannot carry pitch marks/ties or follow an unfinished tie.`);
              } else {
                const letter = note.toUpperCase();
                const written = 60 + natural[letter] + (note === note.toLowerCase() ? 12 : 0) + 12 * ((octave.match(/'/g) || []).length - (octave.match(/,/g) || []).length);
                let alteration = Object.hasOwn(local, letter) ? local[letter] : keyAlteration(voice.key, letter);
                if (accidental) { alteration = alterations[accidental]; local[letter] = alteration; }
                let sounding = written + alteration;
                if (voice.pending) {
                  if (!accidental && written === voice.pending.written) sounding = voice.pending.sounding;
                  if (sounding !== voice.pending.sounding) fail(`${context}: tied continuation changes sounding pitch.`);
                } else {
                  if (sounding < 0 || sounding > 127) fail(`${context}: sounding pitch is outside MIDI range.`);
                  voice.soundingNotes++;
                }
                voice.lastSoundingEnd=add(voice.time,add(offset,duration));
                voice.pending = tie ? { written, sounding } : null;
              }
              offset = add(offset, duration);
            }
            if (cmp(offset, barLength) !== 0) fail(`${context}: measure duration does not match its meter; no padding is invented.`);
            voice.bars.push([serial(voice.time), serial(barLength), voice.meter]);
            voice.time = add(voice.time, barLength);
            if (voice.bars.length > 16384) fail('Native ABC exceeds the 16,384-bar admission budget.');
          }
          measureCount += measures.length;
        } while (lineIndex < lines.length && !/^(V:|% )/.test(lines[lineIndex]));
        counts.push(measureCount);
      }
      if (counts[0] !== counts[1]) fail(`Group ${groupCount}: paired voices have different measure counts.`);
    }
    if (voiceNames.some(name => voices[name].pending)) fail('Native score ends with an unresolved tie.');
    if (stableJson(voices.Vocal.bars) !== stableJson(voices.Ins.bars)) fail('Native Vocal and Ins meter/time grids differ.');
    if (stableJson(voices.Vocal.keyChanges) !== stableJson(voices.Ins.keyChanges)) fail('Native Vocal and Ins key-change timelines differ.');
    return { ...result, status: 'validated', dialect: 'documented-native-vocal-ins', groupCount,
      barCount: voices.Vocal.bars.length, durationBeats: pub(voices.Vocal.time), nominalDurationSeconds: pub(q(voices.Vocal.time.n * 60n, voices.Vocal.time.d * BigInt(bpm))),
      initialBpm: bpm, unitDenominator: denominator,
      ...(includeEventExtent?{eventExtent:Object.fromEntries(voiceNames.map(name=>[name,{lastSoundingEndSeconds:pub(q(voices[name].lastSoundingEnd.n*60n,voices[name].lastSoundingEnd.d*BigInt(bpm))),lastHarmonySeconds:pub(q(voices[name].lastHarmonyAt.n*60n,voices[name].lastHarmonyAt.d*BigInt(bpm)))}]))}:{}),
      voices: Object.fromEntries(voiceNames.map(name => [name, { soundingNotes: voices[name].soundingNotes, chordCount: voices[name].chordCount }])), reason: null };
  } catch (error) { return { ...result, reason: error.message }; }
}
