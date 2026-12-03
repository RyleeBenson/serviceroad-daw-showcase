import sql from 'mssql';
import { azureCredential } from './azure-credential.mjs';
import { config, requireSqlConfig } from './config.mjs';

const sqlScope = 'https://database.windows.net/.default';
const credential = azureCredential();
let pool;
let idleTimer;
let tokenExpiresOn = 0;
let closing = Promise.resolve();
let acquiring;
let activeDbOperations = 0;
let disposeWhenIdle = false;

function elapsedMs(startedAt) {
  return Math.max(0, Math.round((performance.now() - startedAt) * 10) / 10);
}

function logSqlTiming(phase, label, durationMs, outcome = 'ok', error = null) {
  if (outcome === 'ok' && durationMs < 1000) return;
  const code = error?.code || error?.name;
  process.stdout.write(`sql_timing phase=${phase} label=${label} outcome=${outcome} duration_ms=${durationMs}${code ? ` code=${String(code).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80)}` : ''}\n`);
}

async function disposePool() {
  clearTimeout(idleTimer);
  idleTimer = undefined;
  if (activeDbOperations > 0) {
    disposeWhenIdle = true;
    return;
  }
  disposeWhenIdle = false;
  const old = pool;
  pool = undefined;
  tokenExpiresOn = 0;
  if (old) {
    const startedAt = performance.now();
    try {
      await old.close();
      logSqlTiming('pool_close', 'azure_sql', elapsedMs(startedAt));
    } catch (error) {
      logSqlTiming('pool_close', 'azure_sql', elapsedMs(startedAt), 'error', error);
      throw error;
    }
  }
}

async function getPool() {
  requireSqlConfig();
  clearTimeout(idleTimer);
  idleTimer = undefined;
  const closeWaitStartedAt = performance.now();
  try {
    await closing;
    logSqlTiming('pool_close_wait', 'get_pool', elapsedMs(closeWaitStartedAt));
  } catch (error) {
    logSqlTiming('pool_close_wait', 'get_pool', elapsedMs(closeWaitStartedAt), 'error', error);
    throw error;
  }
  if (pool && tokenExpiresOn > Date.now() + 120000 && pool.connected) return pool;
  if (acquiring) {
    const acquireWaitStartedAt = performance.now();
    try {
      const active = await acquiring;
      logSqlTiming('pool_connect_wait', 'get_pool', elapsedMs(acquireWaitStartedAt));
      return active;
    } catch (error) {
      logSqlTiming('pool_connect_wait', 'get_pool', elapsedMs(acquireWaitStartedAt), 'error', error);
      throw error;
    }
  }
  if (pool && activeDbOperations > 0) {
    disposeWhenIdle = true;
    return pool;
  }
  acquiring = (async () => {
    if (pool) await disposePool();
    const tokenStartedAt = performance.now();
    let token;
    try {
      token = await credential.getToken(sqlScope);
      logSqlTiming('token_acquisition', 'azure_sql', elapsedMs(tokenStartedAt));
    } catch (error) {
      logSqlTiming('token_acquisition', 'azure_sql', elapsedMs(tokenStartedAt), 'error', error);
      throw error;
    }
    if (!token?.token) throw new Error('Azure CLI did not return an Azure SQL access token.');
    const next = new sql.ConnectionPool({
      server: config.sqlServer,
      database: config.sqlDatabase,
      port: config.sqlPort,
      options: { encrypt: true, trustServerCertificate: false, connectTimeout: 120000, requestTimeout: 120000 },
      authentication: { type: 'azure-active-directory-access-token', options: { token: token.token } },
      pool: { min: 0, max: 3, idleTimeoutMillis: config.sqlPoolIdleMs }
    });
    next.on('error', error => process.stderr.write(`sql_pool_error=${String(error?.code || error?.message || 'unknown')}\n`));
    const connectStartedAt = performance.now();
    try {
      await next.connect();
      logSqlTiming('pool_connect', 'azure_sql', elapsedMs(connectStartedAt));
    } catch (error) {
      logSqlTiming('pool_connect', 'azure_sql', elapsedMs(connectStartedAt), 'error', error);
      throw error;
    }
    pool = next;
    tokenExpiresOn = token.expiresOnTimestamp || Date.now() + 3000000;
    return pool;
  })();
  try { return await acquiring; }
  finally { acquiring = undefined; }
}

export async function withDb(operation) {
  const acquisitionStartedAt = performance.now();
  let active;
  try {
    active = await getPool();
    logSqlTiming('pool_acquisition', 'with_db', elapsedMs(acquisitionStartedAt));
  } catch (error) {
    logSqlTiming('pool_acquisition', 'with_db', elapsedMs(acquisitionStartedAt), 'error', error);
    throw error;
  }
  clearTimeout(idleTimer);
  idleTimer = undefined;
  activeDbOperations += 1;
  const operationStartedAt = performance.now();
  try {
    const result = await operation(active, sql);
    logSqlTiming('database_operation', 'with_db', elapsedMs(operationStartedAt));
    return result;
  } catch (error) {
    logSqlTiming('database_operation', 'with_db', elapsedMs(operationStartedAt), 'error', error);
    throw error;
  } finally {
    activeDbOperations -= 1;
    if (activeDbOperations === 0) {
      if (disposeWhenIdle) {
        closing = closing.then(disposePool).catch(error => {
          process.stderr.write(`sql_pool_close_error=${String(error?.code || error?.message || 'unknown')}\n`);
        });
      } else {
        idleTimer = setTimeout(() => {
          idleTimer = undefined;
          closing = closing.then(disposePool).catch(error => {
            process.stderr.write(`sql_pool_close_error=${String(error?.code || error?.message || 'unknown')}\n`);
          });
        }, config.sqlPoolIdleMs);
        idleTimer.unref?.();
      }
    }
  }
}

export async function timedQuery(request, statement, label) {
  const startedAt = performance.now();
  try {
    const result = await request.query(statement);
    logSqlTiming('sql_query', label, elapsedMs(startedAt));
    return result;
  } catch (error) {
    logSqlTiming('sql_query', label, elapsedMs(startedAt), 'error', error);
    throw error;
  }
}

export { sql };
