// Only these read-only histories exist in the isolated staged-production fixture.
// It never admits producer inference or arrangement rendering.
export function readProductionStageComponentFixture({ method, pathname, songId }) {
  if (method !== 'GET') return null;
  const base = `/control/v1/songs/${encodeURIComponent(songId)}`;
  if (pathname === `${base}/production-decisions/history`) return { attempts: [], cursor: null, partial: false, activeAttemptId: null };
  if (pathname === `${base}/arrangement/render-jobs`) return { jobs: [], cursor: null, partial: false };
  return null;
}
