import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireMigrationLock } from '../src/migrate.mjs';

for (const code of [0, 1]) test(`migration lock accepts SQL acquisition result ${code}`, async () => {
  const transaction = {};
  class RequestClass {
    constructor(tx) { assert.equal(tx, transaction); }
    async query(statement) {
      assert.match(statement, /EXEC @lockResult=sys\.sp_getapplock/);
      assert.match(statement, /@LockOwner=N'Transaction'/);
      return { recordset: [{ LockResult: code }] };
    }
  }
  await acquireMigrationLock(transaction, { RequestClass });
});
for (const code of [-1, -2, -3, -999, undefined, '0']) test(`migration lock rejects unconfirmed acquisition ${String(code)}`, async () => {
  class RequestClass { async query() { return { recordset: [{ LockResult: code }] }; } }
  await assert.rejects(acquireMigrationLock({}, { RequestClass }), /lock was not acquired/);
});
test('migration lock propagates SQL transport failure', async () => {
  class RequestClass { async query() { throw new Error('SQL unavailable'); } }
  await assert.rejects(acquireMigrationLock({}, { RequestClass }), /SQL unavailable/);
});
