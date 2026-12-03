import { config } from './config.mjs';
import { assertProviderDispatchEnabled } from './provider-dispatch.mjs';

/** Schedule a recovery scan even if a SQL COMMIT acknowledgment is uncertain.
 * No readback or response formatting may sit between persistence and this kick.
 * A failed transaction may cause an empty scan; it must not strand a committed job.
 */
export async function persistWithQueueWake(persist, notifyWorker, settings = config) {
  assertProviderDispatchEnabled(settings);
  let result, workerWake;
  try { result = await persist(); }
  finally {
    try { workerWake = await notifyWorker(); }
    catch {
      // The production notifier retains its own retry loop. Preserve the original
      // SQL error if a caller's notification implementation itself is unavailable.
      workerWake = { state: 'unavailable', pending: true, lastError: 'notify_unavailable' };
      process.stderr.write('worker_wake_pending=1 reason=notify_unavailable\n');
    }
  }
  return { result, workerWake };
}
