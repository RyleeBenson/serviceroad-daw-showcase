import type { SongConversationAction, SongConversationActionsList, SongPlanAuditions } from './control-api';

type HistoryPage = {
  version: 'conversation-audio-history-page-v1'; snapshotSha256: string;
  offset: number; total: number; complete: boolean; nextCursor: string | null;
  songId: string; actionIds: string[];
};
type Section = NonNullable<SongPlanAuditions>['sections'][number];
type SectionObservation = { candidates: string[]; projected: string[] };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
function fail(): never { throw new Error('Saved conversation history is incomplete or changed. Refresh this Song before continuing.'); }
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function ids(value: unknown, unique = true): value is string[] {
  return Array.isArray(value) && value.every(id => typeof id === 'string' && uuid.test(id))
    && (!unique || new Set(value.map(id => id.toLowerCase())).size === value.length);
}
// Compare JSON structurally, including retained fields outside the public TS
// projection (for example checkpoint document hashes), without key-order drift.
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (object(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  const encoded = JSON.stringify(value);
  if (encoded === undefined || typeof value === 'number' && !Number.isFinite(value)) return fail();
  return encoded;
}
function sectionInvariant(section: Section) {
  const { actionIds, state, scopeChanged, ...fixed } = section;
  return fixed;
}
function validateAuditions(value: unknown): asserts value is SongPlanAuditions | null {
  if (value === null) return;
  if (!object(value) || typeof value.revisionId !== 'string' || !uuid.test(value.revisionId)
      || !Array.isArray(value.sections) || value.checkpoint !== null && !object(value.checkpoint)) fail();
  const seen = new Set<string>();
  for (const section of value.sections) {
    if (!object(section) || typeof section.occurrenceId !== 'string' || !section.occurrenceId
        || seen.has(section.occurrenceId) || typeof section.name !== 'string'
        || !ids(section.actionIds) || !ids(section.keptActionIds) || !ids(section.keptClipIds, false)
        || !['planned', 'audition_saved', 'kept'].includes(String(section.state))
        || typeof section.scopeChanged !== 'boolean') fail();
    seen.add(section.occurrenceId);
  }
  stable(value);
}
const ranks = { planned: 0, audition_saved: 1, kept: 2 } as const;

/** One complete authenticated history, or an error. No incremental publication,
 * cache, automatic restart, or concurrent page reads. A legacy response without
 * a page envelope fails closed rather than being mistaken for complete history. */
export async function readAllSongConversationActions(
  songId: string, fetchPage: (cursor: string | null) => Promise<unknown>
): Promise<SongConversationActionsList> {
  if (!uuid.test(songId)) fail();
  const actions: SongConversationAction[] = [], cursors = new Set<string>();
  const sectionObservations: SectionObservation[][] = [];
  let cursor: string | null = null, firstPage: HistoryPage | null = null;
  let auditions: SongPlanAuditions | null | undefined, auditionInvariant: string | undefined;
  for (;;) {
    // Snapshot the fetched value before another await; never mutate a caller's
    // page or allow its later reuse to rewrite an already validated prefix.
    const response: unknown = structuredClone(await fetchPage(cursor));
    if (!object(response) || !object(response.page) || !Array.isArray(response.actions)
        || !Array.isArray(response.pendingRequests) || !Array.isArray(response.terminalRequests)
        || !Array.isArray(response.proposalRequests)) fail();
    const raw = response.page;
    if (raw.version !== 'conversation-audio-history-page-v1'
        || typeof raw.snapshotSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(raw.snapshotSha256)
        || typeof raw.songId !== 'string' || !sameId(raw.songId, songId)
        || !Number.isSafeInteger(raw.offset) || !Number.isSafeInteger(raw.total)
        || Number(raw.total) < 0 || raw.offset !== actions.length || !ids(raw.actionIds)
        || raw.actionIds.length !== raw.total || typeof raw.complete !== 'boolean'
        || raw.nextCursor !== null && (typeof raw.nextCursor !== 'string' || !raw.nextCursor
          || raw.nextCursor.length > 16384 || /[\u0000-\u001f\u007f]/.test(raw.nextCursor))) fail();
    const page = raw as unknown as HistoryPage;
    if (firstPage && (page.snapshotSha256 !== firstPage.snapshotSha256 || page.songId !== firstPage.songId
        || page.total !== firstPage.total || stable(page.actionIds) !== stable(firstPage.actionIds))) fail();
    firstPage ??= page;
    if (page.offset > page.total || response.actions.length !== Math.min(1, page.total - page.offset)
        || page.complete !== (page.offset + response.actions.length === page.total)
        || page.complete !== (page.nextCursor === null)) fail();
    const pageActions: SongConversationAction[] = [];
    for (const [index, action] of response.actions.entries()) {
      if (!object(action) || action.id !== page.actionIds[page.offset + index]
          || typeof action.songId !== 'string' || !sameId(action.songId, songId)) fail();
      pageActions.push(action as SongConversationAction);
    }
    validateAuditions(response.planAuditions);
    const currentAuditions = response.planAuditions;
    const invariant = stable(currentAuditions === null ? null : {
      ...currentAuditions, sections: currentAuditions.sections.map(sectionInvariant)
    });
    if (auditionInvariant !== undefined && invariant !== auditionInvariant) fail();
    auditionInvariant = invariant;
    if (auditions === undefined) {
      auditions = structuredClone(currentAuditions);
      if (auditions) for (const section of auditions.sections) { section.actionIds = []; sectionObservations.push([]); }
    }
    if (auditions && currentAuditions) for (const [index, section] of currentAuditions.sections.entries()) {
      const merged = auditions.sections[index];
      if (ranks[section.state] > ranks[merged.state]) merged.state = section.state;
      merged.scopeChanged ||= section.scopeChanged;
      sectionObservations[index].push({ candidates: pageActions.filter(action => action.planScope?.occurrenceId === section.occurrenceId).map(action => action.id), projected: section.actionIds });
    }
    actions.push(...pageActions);
    if (page.complete) {
      if (actions.length !== page.total || stable(actions.map(action => action.id)) !== stable(page.actionIds)) fail();
      if (auditions) for (const [index, section] of auditions.sections.entries()) {
        const observations = sectionObservations[index], materialIds = new Map<string, string>();
        for (const observed of observations) for (const id of observed.projected) {
          if (!observed.candidates.some(candidate => sameId(candidate, id))) materialIds.set(id.toLowerCase(), id);
        }
        // The backend appends at most the canonical document's material parent.
        // Its repeated appearance on unrelated pages must not reorder candidates.
        if (materialIds.size > 1) fail();
        const materialId = materialIds.values().next().value as string | undefined;
        for (const observed of observations) {
          const expected = [...observed.candidates];
          if (materialId && !expected.some(id => sameId(id, materialId))) expected.push(materialId);
          if (stable(expected.map(id => id.toLowerCase())) !== stable(observed.projected.map(id => id.toLowerCase()))) fail();
        }
        section.actionIds = actions.filter(action => action.planScope?.occurrenceId === section.occurrenceId).map(action => action.id);
        if (materialId && !section.actionIds.some(id => sameId(id, materialId))) {
          section.actionIds.push(actions.find(action => action.kind === 'audio_plan' && sameId(action.id, materialId))?.id ?? materialId);
        }
      }
      return { actions, planAuditions: auditions ?? null,
        pendingRequests: response.pendingRequests as SongConversationActionsList['pendingRequests'],
        terminalRequests: response.terminalRequests as SongConversationActionsList['terminalRequests'],
        proposalRequests: response.proposalRequests as SongConversationActionsList['proposalRequests'] };
    }
    if (page.nextCursor === null || cursors.has(page.nextCursor)) fail();
    cursors.add(page.nextCursor); cursor = page.nextCursor;
  }
}
