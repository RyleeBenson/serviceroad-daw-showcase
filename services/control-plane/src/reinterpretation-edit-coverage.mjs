import { HttpError, stableJson } from './domain.mjs';
import { selectReinterpretationDraft } from './composition-reinterpretation-draft.mjs';

const same = (a, b) => stableJson(a ?? null) === stableJson(b ?? null);
const fail = (detail) => { throw new HttpError(409, 'reinterpretation_edit_not_transmitted',
  `${detail} are saved, but this generation path does not transmit those changes. The original and edited alternatives remain available; no recording was generated as though it performed the edit.`); };

/** An explicit editor save is musical intent, even when the following button
 * request only says "Generate this alternative". Compare to original authored
 * material, so a later supported edit cannot conceal an earlier ignored one. */
export function assertReinterpretationEditCoverage({ selected, parentDocument, coverage }) {
  if (!selected.draft.editSource) return;
  let original = selected.draft;
  const seen = new Set();
  while (original.editSource) {
    if (seen.has(original.id)) fail('The alternative edit relationships');
    seen.add(original.id);
    original = selectReinterpretationDraft(parentDocument, {
      draftId: original.editSource.draftId,
      materialSha256: original.editSource.materialSha256
    }).draft;
  }
  const before = original.composition, after = selected.draft.composition;
  const parts = new Map((coverage?.parts ?? []).map(part => [part.partId, part]));
  const voices = new Map((coverage?.authoredVoiceProjections ?? []).map(part => [part.partId, new Set(part.voiceIds)]));
  const oldEvents = new Map(before.events.map(event => [event.id, event]));
  const newEvents = new Map(after.events.map(event => [event.id, event]));
  const encodedFields = new Set(['id', 'partId', 'voiceId', 'occurrenceId', 'kind', 'midi', 'startBeat', 'durationBeats']);
  for (const id of new Set([...oldEvents.keys(), ...newEvents.keys()])) {
    const oldEvent = oldEvents.get(id), newEvent = newEvents.get(id);
    if (same(oldEvent, newEvent)) continue;
    for (const event of [oldEvent, newEvent].filter(Boolean)) {
      const part = parts.get(event.partId), selectedVoices = voices.get(event.partId);
      if (part?.delivery !== 'native_melody_conditioning'
          || selectedVoices && !selectedVoices.has(event.voiceId)
          || event === newEvent && !part.transmittedEventIds.includes(event.id)) {
        fail(`The written edits to ${part?.name ?? event.partId}`);
      }
    }
    // A newly inserted/deleted note carries editor defaults too. Its presence,
    // pitch and timing are transmitted; defaults do not establish a separate
    // request to control velocity. Changes to a retained event's ignored
    // controls are explicit and must never be passed off as audible edits.
    if (oldEvent && newEvent) for (const field of new Set([...Object.keys(oldEvent), ...Object.keys(newEvent)])) {
      if (!encodedFields.has(field) && !same(oldEvent[field], newEvent[field])) fail(`The ${field} edits`);
    }
  }
  const oldHarmony = new Map(before.harmony.map(event => [event.id, event]));
  const newHarmony = new Map(after.harmony.map(event => [event.id, event]));
  const harmonyFields = new Set(['id', 'occurrenceId', 'symbol', 'startBeat', 'durationBeats']);
  for (const id of new Set([...oldHarmony.keys(), ...newHarmony.keys()])) {
    const oldEvent = oldHarmony.get(id), newEvent = newHarmony.get(id);
    for (const field of new Set([...Object.keys(oldEvent ?? {}), ...Object.keys(newEvent ?? {})])) {
      if (!harmonyFields.has(field) && !same(oldEvent?.[field], newEvent?.[field])) fail(`The harmony ${field} edits`);
    }
  }
}
