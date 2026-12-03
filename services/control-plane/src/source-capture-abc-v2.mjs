import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { validateNativeYue2Abc } from './native-yue2-abc-validation.mjs';

const VERSION = 'pitched-source-capture-abc-v2';
const UNITS_PER_SECOND = 16, UNITS_PER_BAR = 32;
const LENGTHS = [48, 32, 24, 16, 12, 8, 6, 4, 3, 2, 1];
const fail = message => { throw new HttpError(409, 'generated_source_contract_unsupported', message); };
const hash = value => sha256Hex(stableJson(value));
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
const rational = (n, d) => { const g = gcd(n, d); return { n: n / g, d: d / g }; };
function floorUnits(seconds) {
  // Decimal conversion avoids a floating-point round-up past the admitted cap.
  const [whole, fraction = ''] = String(seconds).split('.');
  if (!/^\d+$/.test(whole) || !/^\d*$/.test(fraction)) fail('The capture window requires finite decimal seconds.');
  const denominator = 10n ** BigInt(fraction.length);
  return Number((BigInt(whole) * denominator + BigInt(fraction || '0')) * BigInt(UNITS_PER_SECOND) / denominator);
}
function lengths(units) {
  const out = [];
  for (const length of LENGTHS) while (units >= length) { out.push(length); units -= length; }
  return out;
}
function pitch(midi) {
  const names = ['C', '^C', 'D', '^D', 'E', 'F', '^F', 'G', '^G', 'A', '^A', 'B'];
  const octave = Math.floor(midi / 12) - 1;
  return names[midi % 12] + (octave < 4 ? ','.repeat(4 - octave) : "'".repeat(octave - 4));
}

/** Technical instrument capture, not Song composition or an acoustic promise.
 * The final native Ins lane is supplied directly; no model-generated plan or
 * implicit Vocal-to-Ins conversion is substituted for this score. */
export function compileConventionalPitchedSourceCaptureAbc({ rootMidi, durationSeconds, releaseBySeconds }) {
  if (!Number.isInteger(rootMidi) || rootMidi < 24 || rootMidi > 95
      || !Number.isFinite(durationSeconds) || durationSeconds < 4 || durationSeconds > 30
      || !Number.isFinite(releaseBySeconds) || releaseBySeconds <= 0 || releaseBySeconds >= durationSeconds)
    fail('The pitched capture root and release window are outside the admitted source envelope.');
  const totalUnits = floorUnits(durationSeconds), noteUnits = floorUnits(releaseBySeconds);
  if (noteUnits < 1 || noteUnits >= totalUnits) fail('The capture grid cannot retain both the requested note and its following rest.');
  const lines = ['X:1', 'T:', 'M:4/4', 'L:1/32', 'Q:1/4=120',
    'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"',
    'V: Ins clef=treble name="Ins Melody" snm="Inst."', 'K:C'];
  let position = 0;
  while (position < totalUnits) {
    const barUnits = Math.min(UNITS_PER_BAR, totalUnits - position);
    const meter = rational(barUnits, 32);
    const change = barUnits === UNITS_PER_BAR ? [] : [`M:${meter.n}/${meter.d}`];
    const sounding = Math.min(barUnits, Math.max(0, noteUnits - position));
    let consumed = 0;
    const notes = lengths(sounding).map(length => {
      consumed += length;
      return `${pitch(rootMidi)}${length}${position + consumed < noteUnits ? '-' : ''}`;
    }).join('');
    const rests = sounding === 0 ? 'Z' : lengths(barUnits - sounding).map(length => `z${length}`).join('');
    lines.push('V: Vocal', ...change, 'Z|', 'V: Ins', ...change, `${notes}${rests}|`);
    position += barUnits;
  }
  const abc = `${lines.join('\n')}\n`;
  if (Buffer.byteLength(abc, 'utf8') > 8192) fail('The complete capture score exceeds its bounded native conditioning allowance.');
  const validation = validateNativeYue2Abc(abc, { includeEventExtent: true });
  const noteOff = rational(noteUnits, UNITS_PER_SECOND), end = rational(totalUnits, UNITS_PER_SECOND);
  if (validation.status !== 'validated' || validation.voices.Ins.soundingNotes !== 1
      || validation.voices.Vocal.soundingNotes !== 0 || validation.voices.Ins.chordCount !== 0
      || validation.voices.Vocal.chordCount !== 0
      || stableJson(validation.eventExtent.Ins.lastSoundingEndSeconds) !== stableJson(noteOff)
      || stableJson(validation.nominalDurationSeconds) !== stableJson(end))
    fail(`The complete single-note capture score did not preserve its native symbolic bounds: ${validation.reason ?? 'scope mismatch'}`);
  const body = { version: VERSION, purpose: 'technical_source_capture_only', abc, abcSha256: sha256Hex(abc),
    abcByteLength: Buffer.byteLength(abc, 'utf8'), cot: 'full', rootMidi,
    clock: { quarterNoteBpm: 120, unitDenominator: 32, unitsPerSecond: UNITS_PER_SECOND,
      quantization: 'floor_note_off_and_score_end_within_original_window', maximumQuantizationSecondsExclusive: 1 / UNITS_PER_SECOND,
      quantizationSeconds: { noteOff: releaseBySeconds - noteUnits / UNITS_PER_SECOND, scoreEnd: durationSeconds - totalUnits / UNITS_PER_SECOND } },
    requestedWindow: { durationSeconds, releaseBySeconds },
    symbolicEvents: [{ kind: 'note', voice: 'Ins', midi: rootMidi, startSeconds: { n: 0, d: 1 }, endSeconds: noteOff },
      { kind: 'rest', voice: 'Ins', startSeconds: noteOff, endSeconds: end },
      { kind: 'rest', voice: 'Vocal', startSeconds: { n: 0, d: 1 }, endSeconds: end }],
    nativeValidation: validation,
    rendererReceiptContract: { submittedAbcSha256: sha256Hex(abc), cot: 'full', abcPresent: true,
      abcByteLength: Buffer.byteLength(abc, 'utf8'), requiredChecks: ['submitted_hash', 'server_parsed_presence_and_bytes', 'effective_presence_and_bytes', 'cot'],
      receiptObserved: false, effectiveTokenPrefixHashAvailable: false },
    claims: { scorePlannerBypassRequested: true, instrumentalTransferRequired: false, compositionClockChanged: false,
      compositionKeyChanged: false, exactAcousticTimingVerified: false, sourceIsolationVerified: false,
      naturalEndingVerified: false, musicalAcceptance: 'unreviewed' } };
  return { ...body, scoreSha256: hash(body) };
}
