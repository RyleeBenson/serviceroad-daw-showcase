import { HttpError, requireUuid } from './domain.mjs';

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

/** A saved output owns the continuation identity. A performed part or mix need
 * not have a ConversationAudioAction. Older saved outputs can omit the sidecar;
 * reading them must neither invent an action nor rewrite the retained journal. */
export function audioPlanStepChildActionId(saved) {
  const output = saved?.output;
  const ids = [output?.childActionId, saved?.action?.id, saved?.childActionId];
  if (output) {
    requireUuid(output.childActionId, 'output.childActionId');
    ids.push(saved.rawOutput?.childActionId);
    // The musical working journal may contain a later unselected preview;
    // only this saved output and its own retained identities name the choice.
  }
  const present = ids.filter(id => id !== undefined && id !== null);
  if (!present.length) return null;
  const childActionId = requireUuid(present[0], 'step.childActionId');
  if (present.some(id => !same(id, childActionId))) {
    throw new HttpError(409, 'audio_plan_output_identity_changed', 'The saved step and its retained output have different child identities.');
  }
  return childActionId;
}
