import { createHash } from 'node:crypto';
import { createMusicReferenceSnapshot } from './music-reference.mjs';
import { addRational, compareRational, multiplyRational, parseRationalText, rational } from './music-reference-rational.mjs';
export const ABC_REFERENCE_PARSER_VERSION = 'service-road-abc-reference-v2';

function invalid(path, message) { throw new TypeError(`${path}: ${message}`); }

function strictUtf8(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { invalid('ABC.text', 'must contain valid UTF-8.'); }
}

function parseMeter(value) {
  const token = value.trim().split(/\s+/, 1)[0];
  if (token === 'C') return { numerator: 4, denominator: 4 };
  if (token === 'C|') return { numerator: 2, denominator: 2 };
  const match = token.match(/^(\d+)\/(\d+)$/);
  if (!match) invalid('ABC.M', 'meter must use C, C|, or an explicit numerator/denominator.');
  const numerator = Number(match[1]);
  const denominator = Number(match[2]);
  if (numerator < 1 || numerator > 32 || denominator < 1 || denominator > 32 || (denominator & (denominator - 1))) {
    invalid('ABC.M', 'meter must have a numerator in [1,32] and a power-of-two denominator in [1,32].');
  }
  return { numerator, denominator };
}

const majorFifths = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7, F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7 };
const modeAliases = {
  maj: 'ionian', major: 'ionian', ion: 'ionian', ionian: 'ionian',
  m: 'aeolian', min: 'aeolian', minor: 'aeolian', aeo: 'aeolian', aeolian: 'aeolian',
  dor: 'dorian', dorian: 'dorian', phr: 'phrygian', phrygian: 'phrygian',
  lyd: 'lydian', lydian: 'lydian', mix: 'mixolydian', mixolydian: 'mixolydian',
  loc: 'locrian', locrian: 'locrian'
};
const modeParent = {
  ionian: { letterOffset: 0, semitoneOffset: 0 },
  dorian: { letterOffset: -1, semitoneOffset: -2 },
  phrygian: { letterOffset: -2, semitoneOffset: -4 },
  lydian: { letterOffset: -3, semitoneOffset: -5 },
  mixolydian: { letterOffset: 3, semitoneOffset: 5 },
  aeolian: { letterOffset: -5, semitoneOffset: -9 },
  locrian: { letterOffset: 1, semitoneOffset: 1 }
};
const letterOrder = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const naturalPitchClass = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function modeName(token, path) {
  const found = modeAliases[token.toLowerCase()];
  if (!found) invalid(path, `mode ${JSON.stringify(token)} is unsupported.`);
  return found;
}

function parseClefToken(token) {
  const match = token.match(/^(?:clef=)?(treble|alto|tenor|bass|perc|none)([0-9])?$/i);
  if (!match || (!token.toLowerCase().startsWith('clef=') && match[1].toLowerCase() === 'none')) return null;
  return `${match[1].toLowerCase()}${match[2] || ''}`;
}

