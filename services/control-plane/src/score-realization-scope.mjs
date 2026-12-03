import { identityGrooveProjection } from './native-score-projection.mjs';
import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { midiRational, midiAdd, midiSub, midiCmp, renderedSeconds } from './composition-timing.mjs';
const hash = value => sha256Hex(stableJson(value));
const fail = message => { throw new HttpError(409, 'conversation_score_projection_unavailable', message); };
const cmp = (a, b) => midiCmp(midiRational(a), midiRational(b));
const pub = value => {
  const n = Number(value.n), d = Number(value.d);
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || n < 0 || d < 1) fail('The selected exact timing exceeds supported integer coordinates.');
  return { n, d };
};
const sub = (a, b) => pub(midiSub(midiRational(a), midiRational(b)));
const add = (a, b) => pub(midiAdd(midiRational(a), midiRational(b)));

/** Derived native input view only. The complete source composition remains in
 * its snapshot; nothing outside the selected occurrence is deleted or muted. */
export function scopeScoreRealizationTimeline(timeline, selection) {
  if (!selection || Object.keys(selection).some(key => !['occurrenceId', 'partIds'].includes(key))
    || typeof selection.occurrenceId !== 'string' || !Array.isArray(selection.partIds)
    || new Set(selection.partIds).size !== selection.partIds.length) fail('A scoped score audition requires an exact occurrence and part selection.');
  const occurrence = timeline.occurrences.find(item => item.id === selection.occurrenceId);
  if (!occurrence) fail('The selected occurrence is missing from the saved score.');
  const start = occurrence.startBeat, stop = add(start, occurrence.durationBeats);
  const partIds = selection.partIds.length ? selection.partIds : [...new Set(timeline.events.filter(event => event.occurrenceId === occurrence.id).map(event => event.partId))];
  if (!partIds.length || partIds.some(id => !timeline.parts.some(part => part.id === id))) fail('The selected authored parts no longer exist.');
  const selected = new Set(partIds);
  const events = timeline.events.filter(event => event.occurrenceId === occurrence.id && selected.has(event.partId));
  if (!events.length || events.some(event => cmp(event.startBeat, start) < 0 || cmp(add(event.startBeat, event.durationBeats), stop) > 0)) fail('The selected occurrence crosses authored events. No note was clipped or extended.');
  const initialMeter = timeline.meterMap.filter(item => cmp(item.atBeat, start) <= 0).at(-1);
  const offset = sub(start, initialMeter.atBeat);
  if ((BigInt(offset.n) * BigInt(initialMeter.denominator)) % (BigInt(offset.d) * BigInt(initialMeter.numerator) * 4n) !== 0n) fail('This native audition requires an existing meter-aligned occurrence boundary; no pickup was padded.');
  const identityGroove = identityGrooveProjection(timeline.grooveMap);
  if (timeline.grooveMap?.length && !identityGroove) fail('This score contains authored groove timing; its exact selected phase is not connected to this native adapter.');
  const map = values => [{ ...structuredClone(values.filter(item => cmp(item.atBeat, start) <= 0).at(-1)), atBeat: { n: 0, d: 1 } },
    ...values.filter(item => cmp(item.atBeat, start) > 0 && cmp(item.atBeat, stop) < 0).map(item => ({ ...structuredClone(item), atBeat: sub(item.atBeat, start) }))];
  const harmony = timeline.harmony.filter(item => cmp(item.startBeat, stop) < 0 && cmp(add(item.startBeat, item.durationBeats), start) > 0);
  if (harmony.some(item => cmp(item.startBeat, start) < 0 || cmp(add(item.startBeat, item.durationBeats), stop) > 0)) fail('The occurrence boundary crosses a written harmony span. No chord was silently clipped.');
  const eventIds = new Set(events.map(event => event.id));
  const scoped = { ...structuredClone(timeline), parts: timeline.parts.filter(part => selected.has(part.id)),
    occurrences: [{ ...structuredClone(occurrence), startBeat: { n: 0, d: 1 } }],
    voices: timeline.voices.filter(voice => voice.occurrenceId === occurrence.id && selected.has(voice.partId)),
    events: events.map(event => ({ ...structuredClone(event), startBeat: sub(event.startBeat, start) })),
    harmony: harmony.map(item => ({ ...structuredClone(item), startBeat: sub(item.startBeat, start) })),
    tempoMap: map(timeline.tempoMap), meterMap: map(timeline.meterMap), grooveMap: [], durationBeats: structuredClone(occurrence.durationBeats),
    lyrics: timeline.lyrics.map(reference => ({ ...structuredClone(reference), placements: reference.placements
      .filter(placement => placement.occurrenceId === occurrence.id && selected.has(placement.partId))
      .map(placement => ({ ...structuredClone(placement), startBeat: sub(placement.startBeat, start), endBeat: sub(placement.endBeat, start) })) })).filter(reference => reference.placements.length),
    ending: timeline.ending.occurrenceId === occurrence.id ? structuredClone(timeline.ending)
      : { occurrenceId: occurrence.id, intent: `Standalone audition boundary; parent continuation remains: ${occurrence.transitionIntent || 'as saved'}`, evidence: 'selected_passage_boundary_not_parent_song_ending' },
    lineage: timeline.lineage.filter(item => eventIds.has(item.eventId)),
    interpretationWarnings: [...timeline.interpretationWarnings, 'This is an exact selected-occurrence input view. The full saved Song and its ending remain unchanged; native audio adherence is unverified.'] };
  scoped.durationSeconds = pub(midiRational(renderedSeconds(scoped, scoped.durationBeats)));
  const proof = { version: 'native-occurrence-view-v1', occurrenceId: occurrence.id, selectedPartIds: partIds,
    sourceTimelineSha256: hash(timeline), ...(identityGroove ? { identityGrooveProjection: identityGroove } : {}), sourceStartBeat: structuredClone(start), sourceDurationBeats: structuredClone(occurrence.durationBeats),
    selectedEventIds: events.map(event => event.id), coordinateTransform: 'subtract_parent_occurrence_start_exactly', fullSongPerformed: false };
  return { timeline: scoped, scopeProof: { ...proof, sha256: hash(proof) } };
}
