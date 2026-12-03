// Actual outer route, actual observers and actual browser accumulator; only
// repository/asset ports are synthetic. No network or application mutation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readAllSongConversationActions } from '../src/lib/conversation-audio-history.ts';
import { dispatchCoproducerRoute } from '../../../services/control-plane/src/coproducer-api.mjs';
import { historyFixture } from '../../../services/control-plane/test/conversation-audio-history-fixture.mjs';

test('outer route forwards page cursors and the complete 21-action client result equals legacy aggregation', async () => {
  const fixture = historyFixture(), requests = [];
  const call = query => dispatchCoproducerRoute({ method: 'GET',
    pathname: `/v1/songs/${fixture.songId}/coproducer/actions`,
    identity: fixture.identity, query }, fixture.repository, fixture.options);
  const expected = (await call({})).body;
  fixture.reads.length = 0;
  const actual = await readAllSongConversationActions(fixture.songId, async cursor => {
    const query = { page: '1', ...(cursor === null ? {} : { cursor }) };
    requests.push(query);
    const response = await call(query);
    assert.equal(response.status, 200);
    assert.equal(response.body.actions.length, 1);
    assert.equal(fixture.reads.length, requests.length, 'one observer per page');
    return response.body;
  });
  assert.equal(requests.length, 21);
  assert.equal(requests[0].cursor, undefined);
  assert.ok(requests.slice(1).every(request => typeof request.cursor === 'string'));
  assert.deepEqual(actual, expected, 'actions, complete metadata and Plan auditions are identical');
  assert.equal(actual.actions.length, 21);
  assert.equal(actual.pendingRequests.length, 1);
  assert.equal(actual.planAuditions.sections[0].state, 'audition_saved');
  assert.equal(actual.planAuditions.sections[0].scopeChanged, true);
  assert.deepEqual(fixture.writes, []);
});

test('a changed journal between outer-route pages never produces a partial client result', async () => {
  const fixture = historyFixture(); let pages = 0, published = false;
  await assert.rejects(readAllSongConversationActions(fixture.songId, async cursor => {
    if (pages++) fixture.changeJournal();
    const response = await dispatchCoproducerRoute({ method: 'GET',
      pathname: `/v1/songs/${fixture.songId}/coproducer/actions`, identity: fixture.identity,
      query: { page: '1', ...(cursor === null ? {} : { cursor }) } }, fixture.repository, fixture.options);
    return response.body;
  }).then(value => { published = true; return value; }), { code: 'conversation_audio_history_changed' });
  assert.equal(pages, 2); assert.equal(published, false);
  assert.equal(fixture.reads.length, 1); assert.deepEqual(fixture.writes, []);
});
