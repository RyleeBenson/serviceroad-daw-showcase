import { HttpError } from './domain.mjs';

const reject = message => { throw new HttpError(409, 'composition_source_changed', message); };

function integerString(value) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) return null;
    return String(value);
  }
  return typeof value === 'string' && /^-?(?:0|[1-9]\d*)$/.test(value) ? value : null;
}

function rational(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) reject(`${label} has invalid exact timing.`);
  const nText = integerString(value.n ?? value.numerator);
  const dText = integerString(value.d ?? value.denominator);
  if (nText === null || dText === null || BigInt(dText) <= 0n) reject(`${label} has invalid exact timing.`);
  return reduce([BigInt(nText), BigInt(dText)]);
}

function reduce(pair) {
  let [numerator, denominator] = pair;
  let left = numerator < 0n ? -numerator : numerator;
  let right = denominator;
  while (right) [left, right] = [right, left % right];
  const divisor = left || 1n;
  return [numerator / divisor, denominator / divisor];
}

const add = (a, b) => reduce([a[0] * b[1] + b[0] * a[1], a[1] * b[1]]);
const subtract = (a, b) => reduce([a[0] * b[1] - b[0] * a[1], a[1] * b[1]]);
const equal = (a, b) => a[0] * b[1] === b[0] * a[1];
const compare = (a, b) => a[0] * b[1] < b[0] * a[1] ? -1 : a[0] * b[1] > b[0] * a[1] ? 1 : 0;

function eventTime(event, kind, index) {
  const startValue = kind === 'source'
    ? event.startQuarterNotes ?? event.startBeat
    : event.startBeat;
  const durationValue = kind === 'source'
    ? event.durationQuarterNotes ?? event.durationBeats
    : event.durationBeats;
  const start = rational(startValue, `${kind} event ${index} onset`);
  const duration = rational(durationValue, `${kind} event ${index} duration`);
  if (start[0] < 0n || duration[0] <= 0n) reject(`${kind} event ${index} must have non-negative onset and positive duration.`);
  return { start, duration, end: add(start, duration) };
}

function sourceEvents(reference) {
  const symbolic = reference.symbolic ?? reference.imported;
  if (Array.isArray(symbolic?.events)) return symbolic.events;
  if (Array.isArray(symbolic?.tracks)) return symbolic.tracks.flatMap(track => Array.isArray(track?.events) ? track.events : []);
  return [];
}

function validMidi(value) {
  return Number.isInteger(value) && value >= 0 && value <= 127;
}

function pitchValues(event, path) {
  let values = event.midiPitches ?? event.pitchesMidi;
  if ((!Array.isArray(values) || values.length === 0) && validMidi(event.midi)) values = [event.midi];
  if (!Array.isArray(values) || values.length === 0 || values.some(value => !validMidi(value))) {
    reject(`${path} has no exact MIDI pitch identity.`);
  }
  return values;
}

function percussionIdentity(event, path) {
  const hitName = typeof event.hitName === 'string' && event.hitName.trim() ? event.hitName : null;
  const hitMidi = event.hitMidi == null ? null : event.hitMidi;
  if (hitMidi !== null && !validMidi(hitMidi)) reject(`${path} has an invalid percussion MIDI identity.`);
  if (!hitName && hitMidi === null) reject(`${path} has no meaningful percussion identity.`);
  return hitMidi === null ? { kind: 'percussion', hitName } : { kind: 'percussion', hitMidi };
}

function exactMidiVelocity(event, path, { source = false } = {}) {
  const velocity = source ? event.velocity : event.velocity ?? (event.kind === 'chord' ? 82 : 96);
  if (!Number.isInteger(velocity) || velocity < 1 || velocity > 127) {
    reject(`${path} has no exact MIDI note-on velocity in [1, 127].`);
  }
  return velocity;
}

