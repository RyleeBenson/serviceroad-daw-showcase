/** Browser visibility only; callers still own durable pending-work state. */
export function isPollingVisible() { return typeof document === 'undefined' || document.visibilityState !== 'hidden'; }
export function watchPollingVisibility(resume: () => void, pause: () => void) {
  const changed = () => { if (isPollingVisible()) resume(); else pause(); };
  document.addEventListener('visibilitychange', changed);
  return () => document.removeEventListener('visibilitychange', changed);
}
