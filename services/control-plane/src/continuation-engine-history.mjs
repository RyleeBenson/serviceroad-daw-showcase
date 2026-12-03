import { CONTINUATION_ENGINE, continuationHash } from './continuation-contract.mjs';

const terminal = new Set(['completed', 'failed', 'cancelled']);
// Exact pre-prefix-budget engine, evidenced by the retained dse package/runtime
// receipts. This grants historical readability only, never dispatch, recovery,
// verification or registration under a different engine. Add versions explicitly
// from reviewed release evidence; an arbitrary SHA-256 is not a known engine.
const historicalTerminalPins = new Set([
  '56c6c8d9d084330e4c680aa8b675a895c7b9a931ed6ca1cc9439e9cb181caa14'
]);
export function continuationJobUsesCurrentEngine(job) {
  return job?.enginePin === continuationHash(CONTINUATION_ENGINE);
}
export function continuationJobEngineReadable(job) {
  return continuationJobUsesCurrentEngine(job) || Boolean(job && terminal.has(job.status) && historicalTerminalPins.has(job.enginePin));
}