/** Convert notes and chords to pitch atoms so a chord and simultaneous notes compare equally. */
function eventAtoms(event, path, { source = false, lockMidiVelocity = false } = {}) {
  if (event?.kind === 'rest') return [{ kind: 'rest' }];
  const velocity = lockMidiVelocity ? exactMidiVelocity(event, path, { source }) : null;
  if (event?.kind === 'percussion') return [{ ...percussionIdentity(event, path), ...(velocity === null ? {} : { velocity }) }];
  if (source && event?.sourceChannel === 9) {
    if (event.kind !== 'note' || !validMidi(event.midi)) reject(`${path} has no exact channel-10 percussion MIDI identity.`);
    return [{ kind: 'percussion', hitMidi: event.midi, ...(velocity === null ? {} : { velocity }) }];
  }
  if (['note', 'chord', 'chord_notes'].includes(event?.kind)) {
    return pitchValues(event, path).map(midi => ({ kind: 'pitch', midi, ...(velocity === null ? {} : { velocity }) }));
  }
  reject(`${path} uses unsupported exact event kind${source ? ' in the source' : ''}.`);
}

function atomKey(start, duration, atom) {
  return JSON.stringify([
    `${start[0]}/${start[1]}`,
    `${duration[0]}/${duration[1]}`,
    atom
  ]);
}

function addCount(map, key, count = 1) {
  map.set(key, (map.get(key) ?? 0) + count);
}

function overlapping(start, end, rangeStart, rangeEnd) {
  return compare(start, rangeEnd) < 0 && compare(end, rangeStart) > 0;
}

function compareCounts(expected, actual) {
  const keys = new Set([...expected.keys(), ...actual.keys()]);
  for (const key of keys) if ((expected.get(key) ?? 0) !== (actual.get(key) ?? 0)) return false;
  return true;
}

/**
 * Validate exact-source ranges before a plan is approved. Composition events
 * do not exist yet, so this checks only the immutable selected source ranges:
 * every range must contain imported events, every event must fit wholly inside
 * it, and each event must have a resolved pitch, rest, or percussion identity.
 */
function validateReferenceSourceRangesInner(plan, references) {
  if (!Array.isArray(plan?.referenceUses) || !Array.isArray(references)) {
    reject('Exact source range checks require a plan and reference snapshots.');
  }

  for (const use of plan.referenceUses.filter(item => item.exact)) {
    const reference = references.find(item => item.id === use.referenceId);
    if (!reference || reference.reviewState !== 'confirmed') reject('The exact source is not the reviewed reference.');
    if (reference.kind === 'lyrics') continue;
    if (!['midi', 'abc', 'confirmed_transcription'].includes(reference.kind)) {
      reject('This reference type cannot supply exact musical events.');
    }
    if (!Array.isArray(use.placements) || !use.placements.length) {
      reject('An exact musical source needs reviewed note ranges and destination placements.');
    }

    const source = sourceEvents(reference);
    if (!source.length) reject('The confirmed exact source contains no imported musical events.');
    for (const [placementIndex, placement] of use.placements.entries()) {
      const sourceStart = rational(placement.sourceStartBeat, `placement ${placementIndex} source start`);
      const sourceEnd = rational(placement.sourceEndBeat, `placement ${placementIndex} source end`);
      if (sourceStart[0] < 0n || sourceEnd[0] < 0n || compare(sourceEnd, sourceStart) <= 0) {
        reject('An exact source range must use non-negative beats and positive duration.');
      }

      let selectedCount = 0;
      for (const [eventIndex, event] of source.entries()) {
        if (!event || typeof event !== 'object') reject(`The confirmed source event ${eventIndex} is malformed.`);
        const time = eventTime(event, 'source', eventIndex);
        if (!overlapping(time.start, time.end, sourceStart, sourceEnd)) continue;
        if (compare(time.start, sourceStart) < 0 || compare(time.end, sourceEnd) > 0) {
          reject('An exact source event crosses the selected source range boundary.');
        }
        eventAtoms(event, 'A confirmed source event', { source: true, lockMidiVelocity: reference.kind === 'midi' });
        selectedCount += 1;
      }
      if (!selectedCount) reject('An exact source placement selected no musical events.');
    }
  }
  return true;
}

/** Validate source ranges in the same error domain as plan approval. */
export function validateReferenceSourceRanges(plan, references) {
  try {
    return validateReferenceSourceRangesInner(plan, references);
  } catch (error) {
    if (error instanceof HttpError && error.code === 'composition_source_changed') {
      throw new HttpError(400, 'invalid_musical_plan', error.message);
    }
    throw error;
  }
}

