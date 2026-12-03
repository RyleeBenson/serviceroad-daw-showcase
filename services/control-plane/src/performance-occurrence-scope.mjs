import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { renderedFrame, midiRational, midiAdd } from './composition-timing.mjs';
const hash = value => sha256Hex(stableJson(value));
/** Exact selection of already-written material, never a cropped render or new
 * composition. All positions remain on the existing global musical clock. */
export function buildPartOccurrencePerformanceScope({ partId, occurrence, clock, events, voices, lyrics, sampleRateHz }) {
  if (!occurrence || typeof partId !== 'string' || !partId || !Array.isArray(events) || !events.length
      || events.some(event => event.partId !== partId || event.occurrenceId !== occurrence.id)
      || voices.some(voice => voice.partId !== partId || voice.occurrenceId !== occurrence.id)
      || lyrics.some(lyric => lyric.placements.some(placement => placement.partId !== partId || placement.occurrenceId !== occurrence.id))) {
    throw new HttpError(409, 'performance_occurrence_scope_invalid', 'Select the exact already-written part and occurrence; no unrelated notes can be admitted or cut away.');
  }
  const endBeat = midiAdd(midiRational(occurrence.startBeat), midiRational(occurrence.durationBeats));
  const body = { version: 'part-occurrence-performance-scope-v1', partId, occurrenceId: occurrence.id,
    startBeat: structuredClone(occurrence.startBeat), durationBeats: structuredClone(occurrence.durationBeats),
    startFrame: renderedFrame(clock, occurrence.startBeat, sampleRateHz), endFrame: renderedFrame(clock, endBeat, sampleRateHz), sampleRateHz,
    scopeEventsSha256: hash(events), scopeVoicesSha256: hash(voices), scopeLyricsSha256: hash(lyrics) };
  if (body.endFrame <= body.startFrame) throw new HttpError(409, 'performance_occurrence_scope_invalid', 'The selected occurrence must have a positive exact render extent.');
  return { ...body, scopeSha256: hash(body) };
}
