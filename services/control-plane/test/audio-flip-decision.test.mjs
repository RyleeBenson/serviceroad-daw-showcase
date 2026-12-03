import test from 'node:test';
import assert from 'node:assert/strict';

import { decideFlipSet } from '../src/audio-repository.mjs';
import { sql } from '../src/sql.mjs';

function fixture({ missing = false, invalid = false, updateFailure = false } = {}) {
  const state = { committed: 0, rolledBack: 0, updates: [], reads: 0, databaseCalls: 0 };
  class TransactionClass {
    async begin(level) { assert.equal(level, sql.ISOLATION_LEVEL.SERIALIZABLE); }
    async commit() { state.committed++; }
    async rollback() { state.rolledBack++; }
  }
  class RequestClass {
    constructor() { this.params = {}; }
    input(name, type, value) { this.params[name] = value; return this; }
    async query(text) {
      if (text.startsWith('SELECT FlipSetId')) { assert.equal(this.params.song, 'song'); return { recordset: missing ? [] : [{ FlipSetId: 'flip' }] }; }
      if (text.startsWith('SELECT CandidateId')) return { recordset: invalid ? [] : [{ CandidateId: 'candidate' }] };
      if (text.startsWith('UPDATE dbo.FlipSets')) {
        if (updateFailure) throw new Error('simulated update failure');
        state.updates.push(this.params); return { recordset: [] };
      }
      if (text.startsWith('SELECT f.FlipSetId')) {
        assert.equal(state.committed, 1, 'readback follows commit'); state.reads++;
        return { recordset: [{ FlipSetId: 'flip', SongId: 'song', SelectedSlot: state.updates[0].choice,
          KeptCandidateId: state.updates[0].candidate }] };
      }
      throw new Error(`Unexpected SQL statement: ${text}`);
    }
  }
  return { state, dependencies: { database: operation => { state.databaseCalls++; return operation({}); }, RequestClass, TransactionClass } };
}
for (const [choice, keep, candidate] of [['A', true, 'candidate'], ['B', false, null], ['none', true, null]]) {
  test(`Flip decision ${choice}/${keep} commits and reads through injected SQL constructors`, async () => {
    const f = fixture();
    const result = await decideFlipSet({ songId: 'song', flipSetId: 'flip', choice, keep }, f.dependencies);
    assert.equal(f.state.committed, 1); assert.equal(f.state.rolledBack, 0); assert.equal(f.state.reads, 1); assert.equal(f.state.databaseCalls, 2);
    assert.equal(f.state.updates[0].candidate, candidate); assert.equal(result.keptCandidateId, candidate);
  });
}
for (const kind of ['missing', 'invalid']) test(`Flip ${kind} decision rolls back without update`, async () => {
  const f = fixture({ [kind]: true });
  const result = await decideFlipSet({ songId: 'song', flipSetId: 'flip', choice: 'A', keep: true }, f.dependencies);
  assert.deepEqual(result, kind === 'missing' ? null : { invalidChoice: true });
  assert.equal(f.state.rolledBack, 1); assert.equal(f.state.updates.length, 0);
});
test('Flip update error rolls back and does not report success', async () => {
  const f = fixture({ updateFailure: true });
  await assert.rejects(decideFlipSet({ songId: 'song', flipSetId: 'flip', choice: 'A', keep: true }, f.dependencies), /simulated update failure/);
  assert.equal(f.state.committed, 0); assert.equal(f.state.rolledBack, 1);
});
