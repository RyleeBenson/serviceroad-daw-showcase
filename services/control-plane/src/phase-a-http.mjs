import { Agent, fetch } from 'undici';

// Fetch and its per-request dispatcher must come from the same Undici version.
// Node 22's bundled fetch cannot dispatch through the installed Undici 8 Agent.
export const phaseAHttpFetch = fetch;
export function createPhaseAHttpDispatcher(timeoutMs) {
  return new Agent({ headersTimeout: timeoutMs + 30000, bodyTimeout: timeoutMs + 30000 });
}
