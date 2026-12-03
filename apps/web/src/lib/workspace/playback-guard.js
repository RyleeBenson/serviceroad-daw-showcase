/**
 * Prepare and start one playback request only while it still owns the active
 * selection. The caller supplies the generation/source check and cleanup so
 * this can be exercised without a browser or audio engine.
 *
 * @template T
 * @param {() => boolean} isCurrent
 * @param {() => Promise<T>} prepare
 * @param {(prepared: T) => Promise<unknown>} start
 * @param {(prepared: T) => void | Promise<void>} discard
 * @returns {Promise<boolean>} whether the request remained current through start
 */
export async function prepareAndStartIfCurrent(isCurrent, prepare, start, discard) {
  if (!isCurrent()) return false;

  const prepared = await prepare();
  if (!isCurrent()) {
    await discard(prepared);
    return false;
  }

  await start(prepared);
  if (!isCurrent()) {
    await discard(prepared);
    return false;
  }

  return true;
}
