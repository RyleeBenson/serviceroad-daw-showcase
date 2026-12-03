import { sha256Hex, stableJson } from './domain.mjs';
const hash = value => sha256Hex(stableJson(value));
const cmp = (a, b) => {
  const delta = BigInt(a.n) * BigInt(b.d) - BigInt(b.n) * BigInt(a.d);
  return delta < 0n ? -1 : delta > 0n ? 1 : 0;
};
const end = event => ({ n: BigInt(event.startBeat.n) * BigInt(event.durationBeats.d) + BigInt(event.durationBeats.n) * BigInt(event.startBeat.d),
  d: BigInt(event.startBeat.d) * BigInt(event.durationBeats.d) });

export const NATIVE_SCORE_AUTHORING_GUIDANCE = "Retain the requested complete rich score and its genuine chord attacks, supporting voices, percussion, gaps and dynamics. This app currently qualifies a limited native audio interpretation: one already-authored monophonic instrumental voice and optional vocal voice, with a strict chord-symbol vocabulary. If musically appropriate, declare the intended lead voice first within each part and occurrence; do not remove chord tones or rewrite valid chord attacks merely to make that voice native-compatible. A chord-only primary guitar cannot silently become a bass-led interpretation. Pedal descriptors, fifth-only chord symbols such as C5, and harmonic gaps are not yet supported or verified by this app's qualified native harmony path; retain them and report the audio limitation instead of substituting major chords, filling gaps or omitting essential harmony. Equal long/short groove ratios are mathematically straight timing; nonidentity groove and unsupported timing remain retained, unsupported controls. These audio limits are not canonical composition validation rules.";

/** This is a proof of a mathematical identity, not a quantization or groove edit.
 * Every retained segment must be exactly n/d = 1, with valid positive integers. */
export function identityGrooveProjection(grooveMap = []) {
  if (!Array.isArray(grooveMap)) return null;
  if (!grooveMap.length) return null;
  if (grooveMap.some(item => !Number.isSafeInteger(item?.longShortRatio?.n)
      || !Number.isSafeInteger(item?.longShortRatio?.d) || item.longShortRatio.n <= 0
      || item.longShortRatio.d <= 0 || item.longShortRatio.n !== item.longShortRatio.d)) return null;
  const body = { version: 'exact-identity-groove-projection-v1', sourceGrooveMap: structuredClone(grooveMap),
    sourceGrooveMapSha256: hash(grooveMap), transformation: 'omit_identity_warp_only', timingChanged: false,
    proof: 'every_effective_long_short_ratio_is_exactly_one' };
  return { ...body, sha256: hash(body) };
}

/** Select only the already-authored leading voice, never a chord member or a
 * substitute part. Declaration order is stable source material. */
export function authoredLeadingVoiceProjection(timeline, partId) {
  const part = timeline.parts.find(item => item.id === partId);
  if (!part || !['pitched', 'vocal'].includes(part.kind)) return null;
  const sourceEvents = timeline.events.filter(event => event.partId === partId);
  if (!sourceEvents.length) return null;
  const occurrenceIds = [...new Set(sourceEvents.map(event => event.occurrenceId))];
  const voiceIds = occurrenceIds.map(occurrenceId => timeline.voices.find(voice => voice.partId === partId && voice.occurrenceId === occurrenceId)?.id);
  if (voiceIds.some(id => !id)) return null;
  const chosen = new Set(voiceIds), events = sourceEvents.filter(event => chosen.has(event.voiceId))
    .sort((a, b) => cmp(a.startBeat, b.startBeat) || a.id.localeCompare(b.id));
  let previous = null;
  for (const event of events) {
    if (!['note', 'rest'].includes(event.kind) || previous && cmp(event.startBeat, end(previous)) < 0) return null;
    previous = event;
  }
  if (!events.some(event => event.kind === 'note')) return null;
  const body = { version: 'authored-leading-voice-projection-v1', sourceTimelineSha256: hash(timeline), partId,
    selectionPolicy: 'first_declared_voice_per_authored_occurrence', voiceIds, eventIds: events.map(event => event.id),
    omittedEventIds: sourceEvents.filter(event => !chosen.has(event.voiceId)).map(event => event.id),
    sourceNotesChanged: false, chordMembersExtracted: false, wholePartPerformed: false };
  return { ...body, sha256: hash(body) };
}

export function validateAuthoredVoiceProjections(timeline, selectedPartIds, projections) {
  if (!Array.isArray(projections) || projections.length !== selectedPartIds.length
    || new Set(projections.map(item => item.partId)).size !== projections.length) throw new Error('Native voice selection requires one exact source-bound projection per selected part.');
  for (const partId of selectedPartIds) {
    const saved = projections.find(item => item.partId === partId), exact = authoredLeadingVoiceProjection(timeline, partId);
    if (!exact || stableJson(saved) !== stableJson(exact)) throw new Error('The requested leading voice differs from its actual authored notes, declaration order or source timeline.');
  }
  return projections;
}
