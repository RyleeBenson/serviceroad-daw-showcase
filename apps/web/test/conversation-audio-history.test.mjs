// Isolated complete-history contract checks; no network, services or build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { readAllSongConversationActions } from '../src/lib/conversation-audio-history.ts';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const songId = id(1), revisionId = id(2), materialId = id(50), snapshotSha256 = 'a'.repeat(64);
const copy = value => structuredClone(value);
const action = (n, occurrenceId = 'verse', extra = {}) => ({ id: id(n), songId, kind: 'generate_recording', status: 'prepared',
  ...(occurrenceId ? { planScope: { occurrenceId, scopeSha256: `scope:${occurrenceId}` } } : {}), ...extra });

// Execute the actual server aggregation function with isolated scope/evidence
// readers, so its ordering/material-parent semantics remain the reference.
const stateSource = await readFile(new URL('../../../services/control-plane/src/plan-audition-state.mjs', import.meta.url), 'utf8');
const functionSource = stateSource.slice(stateSource.indexOf('export function planAuditionState('), stateSource.indexOf('export function makePlanAudioCheckpoint(')).replace(/^export /, '');
const planAuditionState = vm.runInNewContext(`${functionSource}; planAuditionState`, {
  same: (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase(),
  bindPlanAuditionScope: (_document, occurrenceId) => ({ scopeSha256: `scope:${occurrenceId}` }),
  savedMaterialAuditionOccurrences: document => new Set(document.materialAuditions ?? []),
  hash: value => JSON.stringify(value), structuredClone
});
function plan({ material = materialId, hasMaterial = true, kept = false } = {}) {
  return { currentRevision: { id: revisionId, document: {
    audioPlan: { planId: material }, materialAuditions: hasMaterial ? ['verse'] : [],
    musicalPlan: { occurrences: [{ id: 'verse', name: 'Verse' }, { id: 'chorus', name: 'Chorus' }] },
    arrangement: { clips: kept ? [{ id: id(80), source: { assetId: id(81), sha256: 'b'.repeat(64) }, muted: false }] : [] },
    planAudio: { bindings: kept ? [{ actionId: id(82), occurrenceId: 'chorus', clipId: id(80), assetId: id(81), sha256: 'b'.repeat(64), scopeSha256: 'scope:chorus' }] : [], checkpoint: null }
  } } };
}
function pages(actions = [action(10), action(11), action(12)], savedPlan = plan()) {
  return Array.from({ length: Math.max(1, actions.length) }, (_, offset) => {
    const selected = actions.slice(offset, offset + 1), complete = offset + selected.length === actions.length;
    return { actions: copy(selected), planAuditions: copy(planAuditionState(savedPlan, selected)),
      pendingRequests: [{ id: id(90), version: offset }], terminalRequests: [{ id: id(91), version: offset }],
      proposalRequests: [{ id: id(92), status: offset === actions.length - 1 ? 'completed' : 'running' }],
      page: { version: 'conversation-audio-history-page-v1', snapshotSha256, songId, offset, total: actions.length,
        complete, nextCursor: complete ? null : `opaque cursor ${offset + 1}`, actionIds: actions.map(item => item.id) } };
  });
}
function loader(values) {
  const calls = [];
  return { calls, fetch: async cursor => { const index = calls.length; calls.push(cursor); return values[index]; } };
}
const failure = /history is incomplete or changed/;

test('serial complete load preserves all actions and exact server audition aggregation', async () => {
  const actions = [action(10, 'verse'), action(11, 'chorus', { output: { assetId: id(100) } }),
    action(12, 'verse', { planScope: { occurrenceId: 'verse', scopeSha256: 'old-scope' } }), action(50, null, { kind: 'audio_plan' })];
  const savedPlan = plan({ kept: true }), values = pages(actions, savedPlan), before = JSON.stringify(values), input = loader(values);
  const result = await readAllSongConversationActions(songId, input.fetch);
  assert.deepEqual(result.actions, actions);
  assert.deepEqual(result.planAuditions, copy(planAuditionState(savedPlan, actions)));
  assert.deepEqual(result.planAuditions.sections[0].actionIds, [id(10), id(12), materialId]);
  assert.equal(result.planAuditions.sections[0].scopeChanged, true);
  assert.deepEqual(result.pendingRequests, values.at(-1).pendingRequests);
  assert.deepEqual(result.terminalRequests, values.at(-1).terminalRequests);
  assert.deepEqual(result.proposalRequests, values.at(-1).proposalRequests);
  assert.deepEqual(input.calls, [null, 'opaque cursor 1', 'opaque cursor 2', 'opaque cursor 3']);
  assert.equal(JSON.stringify(values), before, 'caller-owned pages are unchanged');
  assert.equal(Object.hasOwn(result, 'page'), false);
});

test('material parent that is itself scoped does not jump ahead of later candidates', async () => {
  const actions = [action(10), action(50, 'verse', { kind: 'audio_plan' }), action(12)];
  const savedPlan = plan(), result = await readAllSongConversationActions(songId, loader(pages(actions, savedPlan)).fetch);
  assert.deepEqual(result.planAuditions, copy(planAuditionState(savedPlan, actions)));
  assert.deepEqual(result.planAuditions.sections[0].actionIds, actions.map(item => item.id));
});

test('distinct retained Keep bindings may reference the same clip without deduplicating history', async () => {
  const savedPlan = plan({ kept: true }), bindings = savedPlan.currentRevision.document.planAudio.bindings;
  bindings.push({ ...bindings[0], actionId: id(83) });
  const actions = [action(10), action(11)], result = await readAllSongConversationActions(songId, loader(pages(actions, savedPlan)).fetch);
  assert.deepEqual(result.planAuditions, copy(planAuditionState(savedPlan, actions)));
  assert.deepEqual(result.planAuditions.sections[1].keptActionIds, [id(82), id(83)]);
  assert.deepEqual(result.planAuditions.sections[1].keptClipIds, [id(80), id(80)]);
});

test('saved audition state is OR-merged rather than overwritten by the final planned page', async () => {
  const actions = [action(10, 'verse', { output: { assetId: id(100) } }), action(11)];
  const savedPlan = plan({ hasMaterial: false }), result = await readAllSongConversationActions(songId, loader(pages(actions, savedPlan)).fetch);
  assert.equal(result.planAuditions.sections[0].state, 'audition_saved');
  assert.deepEqual(result.planAuditions, copy(planAuditionState(savedPlan, actions)));
});

test('empty history, null Plan and one-action history complete without another fetch', async () => {
  for (const actions of [[], [action(10)]]) for (const savedPlan of [null, plan()]) {
    const input = loader(pages(actions, savedPlan)), result = await readAllSongConversationActions(songId, input.fetch);
    assert.deepEqual(result.actions, actions); assert.equal(input.calls.length, 1);
    assert.deepEqual(result.planAuditions, copy(planAuditionState(savedPlan, actions)));
  }
});

test('no complete result is exposed while a final page is delayed', async () => {
  const values = pages([action(10), action(11)]); let release, count = 0, delivered = false;
  const pending = new Promise(resolve => { release = resolve; });
  const result = readAllSongConversationActions(songId, async cursor => {
    count++; if (cursor === null) return values[0]; return pending;
  }).then(value => { delivered = true; return value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(count, 2); assert.equal(delivered, false);
  release(values[1]); assert.equal((await result).actions.length, 2); assert.equal(delivered, true);
});

test('a late HTTP error rejects the whole load with the original error and no partial success', async () => {
  const values = pages(), error = Object.assign(new Error('HTTP 409: snapshot changed'), { status: 409 });
  let count = 0, published = false;
  await assert.rejects(readAllSongConversationActions(songId, async () => {
    if (++count === 1) return values[0]; throw error;
  }).then(value => { published = true; return value; }), actual => actual === error);
  assert.equal(count, 2); assert.equal(published, false);
});

test('missing page envelope fails closed, including a complete-looking legacy response', async () => {
  const response = pages([action(10)])[0]; delete response.page;
  await assert.rejects(readAllSongConversationActions(songId, async () => response), failure);
});

test('all manifest, cursor, completeness, membership and offset inconsistencies fail closed', async t => {
  const mutations = {
    missing_page: p => delete p[1].page,
    missing_response: p => { p[1] = undefined; },
    wrong_version: p => { p[1].page.version = 'unknown'; },
    snapshot_changed: p => { p[1].page.snapshotSha256 = 'b'.repeat(64); },
    invalid_snapshot: p => { p[1].page.snapshotSha256 = 'not-a-hash'; },
    foreign_page: p => { p[1].page.songId = id(999); },
    foreign_action: p => { p[1].actions[0].songId = id(999); },
    foreign_member: p => { p[1].actions[0].id = id(999); },
    duplicate_action: p => { p[1].actions[0] = copy(p[0].actions[0]); },
    reordered_manifest: p => { p[1].page.actionIds.reverse(); },
    repeated_manifest_id: p => { for (const page of p) page.page.actionIds[1] = page.page.actionIds[0]; },
    repeated_case_variant_id: p => { for (const page of p) page.page.actionIds = [id(10), id(10).toUpperCase(), id(12)]; },
    total_changed: p => { p[1].page.total++; },
    offset_gap: p => { p[1].page.offset++; },
    offset_backwards: p => { p[1].page.offset = 0; },
    premature_completion: p => { p[1].page.complete = true; p[1].page.nextCursor = null; },
    false_final_incomplete: p => { p[2].page.complete = false; p[2].page.nextCursor = 'next'; },
    missing_next_cursor: p => { p[1].page.nextCursor = null; },
    missing_cursor_field: p => { delete p[1].page.nextCursor; },
    repeated_cursor: p => { p[1].page.nextCursor = p[0].page.nextCursor; },
    empty_cursor: p => { p[1].page.nextCursor = ''; },
    missing_action: p => { p[1].actions = []; },
    extra_action: p => { p[1].actions.push(copy(p[2].actions[0])); },
    missing_final_metadata: p => { delete p[2].proposalRequests; }
  };
  for (const [name, mutate] of Object.entries(mutations)) await t.test(name, async () => {
    const values = pages(); mutate(values);
    await assert.rejects(readAllSongConversationActions(songId, loader(values).fetch), failure);
  });
});

test('Plan revision, sections, checkpoint and canonical material membership remain invariant', async t => {
  const mutations = {
    revision: p => { p[1].planAuditions.revisionId = id(99); },
    null_plan: p => { p[1].planAuditions = null; },
    section_order: p => { p[1].planAuditions.sections.reverse(); },
    section_missing: p => { p[1].planAuditions.sections.pop(); },
    section_identity: p => { p[1].planAuditions.sections[0].occurrenceId = 'bridge'; },
    section_name: p => { p[1].planAuditions.sections[0].name = 'Changed'; },
    kept_ids: p => { p[1].planAuditions.sections[0].keptActionIds.push(id(99)); },
    kept_clips: p => { p[1].planAuditions.sections[0].keptClipIds.push(id(99)); },
    checkpoint: p => { p[1].planAuditions.checkpoint = { id: id(99), status: 'current' }; },
    duplicate_section: p => { p[1].planAuditions.sections.push(copy(p[1].planAuditions.sections[0])); },
    invalid_state: p => { p[1].planAuditions.sections[0].state = 'completed'; },
    nonboolean_scope: p => { p[1].planAuditions.sections[0].scopeChanged = 'false'; },
    omitted_candidate: p => { p[1].planAuditions.sections[0].actionIds.shift(); },
    foreign_candidate: p => { p[1].planAuditions.sections[0].actionIds[0] = id(99); },
    reordered_candidate_and_material: p => { p[1].planAuditions.sections[0].actionIds.reverse(); },
    changed_material: p => { p[1].planAuditions.sections[0].actionIds[1] = id(99); },
    missing_material: p => { p[1].planAuditions.sections[0].actionIds.pop(); }
  };
  for (const [name, mutate] of Object.entries(mutations)) await t.test(name, async () => {
    const values = pages(); mutate(values);
    await assert.rejects(readAllSongConversationActions(songId, loader(values).fetch), failure);
  });
});

test('JSON key order does not change an invariant checkpoint, but an omitted retained hash does', async () => {
  const checkpoint = { id: id(100), sourceRevisionId: revisionId, status: 'current', savedAt: '2026-10-26T00:00:00.000Z',
    unrecordedOccurrenceIds: [], openChoiceCount: 0, clipCount: 1, arrangementSha256: 'b'.repeat(64), planSha256: 'c'.repeat(64) };
  const values = pages([action(10), action(11)]);
  for (const page of values) page.planAuditions.checkpoint = copy(checkpoint);
  values[1].planAuditions.checkpoint = Object.fromEntries(Object.entries(checkpoint).reverse());
  const result = await readAllSongConversationActions(songId, loader(values).fetch);
  assert.deepEqual(result.planAuditions.checkpoint, checkpoint);
  delete values[1].planAuditions.checkpoint.arrangementSha256;
  await assert.rejects(readAllSongConversationActions(songId, loader(values).fetch), failure);
});

test('control API routes its existing public list through the complete serial reader only', async () => {
  const source = await readFile(new URL('../src/lib/control-api.ts', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('export const listSongConversationActions'), source.indexOf('export const finalizeSongPlanAudio'));
  assert.match(body, /Promise<SongConversationActionsList>/);
  assert.match(body, /readAllSongConversationActions\(songId/);
  assert.match(body, /actions\?page=1/);
  assert.match(body, /encodeURIComponent\(cursor\)/);
  assert.doesNotMatch(body, /Promise\.all|cache|\/execute|POST/);
});