/**
 * Verify locked material against the confirmed immutable source events. Pitched
 * payloads are compared as a multiset, which preserves duplicate notes while
 * allowing an imported chord to be represented as simultaneous note events.
 */
export function validateCompositionSourceLocks(composition, plan, references) {
  if (!Array.isArray(plan?.referenceUses) || !Array.isArray(references) || !Array.isArray(composition?.events)) {
    reject('Exact source checks require a plan, reference snapshots, and composition events.');
  }

  for (const use of plan.referenceUses.filter(item => item.exact)) {
    const reference = references.find(item => item.id === use.referenceId);
    if (!reference || reference.reviewState !== 'confirmed') reject('The exact source is not the reviewed reference.');
    if (reference.kind === 'lyrics') continue;
    if (!['midi', 'abc', 'confirmed_transcription'].includes(reference.kind)) reject('This reference type cannot supply exact musical events.');
    if (!Array.isArray(use.placements) || !use.placements.length) reject('An exact musical source needs reviewed note ranges and destination placements.');

    const source = sourceEvents(reference);
    if (!source.length) reject('The confirmed exact source contains no imported musical events.');
    for (const [placementIndex, placement] of use.placements.entries()) {
      const sourceStart = rational(placement.sourceStartBeat, `placement ${placementIndex} source start`);
      const sourceEnd = rational(placement.sourceEndBeat, `placement ${placementIndex} source end`);
      const targetStart = rational(placement.startBeat, `placement ${placementIndex} target start`);
      if (sourceStart[0] < 0n || sourceEnd[0] < 0n || targetStart[0] < 0n || compare(sourceEnd, sourceStart) <= 0) {
        reject('An exact source range and destination must use non-negative beats and positive duration.');
      }
      const targetEnd = add(targetStart, subtract(sourceEnd, sourceStart));

      const selected = [];
      const lockMidiVelocity = reference.kind === 'midi';
      for (const [eventIndex, event] of source.entries()) {
        if (!event || typeof event !== 'object') reject(`The confirmed source event ${eventIndex} is malformed.`);
        const time = eventTime(event, 'source', eventIndex);
        if (!overlapping(time.start, time.end, sourceStart, sourceEnd)) continue;
        if (compare(time.start, sourceStart) < 0 || compare(time.end, sourceEnd) > 0) {
          reject('An exact source event crosses the selected source range boundary.');
        }
        selected.push({ event, ...time });
      }
      if (!selected.length) reject('An exact source placement selected no musical events.');

      const expected = new Map();
      const expectedRests = new Map();
      for (const item of selected) {
        const targetEventStart = add(targetStart, subtract(item.start, sourceStart));
        for (const atom of eventAtoms(item.event, 'A confirmed source event', { source: true, lockMidiVelocity })) {
          const key = atomKey(targetEventStart, item.duration, atom);
          if (atom.kind === 'rest') addCount(expectedRests, key);
          else addCount(expected, key);
        }
      }

      const actual = new Map();
      const actualRests = new Map();
      for (const [eventIndex, event] of composition.events.entries()) {
        if (event?.occurrenceId !== placement.occurrenceId || event?.partId !== placement.partId) continue;
        const time = eventTime(event, 'composition', eventIndex);
        if (!overlapping(time.start, time.end, targetStart, targetEnd)) continue;
        if (event.kind === 'rest') {
          // Explicit rests may fill silent gaps in a symbolic score. Preserve
          // source-authored rests exactly, while allowing rests added only to
          // encode silence between imported MIDI/ABC notes.
          const key = atomKey(time.start, time.duration, { kind: 'rest' });
          if ((expectedRests.get(key) ?? 0) > 0) addCount(actualRests, key);
          continue;
        }
        if (compare(time.start, targetStart) < 0 || compare(time.end, targetEnd) > 0) {
          reject('A composition event crosses the destination range of locked source material.');
        }
        for (const atom of eventAtoms(event, 'A destination event', { lockMidiVelocity })) addCount(actual, atomKey(time.start, time.duration, atom));
      }

      if (!compareCounts(expected, actual)) reject('The composition changed the exact source event pitch, kind, MIDI velocity, onset, duration, or multiplicity.');
      if (!compareCounts(expectedRests, actualRests)) reject('An explicit rest in the exact source changed.');
    }
  }
  return true;
}
