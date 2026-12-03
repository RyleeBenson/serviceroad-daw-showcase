function harmonyPitchClasses(symbol) {
  if (typeof symbol !== 'string' || symbol.length > 24) return null;
  const slashMatch = symbol.match(/\/([A-G](?:#|b)?)$/i);
  const withoutBass = slashMatch ? symbol.slice(0, -slashMatch[0].length) : symbol;
  const rootMatch = withoutBass.match(/^([A-G])([#b]?)(.*)$/i);
  if (!rootMatch) return null;
  const naturalRoot = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[rootMatch[1].toUpperCase()];
  const pitchClass = naturalRoot + (rootMatch[2] === '#' ? 1 : rootMatch[2] === 'b' ? -1 : 0);
  const suffix = rootMatch[3].toLowerCase().replace(/[()\s]/g, '');
  if (!/^(?:|m|min|-|maj|mmaj|5|sus|sus2|sus4|dim|°|aug|\+|m7b5|dim7|7|m7|maj7|mmaj7|6|m6|add9|madd9|9|m9|maj9|11|m11|maj11|13|m13|maj13|6\/9|m6\/9|6add9|m6add9)(?:b5|#5|b9|#9)?$/.test(suffix)) return null;

  const alteration = suffix.match(/(b5|#5|b9|#9)$/)?.[0] ?? null;
  const core = alteration ? suffix.slice(0, -alteration.length) : suffix;
  const minor = (core.startsWith('m') && !core.startsWith('maj')) || core.startsWith('min') || core.startsWith('-');
  const diminished = core.startsWith('dim') || core.startsWith('°');
  const augmented = core.startsWith('aug') || core.startsWith('+');
  const suspended2 = core.includes('sus2');
  const suspended4 = core.includes('sus4') || core === 'sus';
  const power = core === '5';
  const intervals = power ? [0, 7]
    : diminished ? [0, 3, 6]
      : augmented ? [0, 4, 8]
        : suspended2 ? [0, 2, 7]
          : suspended4 ? [0, 5, 7]
            : minor ? [0, 3, 7] : [0, 4, 7];
  const required = power ? [0, 7]
    : diminished ? [0, 3, 6]
      : augmented ? [0, 4, 8]
        : suspended2 ? [0, 2]
          : suspended4 ? [0, 5]
            : minor ? [0, 3] : [0, 4];

  const hasMajorSeventh = /^(?:maj(?:7|9|11|13)|mmaj(?:7)?)/.test(core);
  const hasDiminishedSeventh = core === 'dim7';
  const hasMinorSeventh = /^(?:7|9|11|13|m(?:7|9|11|13))$/.test(core);
  if (hasMajorSeventh) { intervals.push(11); required.push(11); }
  else if (hasDiminishedSeventh) { intervals.push(9); required.push(9); }
  else if (hasMinorSeventh) { intervals.push(10); required.push(10); }

  if (core.includes('6')) { intervals.push(9); required.push(9); }
  const hasNinth = /(?:9|11|13)$/.test(core);
  if (hasNinth) { intervals.push(2); required.push(2); }
  if (core.includes('11')) { intervals.push(5); required.push(5); }
  if (core.includes('13')) { intervals.push(9); required.push(9); }
  if (core === 'add9' || core === 'madd9') { intervals.push(2); required.push(2); }

  if (alteration === 'b5' || alteration === '#5') {
    const fifthIndex = intervals.indexOf(7);
    if (fifthIndex >= 0) intervals.splice(fifthIndex, 1);
    intervals.push(alteration === 'b5' ? 6 : 8);
    required.push(alteration === 'b5' ? 6 : 8);
  }
  if (alteration === 'b9') { intervals.push(1); required.push(1); }
  if (alteration === '#9') { intervals.push(3); required.push(3); }

  const toPitchClass = interval => ((pitchClass + interval) % 12 + 12) % 12;
  const bassMatch = slashMatch?.[1].match(/^([A-G])([#b]?)$/i);
  const bassPc = bassMatch
    ? (({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[bassMatch[1].toUpperCase()]
      + (bassMatch[2] === '#' ? 1 : bassMatch[2] === 'b' ? -1 : 0)) % 12 + 12) % 12
    : null;
  return {
    chordTones: new Set(intervals.map(toPitchClass)),
    requiredTones: new Set(required.map(toPitchClass)),
    rootPc: toPitchClass(0),
    bassPc
  };
}

export function isSupportedHarmonySymbol(symbol) {
  return harmonyPitchClasses(symbol) !== null;
}

function voicingPitchClasses(symbol, voicingMidi, bassMidi) {
  const parsed = harmonyPitchClasses(symbol);
  if (!parsed || !Array.isArray(voicingMidi) || voicingMidi.length < 2 || voicingMidi.length > 8
      || voicingMidi.some((note, index) => !Number.isSafeInteger(note) || note < 24 || note > 88
        || (index > 0 && note <= voicingMidi[index - 1]))) return null;
  const classes = voicingMidi.map(note => note % 12);
  if (!classes.includes(parsed.rootPc) || [...parsed.requiredTones].some(note => !classes.includes(note))) return null;
  if (bassMidi !== undefined && bassMidi !== null && !harmonyBassMatchesSymbol(symbol, bassMidi)) return null;
  if (parsed.bassPc !== null && (bassMidi == null ? classes[0] !== parsed.bassPc : bassMidi % 12 !== parsed.bassPc)) return null;
  return { parsed, classes };
}

export function harmonyBassMatchesSymbol(symbol, bassMidi) {
  const parsed = harmonyPitchClasses(symbol);
  if (!parsed || !Number.isSafeInteger(bassMidi)) return false;
  const bassPitchClass = bassMidi % 12;
  return parsed.bassPc !== null ? bassPitchClass === parsed.bassPc : parsed.chordTones.has(bassPitchClass);
}

export function harmonyVoicingMatchesSymbol(symbol, voicingMidi, bassMidi) {
  const result = voicingPitchClasses(symbol, voicingMidi, bassMidi);
  return Boolean(result && result.classes.every(note => result.parsed.chordTones.has(note)));
}

/** Validate chord-defining tones in a legacy aggregate whose upper parts may add tensions. */
export function harmonyVoicingIncludesDefiningTones(symbol, voicingMidi, bassMidi) {
  return voicingPitchClasses(symbol, voicingMidi, bassMidi) !== null;
}
