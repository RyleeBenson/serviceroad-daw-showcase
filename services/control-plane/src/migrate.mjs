import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { withDb, sql } from './sql.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const migrationsPath = path.join(root, '..', 'sql');

export async function loadMigrations() {
  const files = (await readdir(migrationsPath))
    .filter(name => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))
    .sort((left, right) => left.localeCompare(right));
  if (!files.length) throw new Error('No numbered SQL migrations were found.');
  return Promise.all(files.map(async name => {
    const source = await readFile(path.join(migrationsPath, name), 'utf8');
    const checksum = createHash('sha256').update(source).digest();
    return { name, source, checksum, hex: checksum.toString('hex') };
  }));
}

export function splitSqlBatches(source) {
  return source.split(/^\s*GO\s*$/gim).map(batch => batch.trim()).filter(Boolean);
}

function validateMigrationHistory(migrations, rows) {
  const known = new Map(migrations.map((migration, index) => [migration.name, { migration, index }]));
  const applied = new Map();
  for (const row of rows) {
    const entry = known.get(row.MigrationName);
    if (!entry) throw new Error(`Database records unknown migration ${row.MigrationName}; refusing to guess migration history.`);
    if (!Buffer.from(row.Sha256).equals(entry.migration.checksum)) throw new Error(`${row.MigrationName} was already applied with a different checksum.`);
    applied.set(row.MigrationName, entry.index);
  }
  const indices = [...applied.values()].sort((left, right) => left - right);
  for (let i = 0; i < indices.length; i += 1) {
    if (indices[i] !== i) throw new Error('Database migration history has a gap or was applied out of order.');
  }
  return applied;
}

/** sp_getapplock reports timeout/cancellation/deadlock through its return value.
 * Awaiting the SQL request alone does not establish exclusive ownership. */
export async function acquireMigrationLock(tx, { RequestClass = sql.Request } = {}) {
  const result = await new RequestClass(tx).query(`DECLARE @lockResult int;
    EXEC @lockResult=sys.sp_getapplock @Resource=N'service-road-schema-migrations', @LockMode=N'Exclusive', @LockOwner=N'Transaction', @LockTimeout=60000;
    SELECT @lockResult AS LockResult;`);
  const code = result.recordset?.[0]?.LockResult;
  if (!Number.isInteger(code) || code < 0) throw new Error(`Schema migration lock was not acquired (result ${String(code)}).`);
}

export async function runMigrations({ apply = false, write = line => process.stdout.write(line) } = {}) {
  const migrations = await loadMigrations();
  if (!apply) {
    for (const migration of migrations) write(`${migration.name} sha256=${migration.hex}\n`);
    write('Dry run only; no database connection was opened, so applied state was not checked. Re-run with --apply only after database and cost configuration are reviewed.\n');
    return { applied: false, migrations };
  }

  await withDb(async pool => {
    await pool.request().query(`
      IF OBJECT_ID(N'dbo.SchemaMigrations', N'U') IS NULL
      BEGIN
        CREATE TABLE dbo.SchemaMigrations (
          MigrationName nvarchar(200) NOT NULL PRIMARY KEY,
          Sha256 binary(32) NOT NULL,
          AppliedAt datetime2(3) NOT NULL
        );
      END;`);
    const history = await pool.request().query('SELECT MigrationName,Sha256 FROM dbo.SchemaMigrations ORDER BY MigrationName;');
    const applied = validateMigrationHistory(migrations, history.recordset);

    for (const [index, migration] of migrations.entries()) {
      if (applied.has(migration.name)) {
        write(`${migration.name} already applied with matching checksum.\n`);
        continue;
      }
      const tx = new sql.Transaction(pool);
      await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      try {
        await acquireMigrationLock(tx);
        const current = await new sql.Request(tx)
          .input('name', sql.NVarChar(200), migration.name)
          .query('SELECT Sha256 FROM dbo.SchemaMigrations WITH (UPDLOCK,HOLDLOCK) WHERE MigrationName=@name;');
        if (current.recordset[0]) {
          if (!Buffer.from(current.recordset[0].Sha256).equals(migration.checksum)) throw new Error(`${migration.name} was already applied with a different checksum.`);
          await tx.commit();
          write(`${migration.name} already applied with matching checksum.\n`);
          continue;
        }
        const later = await new sql.Request(tx).query('SELECT MigrationName FROM dbo.SchemaMigrations WITH (UPDLOCK,HOLDLOCK);');
        const laterEntry = later.recordset.find(row => migrations.findIndex(item => item.name === row.MigrationName) > index);
        if (laterEntry) throw new Error(`Cannot apply ${migration.name} after later migration ${laterEntry.MigrationName} is already recorded.`);

        for (const batch of splitSqlBatches(migration.source)) await new sql.Request(tx).batch(batch);
        await new sql.Request(tx)
          .input('name', sql.NVarChar(200), migration.name)
          .input('hash', sql.Binary(32), migration.checksum)
          .input('now', sql.DateTime2(3), new Date())
          .query('INSERT dbo.SchemaMigrations(MigrationName,Sha256,AppliedAt) VALUES(@name,@hash,@now);');
        await tx.commit();
        write(`${migration.name} applied; sha256=${migration.hex}\n`);
      } catch (error) {
        await tx.rollback().catch(() => {});
        throw error;
      }
    }
  });
  return { applied: true, migrations };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runMigrations({ apply: process.argv.includes('--apply') });
}
