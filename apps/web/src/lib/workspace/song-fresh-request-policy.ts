import type { SongConversationAction } from '$lib/control-api';
import { continuationOutstanding } from './audio-plan-continuation-observation.ts';

const same = (left: unknown, right: unknown): boolean => typeof left === 'string' && typeof right === 'string'
  && left.length > 0 && left.toLowerCase() === right.toLowerCase();
const identifier = (value: unknown): boolean => typeof value === 'string' && value.trim() === value && value.length > 0;
const sha256 = (value: unknown): boolean => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const executing = (status: string | null | undefined): boolean => ['prepared', 'queued', 'running', 'outcome_unknown', 'recovery_required', 'interrupted', 'cancel_requested'].includes(status ?? '');
const terminal = (status: string | null | undefined): boolean => ['succeeded', 'completed', 'failed', 'cancelled', 'blocked', 'kept'].includes(status ?? '');

/** The server verifies retained bytes and current execution before projecting
 * this observation. The browser checks its exact scope, never infers completion
 * from canContinue=false, an error label, or the passage of time. */
export function hasObservedAuthoringTerminal(action: SongConversationAction, songId: string): boolean {
  const observed = action.terminalObservation;
  if (action.kind !== 'audio_plan' || action.status !== 'outcome_unknown' || action.canContinue !== false
    || action.error?.code !== 'composer_incomplete' || !same(action.songId, songId)
    || !observed || observed.version !== 'song-authoring-terminal-observation-v1'
    || observed.kind !== 'composer_output_limit_terminal' || observed.observationOnly !== true || observed.outstandingExecution !== false
    || !same(observed.songId, songId) || !same(observed.actionId, action.id)
    || !identifier(action.activeStepId) || observed.activeStepId !== action.activeStepId
    || !identifier(observed.attemptId) || !identifier(observed.responseId)
    || !sha256(observed.requestSha256) || !sha256(observed.recordSha256) || !sha256(observed.evidenceSha256)
    || continuationOutstanding(action)) return false;

  return !hasOutstandingChildExecution(action, observed.activeStepId);
}

// A terminal authoring unit is not proof that some other child has stopped.
// Only its exact observed step may retain a historical running/unknown label.
// Apply this check to every other action too, even a terminal-labelled parent.
function hasOutstandingChildExecution(action: SongConversationAction, observedStepId?: string): boolean {
  if (action.steps?.some(step => step.id !== observedStepId && executing(step.status))
    || action.children?.some(child => executing(child.status))
    || executing(action.sourceSoundRecovery?.candidate?.status)
    || executing(action.sourceSoundReview?.preview?.status)
    || action.sourceSoundReview?.previews?.some(preview => executing(preview.status))) return true;
  const child = action.childExecution;
  if (child && (child.observation !== 'available' || !terminal(child.generationStatus)
    || child.jobId && !terminal(child.jobStatus))) return true;
  const transcription = action.transcriptionObservation;
  if (transcription && (!terminal(transcription.status) || transcription.observationPending === true
    || transcription.execution?.observationPending === true || executing(transcription.execution?.status))) return true;
  return false;
}

/** For a separately initiated fresh Simple request. This function never
 * mutates work or grants execution authority to an existing action. */
export function blocksFreshSongAudioRequest(action: SongConversationAction, songId: string): boolean {
  if (!same(action.songId, songId) || continuationOutstanding(action)) return true;
  if (action.status === 'outcome_unknown') return !hasObservedAuthoringTerminal(action, songId);
  return ['prepared', 'queued', 'running'].includes(action.status) || hasOutstandingChildExecution(action);
}

/** Other saved actions block a selected Plan's Continue unless their exact
 * server observation proves terminal authoring with no outstanding execution.
 * This is only a sibling guard: the selected action still needs its own current
 * server canContinue, owner/revision preflight and settled continuation. */
export function blocksSiblingSongAudioContinuation(action: SongConversationAction, songId: string): boolean {
  return blocksFreshSongAudioRequest(action, songId);
}