function keyAccidentals(value) {
  const tokens = value.trim() ? value.trim().split(/\s+/) : [];
  const keyTokens = [];
  let clef = null;
  for (const token of tokens) {
    const parsedClef = parseClefToken(token);
    if (parsedClef) {
      if (clef) invalid('ABC.K', 'must not contain more than one clef specifier.');
      clef = parsedClef;
    } else keyTokens.push(token);
  }
  const noSignature = () => ({ name: 'none', tonic: null, mode: 'none', accidentals: {}, clef });
  if (!keyTokens.length) return noSignature();
  const keyToken = keyTokens.shift();
  if (keyToken.toLowerCase() === 'none') {
    if (keyTokens.length) invalid('ABC.K', 'K:none cannot be combined with a mode or key-signature modifier.');
    return noSignature();
  }
  const clefOnly = parseClefToken(keyToken);
  if (clefOnly) {
    if (clef) invalid('ABC.K', 'must not contain more than one clef specifier.');
    clef = clefOnly;
    if (keyTokens.length) invalid('ABC.K', 'a clef-only K: field cannot be combined with a key or mode.');
    return noSignature();
  }

  const match = keyToken.match(/^([A-Ga-g])([#b]?)(.*)$/);
  if (!match) invalid('ABC.K', `key ${JSON.stringify(keyToken)} is outside the supported key-signature set.`);
  const tonic = `${match[1].toUpperCase()}${match[2] || ''}`;
  let mode = 'ionian';
  let minorSpelling = false;
  let explicitMode = false;
  if (match[3]) {
    mode = modeName(match[3], 'ABC.K');
    minorSpelling = ['m', 'min', 'minor'].includes(match[3].toLowerCase());
    explicitMode = true;
  }
  if (keyTokens.length) {
    if (explicitMode) invalid('ABC.K', 'contains an additional key or mode modifier that is unsupported.');
    const modeToken = keyTokens.shift();
    mode = modeName(modeToken, 'ABC.K');
    minorSpelling = ['m', 'min', 'minor'].includes(modeToken.toLowerCase());
    explicitMode = true;
  }
  if (keyTokens.length) invalid('ABC.K', `key modifier ${JSON.stringify(keyTokens[0])} is unsupported; its source remains available for review.`);

  const parent = modeParent[mode];
  const tonicLetterIndex = letterOrder.indexOf(tonic[0]);
  const parentLetter = letterOrder[(tonicLetterIndex + parent.letterOffset + letterOrder.length * 2) % letterOrder.length];
  const tonicPitchClass = (naturalPitchClass[tonic[0]] + (tonic.endsWith('#') ? 1 : tonic.endsWith('b') ? -1 : 0) + 12) % 12;
  const targetPitchClass = (tonicPitchClass + parent.semitoneOffset + 12) % 12;
  let parentAccidental = targetPitchClass - naturalPitchClass[parentLetter];
  if (parentAccidental > 6) parentAccidental -= 12;
  if (parentAccidental < -6) parentAccidental += 12;
  if (![-1, 0, 1].includes(parentAccidental)) invalid('ABC.K', `mode ${tonic} ${mode} requires a key signature outside the supported seven-sharp/seven-flat range.`);
  const relativeMajor = `${parentLetter}${parentAccidental > 0 ? '#' : parentAccidental < 0 ? 'b' : ''}`;
  const fifths = majorFifths[relativeMajor];
  if (fifths === undefined) invalid('ABC.K', `key ${JSON.stringify(relativeMajor)} is outside the supported seven-sharp/seven-flat range.`);
  const accidentals = {};
  const order = fifths >= 0 ? ['F', 'C', 'G', 'D', 'A', 'E', 'B'] : ['B', 'E', 'A', 'D', 'G', 'C', 'F'];
  for (const letter of order.slice(0, Math.abs(fifths))) accidentals[letter] = fifths >= 0 ? 1 : -1;
  const name = mode === 'ionian' ? tonic : mode === 'aeolian' && minorSpelling ? `${tonic}m` : `${tonic} ${mode}`;
  return { name, tonic, mode, accidentals, clef, relativeMajor };
}

function parseTempo(value, unitLength) {
  let raw = value.trim();
  let textBefore = null;
  let textAfter = null;
  const leadingText = raw.match(/^"([^"]*)"\s*/);
  if (leadingText) {
    textBefore = leadingText[1];
    raw = raw.slice(leadingText[0].length).trim();
  }
  const trailingText = raw.match(/\s+"([^"]*)"$/);
  if (trailingText) {
    textAfter = trailingText[1];
    raw = raw.slice(0, trailingText.index).trim();
  }
  if (!raw) {
    if (!textBefore && !textAfter) invalid('ABC.Q', 'tempo text must be quoted.');
    return { bpm: null, quarterBpm: null, beatLengthWhole: null, beatLengthsWhole: [], textBefore, textAfter };
  }

  const equalAt = raw.indexOf('=');
  let beatLengthsWhole;
  let bpmText;
  if (equalAt >= 0) {
    if (raw.indexOf('=', equalAt + 1) >= 0) invalid('ABC.Q', 'contains more than one tempo assignment.');
    const writtenBeat = raw.slice(0, equalAt).trim();
    bpmText = raw.slice(equalAt + 1).trim();
    const tokens = writtenBeat.split(/\s+/).filter(Boolean);
    if (tokens.length === 1 && /^[Cc]$/.test(tokens[0])) beatLengthsWhole = [unitLength];
    else {
      if (!tokens.length || tokens.length > 4) invalid('ABC.Q', 'tempo must contain one to four exact note lengths before =BPM.');
      beatLengthsWhole = tokens.map((token, index) => parseRationalText(token, `ABC.Q.beat[${index + 1}]`));
    }
  } else {
    bpmText = raw;
    // The standard's legacy numeric form counts L: unit-note lengths per minute.
    beatLengthsWhole = [unitLength];
  }
  if (!/^\d+(?:\.\d+)?$/.test(bpmText)) invalid('ABC.Q', 'tempo must use exact note-lengths=BPM, a legacy unit-note BPM, or quoted text.');
  const decimals = bpmText.split('.')[1]?.length || 0;
  const bpm = rational(BigInt(bpmText.replace('.', '')), 10n ** BigInt(decimals));
  if (BigInt(bpm.numerator) <= 0n || beatLengthsWhole.some(length => BigInt(length.numerator) <= 0n)) invalid('ABC.Q', 'tempo note values and BPM must be positive.');
  const beatLengthWhole = beatLengthsWhole.reduce(addRational, rational(0));
  const quarterNotesPerBeat = multiplyRational(beatLengthWhole, rational(4));
  const quarterBpm = multiplyRational(bpm, quarterNotesPerBeat);
  return { bpm, quarterBpm, beatLengthWhole, beatLengthsWhole, textBefore, textAfter };
}

function parseDurationSuffix(suffix) {
  if (!suffix) return rational(1);
  if (/^\d+$/.test(suffix)) return rational(BigInt(suffix));
  if (/^\d+\/\d+$/.test(suffix)) return parseRationalText(suffix, 'ABC.duration');
  if (/^\d+\/$/.test(suffix)) return rational(BigInt(suffix.slice(0, -1)), 2);
  if (/^\/$/.test(suffix)) return rational(1, 2);
  if (/^\/{2,}$/.test(suffix)) return rational(1, 2n ** BigInt(suffix.length));
  if (/^\/\d+$/.test(suffix)) return rational(1, BigInt(suffix.slice(1)));
  invalid('ABC.duration', `suffix ${JSON.stringify(suffix)} is unsupported.`);
}

function noteMidi(letter, octaveMarks, accidentalText, keyAccidental, accidentalState, path) {
  const uppercase = letter === letter.toUpperCase();
  const octave = (uppercase ? 4 : 5) + (octaveMarks.match(/'/g) || []).length - (octaveMarks.match(/,/g) || []).length;
  let accidental;
  if (accidentalText === '^') accidental = 1;
  else if (accidentalText === '^^') accidental = 2;
  else if (accidentalText === '_') accidental = -1;
  else if (accidentalText === '__') accidental = -2;
  else if (accidentalText === '=') accidental = 0;
  else accidental = accidentalState.get(`${letter.toUpperCase()}:${octave}`) ?? keyAccidental ?? 0;
  if (accidentalText) accidentalState.set(`${letter.toUpperCase()}:${octave}`, accidental);
  const natural = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[letter.toUpperCase()];
  const midi = (octave + 1) * 12 + natural + accidental;
  if (midi < 0 || midi > 127) invalid(path, 'pitch falls outside MIDI 0–127.');
  return {
    midi,
    octave,
    accidental,
    letter: letter.toUpperCase(),
    writtenLetter: letter,
    octaveMarks,
    accidentalText,
    accidentalExplicit: Boolean(accidentalText)
  };
}

function readAbcPitchToken(text, index, keyMap, accidentalState, path) {
  const match = text.slice(index).match(/^(\^\^|__|\^|_|=)?([A-Ga-g])([,']*)(\d+\/\d+|\d+\/?|\/+|\/\d+)?(-)?/);
  if (!match || !match[0]) invalid(path, `contains an unsupported ABC token near ${JSON.stringify(text.slice(index, index + 20))}.`);
  const pitch = noteMidi(match[2], match[3], match[1] || '', keyMap[match[2].toUpperCase()], accidentalState, path);
  return {
    token: match[0],
    nextIndex: index + match[0].length,
    pitch,
    pitchSpelling: `${match[1] || ''}${match[2]}${match[3]}`,
    durationMultiplier: parseDurationSuffix(match[4] || ''),
    tieToNext: !!match[5]
  };
}

function barLengthWhole(meter) { return rational(meter.numerator, meter.denominator); }
function quarterPosition(wholePosition) { return multiplyRational(wholePosition, rational(4)); }

function sameTiedPitchPayload(left, right) {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'note') return left.midi === right.midi;
  if (left.kind !== 'chord_notes' || !Array.isArray(left.midiPitches) || !Array.isArray(right.midiPitches)
    || left.midiPitches.length !== right.midiPitches.length) return false;
  const leftPitches = [...left.midiPitches].sort((a, b) => a - b);
  const rightPitches = [...right.midiPitches].sort((a, b) => a - b);
  return leftPitches.every((pitch, index) => pitch === rightPitches[index]);
}

function sameSpelledPitch(left, right) {
  return left?.letter === right?.letter && left?.octave === right?.octave;
}

function inheritsTiedPitchAcrossBar(previous, next) {
  return previous.tieAccidentalCarried || previous.sourceLocation?.measure !== next.sourceLocation?.measure;
}

function inheritTiedAccidental(previous, next) {
  if (!inheritsTiedPitchAcrossBar(previous, next)) return next;
  if (previous.kind === 'note' && next.kind === 'note'
    && sameSpelledPitch(previous.pitch, next.pitch)
    && next.pitch?.accidentalExplicit !== true
    && previous.midi !== next.midi) {
    return {
      ...next,
      midi: previous.midi,
      pitch: { ...next.pitch, midi: previous.midi, accidental: previous.pitch.accidental },
      tieAccidentalCarried: true
    };
  }
  if (previous.kind !== 'chord_notes' || next.kind !== 'chord_notes'
    || !Array.isArray(previous.pitchDetails) || !Array.isArray(next.pitchDetails)) return next;

  const usedPrevious = new Set();
  let carried = false;
  const pitchDetails = next.pitchDetails.map(detail => {
    const matches = previous.pitchDetails
      .map((candidate, index) => ({ candidate, index }))
      .filter(({ candidate, index }) => !usedPrevious.has(index) && sameSpelledPitch(candidate, detail));
    const match = matches.find(({ candidate }) => candidate.midi === detail.midi) || matches[0];
    if (!match) return detail;
    usedPrevious.add(match.index);
    if (detail.accidentalExplicit === true || match.candidate.midi === detail.midi) return detail;
    carried = true;
    return { ...detail, midi: match.candidate.midi, accidental: match.candidate.accidental };
  });
  return carried ? {
    ...next,
    pitchDetails,
    midiPitches: pitchDetails.map(detail => detail.midi),
    tieAccidentalCarried: true
  } : next;
}

function sourceSegment(event) {
  return {
    sourceLocation: event.sourceLocation,
    startWholeNotes: event.startWholeNotes,
    startQuarterNotes: event.startQuarterNotes,
    durationWholeNotes: event.durationWholeNotes,
    durationQuarterNotes: event.durationQuarterNotes,
    tieToNext: event.tieToNext,
    abcToken: event.abcToken,
    ...(event.kind === 'note' ? { midi: event.midi, pitch: event.pitch } : {}),
    ...(event.kind === 'chord_notes' ? { midiPitches: event.midiPitches, pitchDetails: event.pitchDetails } : {})
  };
}

function sustainTiedEvents(events, voiceId) {
  const output = [];
  for (let index = 0; index < events.length; index += 1) {
    const first = events[index];
    if (!first.tieToNext) {
      output.push(first);
      continue;
    }
    const path = `ABC.voice[${voiceId}].events[${index}]`;
    if (first.kind === 'rest') invalid(path, 'rests cannot begin ties.');
    if (!['note', 'chord_notes'].includes(first.kind)) invalid(path, 'only pitched notes or chords can begin ties.');

    const chain = [first];
    const sourceSegments = [sourceSegment(first)];
    while (chain.at(-1).tieToNext) {
      const previous = chain.at(-1);
      const rawNext = events[index + 1];
      if (!rawNext) invalid(path, 'tie has no following pitched event.');
      if (rawNext.kind === 'rest') invalid(path, 'a tie cannot continue into a rest.');
      const next = inheritTiedAccidental(previous, rawNext);
      if (!['note', 'chord_notes'].includes(next.kind) || !sameTiedPitchPayload(first, next)) {
        invalid(path, 'a tied event must continue with the same exact pitched payload.');
      }
      const previousEnd = addRational(previous.startQuarterNotes, previous.durationQuarterNotes);
      if (compareRational(previousEnd, next.startQuarterNotes) !== 0) {
        invalid(path, 'tied events must be exactly adjacent in the same voice.');
      }
      sourceSegments.push(sourceSegment(rawNext));
      chain.push(next);
      index += 1;
    }

    output.push({
      ...first,
      durationWholeNotes: chain.reduce((sum, event) => addRational(sum, event.durationWholeNotes), rational(0)),
      durationQuarterNotes: chain.reduce((sum, event) => addRational(sum, event.durationQuarterNotes), rational(0)),
      tieToNext: false,
      sourceSegments
    });
  }
  return output;
}

function scanAbc(text) {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const headers = [];
  const voices = new Map();
  const lyricsAnnotations = [];
  const annotations = [];
  const warnings = [];
  let title = 'Untitled ABC reference';
  let meter = null;
  let unitLength = null;
  let tempo = null;
  let tempoValue = null;
  let key = null;
  let bodyStarted = false;
  let activeVoice = '1';

  function voice(id) {
    if (!voices.has(id)) voices.set(id, { id, declaration: null, events: [], barIndex: 0, offsetWhole: rational(0), measureWhole: rational(0), accidentalState: new Map() });
    return voices.get(id);
  }

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const rawLine = lines[lineIndex];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('%')) {
      if (trimmed.startsWith('%%')) {
        if (/^%%MIDI\s+(?:channel|program)\s+\d+\s*$/.test(trimmed)) headers.push({ code: trimmed, supportedDirective: true });
        else warnings.push({ code: 'uninterpreted_abc_directive', line: lineIndex + 1, text: rawLine });
      }
      continue;
    }
    if (/^[wW]:/.test(trimmed)) {
      lyricsAnnotations.push({ line: lineIndex + 1, text: rawLine });
      continue;
    }
    const field = trimmed.match(/^([A-Za-z]):\s*(.*)$/);
    if (field && !bodyStarted) {
      const code = field[1];
      const value = field[2];
      headers.push({ code, value });
      if (code === 'X') {
        if (!/^\d+$/.test(value)) invalid(`ABC.line[${lineIndex + 1}].X`, 'must be an integer tune number.');
      } else if (code === 'T') title = value;
      else if (code === 'M') meter = parseMeter(value);
      else if (code === 'L') unitLength = parseRationalText(value.trim().split(/\s+/, 1)[0], 'ABC.L');
      else if (code === 'Q') tempoValue = value;
      else if (code === 'K') { key = keyAccidentals(value); bodyStarted = true; }
      else if (code === 'V') {
        const id = value.trim().split(/\s+/, 1)[0];
        if (!id || id.length > 64) invalid(`ABC.line[${lineIndex + 1}].V`, 'must have a voice identifier.');
        voice(id).declaration = value;
        activeVoice = id;
      }
      continue;
    }
    if (field && field[1] === 'V') {
      const id = field[2].trim().split(/\s+/, 1)[0];
      if (!id || id.length > 64) invalid(`ABC.line[${lineIndex + 1}].V`, 'must have a voice identifier.');
      voice(id).declaration = field[2];
      activeVoice = id;
      continue;
    }
    if (field && ['M', 'L', 'Q', 'K'].includes(field[1])) {
      invalid(`ABC.line[${lineIndex + 1}].${field[1]}`, 'mid-tune global field changes are unsupported; preserve the source file for review.');
    }
    bodyStarted = true;
    if (!meter || !unitLength || !key) invalid(`ABC.line[${lineIndex + 1}]`, 'music body requires explicit M:, L:, and K: fields.');
    const sourceLine = rawLine.replace(/%.*/, '');
    let index = 0;
    while (index < sourceLine.length) {
      if (/\s/.test(sourceLine[index])) { index += 1; continue; }
      if (sourceLine[index] === '"') {
        let closing = index + 1;
        while (closing < sourceLine.length) {
          if (sourceLine[closing] === '\\') { closing += 2; continue; }
          if (sourceLine[closing] === '"') break;
          closing += 1;
        }
        if (closing >= sourceLine.length) invalid(`ABC.line[${lineIndex + 1}]`, 'contains an unclosed quoted chord symbol or annotation.');
        const state = voice(activeVoice);
        const text = sourceLine.slice(index + 1, closing);
        const startWholeNotes = addRational(state.offsetWhole, state.measureWhole);
        const kind = /^[A-G](?:bb|##|b|#)?(?:m|dim|aug|7|maj7|m7|dim7|m7b5|sus4|sus2|6|m6|7sus4|m\(maj7\))?(?:\/[A-G](?:bb|##|b|#)?)?$/.test(text) ? 'chord_symbol' : 'text';
        annotations.push({ kind, text, exactToken: sourceLine.slice(index, closing + 1),
          startWholeNotes, startQuarterNotes: quarterPosition(startWholeNotes),
          sourceLocation: { line: lineIndex + 1, column: index + 1, voice: activeVoice, measure: state.barIndex + 1 },
          claims: { pitchedVoicingInferred: false, durationInferred: false } });
        if (kind === 'text') warnings.push({ code: 'uninterpreted_abc_annotation', line: lineIndex + 1, text });
        index = closing + 1;
        continue;
      }
      if (sourceLine[index] === 'Z' || sourceLine[index] === 'X') {
        const state = voice(activeVoice);
        const match = sourceLine.slice(index).match(/^([ZX])(\d*)/);
        const count = Number(match[2] || '1');
        if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(state.barIndex + count)) invalid(`ABC.line[${lineIndex + 1}]`, 'multi-measure rest count must be a positive safe integer.');
        if (state.measureWhole.numerator !== '0') invalid(`ABC.line[${lineIndex + 1}]`, 'multi-measure rests must begin at a measure boundary.');
        const next = sourceLine[index + match[0].length];
        if (next === '/' || next === '-' || next === '.') invalid(`ABC.line[${lineIndex + 1}]`, 'multi-measure rests require whole measures and cannot be tied.');
        const measure = barLengthWhole(meter);
        const durationWholeNotes = multiplyRational(measure, rational(count));
        state.events.push({ kind: 'rest', restSymbol: match[1], abcToken: match[0], measureCount: count,
          startWholeNotes: state.offsetWhole, startQuarterNotes: quarterPosition(state.offsetWhole),
          durationWholeNotes, durationQuarterNotes: quarterPosition(durationWholeNotes),
          sourceLocation: { line: lineIndex + 1, column: index + 1, voice: activeVoice, measure: state.barIndex + 1 }, tieToNext: false });
        // The following written bar line closes the last measure, not an extra one.
        state.offsetWhole = addRational(state.offsetWhole, multiplyRational(measure, rational(count - 1)));
        state.barIndex += count - 1;
        state.measureWhole = measure;
        state.accidentalState.clear();
        index += match[0].length;
        continue;
      }
      if (sourceLine[index] === '[') {
        const end = sourceLine.indexOf(']', index + 1);
        if (end < 0) invalid(`ABC.line[${lineIndex + 1}]`, 'contains an unclosed bracket token.');
        const bracket = sourceLine.slice(index + 1, end).trim();
        const switchVoice = bracket.match(/^V:\s*([A-Za-z0-9_-]+)$/);
        if (switchVoice) {
          activeVoice = switchVoice[1];
          voice(activeVoice);
          index = end + 1;
          continue;
        }
        const inlineField = bracket.match(/^([MLQK]):\s*(.*)$/);
        if (inlineField) invalid(`ABC.line[${lineIndex + 1}]`, 'inline meter, unit-length, tempo, or key changes are preserved in the source but not projected into a single-map import.');
        if (!bracket) invalid(`ABC.line[${lineIndex + 1}]`, 'contains an empty chord.');
        const current = voice(activeVoice);
        const state = current;
        const accidentalState = current.accidentalState;
        let chordIndex = 0;
        const pitchDetails = [];
        while (chordIndex < bracket.length) {
          const token = readAbcPitchToken(bracket, chordIndex, key.accidentals, accidentalState, `ABC.line[${lineIndex + 1}].chord`);
          if (token.durationMultiplier.numerator !== '1' || token.tieToNext) invalid(`ABC.line[${lineIndex + 1}].chord`, 'chord member durations and ties must be stated on the chord token.');
          pitchDetails.push({ ...token.pitch, spelling: token.pitchSpelling });
          chordIndex = token.nextIndex;
        }
        const suffixMatch = sourceLine.slice(end + 1).match(/^(\d+\/\d+|\d+\/?|\/+|\/\d+)?(-)?/);
        const suffix = suffixMatch?.[1] || '';
        const durationWhole = multiplyRational(unitLength, parseDurationSuffix(suffix));
        const startWhole = addRational(state.offsetWhole, state.measureWhole);
        state.events.push({
          kind: 'chord_notes', midiPitches: pitchDetails.map(detail => detail.midi), pitchDetails,
          abcToken: sourceLine.slice(index, end + 1 + suffix.length + (suffixMatch?.[2] ? 1 : 0)),
          startWholeNotes: startWhole,
          startQuarterNotes: quarterPosition(startWhole), durationWholeNotes: durationWhole,
          durationQuarterNotes: quarterPosition(durationWhole), sourceLocation: { line: lineIndex + 1, column: index + 1, voice: activeVoice, measure: state.barIndex + 1 },
          tieToNext: !!suffixMatch?.[2]
        });
        state.measureWhole = addRational(state.measureWhole, durationWhole);
        index = end + 1 + suffix.length + (suffixMatch?.[2] ? 1 : 0);
        continue;
      }
      const bar = sourceLine.slice(index).match(/^(\|:|:\||::|\|\]|\|\||\[\||\|)/);
      if (bar) {
        const state = voice(activeVoice);
        if (bar[0] === '|:' || bar[0] === ':|' || bar[0] === '::') invalid(`ABC.line[${lineIndex + 1}]`, 'repeat bars are not expanded; retain the source for review.');
        const measure = barLengthWhole(meter);
        const comparison = BigInt(state.measureWhole.numerator) * BigInt(measure.denominator) - BigInt(measure.numerator) * BigInt(state.measureWhole.denominator);
        if (comparison > 0n) invalid(`ABC.line[${lineIndex + 1}].measure[${state.barIndex + 1}]`, 'overfills its declared meter.');
        if (comparison !== 0n) warnings.push({ code: 'incomplete_measure', voice: activeVoice, measure: state.barIndex + 1, actualWholeNotes: state.measureWhole });
        state.barIndex += 1;
        state.offsetWhole = addRational(state.offsetWhole, measure);
        state.measureWhole = rational(0);
        state.accidentalState.clear();
        index += bar[0].length;
        continue;
      }
      if (['(', ')', '{', '}', '!', '+', '&', '<', '>'].includes(sourceLine[index])) {
        invalid(`ABC.line[${lineIndex + 1}].column[${index + 1}]`, `notation token ${JSON.stringify(sourceLine[index])} is unsupported and will not be dropped.`);
      }
      const stateVoice = voice(activeVoice);
      let token;
      let kind;
      if (sourceLine[index] === 'z' || sourceLine[index] === 'x') {
        const rest = sourceLine.slice(index).match(/^(z|x)(\d+\/\d+|\d+\/?|\/+|\/\d+)?(-)?/);
        if (!rest || !rest[0]) invalid(`ABC.line[${lineIndex + 1}]`, 'contains an invalid rest token.');
        token = { token: rest[0], nextIndex: index + rest[0].length, durationMultiplier: parseDurationSuffix(rest[2] || ''), tieToNext: !!rest[3] };
        kind = 'rest';
      } else {
        token = readAbcPitchToken(sourceLine, index, key.accidentals, stateVoice.accidentalState, `ABC.line[${lineIndex + 1}]`);
        kind = 'note';
      }
      const durationWhole = multiplyRational(unitLength, token.durationMultiplier);
      const startWhole = addRational(stateVoice.offsetWhole, stateVoice.measureWhole);
      stateVoice.events.push({
        kind,
        ...(kind === 'note' ? {
          midi: token.pitch.midi,
          pitch: { ...token.pitch, spelling: token.pitchSpelling },
          abcToken: token.token
        } : { restSymbol: token.token[0] }),
        startWholeNotes: startWhole,
        startQuarterNotes: quarterPosition(startWhole),
        durationWholeNotes: durationWhole,
        durationQuarterNotes: quarterPosition(durationWhole),
        sourceLocation: { line: lineIndex + 1, column: index + 1, voice: activeVoice, measure: stateVoice.barIndex + 1 },
        tieToNext: token.tieToNext
      });
      stateVoice.measureWhole = addRational(stateVoice.measureWhole, durationWhole);
      index = token.nextIndex;
    }
  }
  if (!meter || !unitLength || !key) invalid('ABC.header', 'requires explicit M:, L:, and K: fields.');
  if (BigInt(unitLength.numerator) <= 0n || BigInt(unitLength.denominator) <= 0n) invalid('ABC.L', 'unit length must be positive.');
  if (tempoValue !== null) tempo = parseTempo(tempoValue, unitLength);
  if (!voices.size) voice('1');
  const measureLength = barLengthWhole(meter);
  for (const track of voices.values()) {
    const overfull = BigInt(track.measureWhole.numerator) * BigInt(measureLength.denominator)
      > BigInt(measureLength.numerator) * BigInt(track.measureWhole.denominator);
    if (overfull) invalid(`ABC.voice[${track.id}].measure[${track.barIndex + 1}]`, 'overfills its declared meter.');
    if (BigInt(track.measureWhole.numerator) !== 0n) {
      const exact = BigInt(track.measureWhole.numerator) * BigInt(measureLength.denominator)
        === BigInt(measureLength.numerator) * BigInt(track.measureWhole.denominator);
      if (!exact) warnings.push({ code: 'incomplete_final_measure', voice: track.id, measure: track.barIndex + 1, actualWholeNotes: track.measureWhole });
    }
  }
  return {
    title,
    headers,
    meter,
    unitLengthWholeNotes: unitLength,
    tempo: tempo ? {
      quarterBpm: tempo.quarterBpm,
      writtenBpm: tempo.bpm,
      beatLengthWholeNotes: tempo.beatLengthWhole,
      beatLengthsWholeNotes: tempo.beatLengthsWhole,
      ...(tempo.textBefore !== null ? { textBefore: tempo.textBefore } : {}),
      ...(tempo.textAfter !== null ? { textAfter: tempo.textAfter } : {})
    } : null,
    key: key.name,
    keySignature: {
      tonic: key.tonic,
      mode: key.mode,
      accidentals: key.accidentals,
      clef: key.clef,
      ...(key.relativeMajor ? { relativeMajor: key.relativeMajor } : {})
    },
    tracks: [...voices.values()].map(track => ({
      id: track.id,
      declaration: track.declaration,
      events: sustainTiedEvents(track.events, track.id)
    })),
    lyricsAnnotations,
    annotations,
    warnings
  };
}

export function parseMusicReferenceAbc(originalBytes) {
  if (!Buffer.isBuffer(originalBytes) && !(originalBytes instanceof Uint8Array)) invalid('originalBytes', 'must be ABC bytes.');
  const bytes = Buffer.from(originalBytes);
  if (bytes.length > 1024 * 1024) invalid('originalBytes', 'must not exceed 1 MiB.');
  const text = strictUtf8(bytes);
  const parsed = scanAbc(text);
  return {
    format: 'abc',
    parserVersion: ABC_REFERENCE_PARSER_VERSION,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    exactSourceText: text,
    ...parsed,
    reviewState: 'needs_review',
    claims: { exactRationalTiming: true, transcribedFromAudio: false, humanMusicalReviewRecorded: false }
  };
}

export function importMusicReferenceAbc(originalBytes, options) {
  const bytes = Buffer.from(originalBytes);
  const imported = parseMusicReferenceAbc(bytes);
  return createMusicReferenceSnapshot({
    kind: 'abc',
    source: options?.source,
    originalBytes: bytes,
    selection: options?.selection,
    intendedRole: options?.intendedRole,
    provenance: options?.provenance,
    imported
  });
}
