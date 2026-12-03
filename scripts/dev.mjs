import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { createInterface } from 'node:readline';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export function readEnvironment(directory = root, inherited = process.env) {
  let contents = '';
  try { contents = readFileSync(resolve(directory, '.env'), 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return { ...parseEnv(contents), ...inherited };
}
export function serviceSpecs(names = ['api', 'worker', 'web'], directory = root, env = readEnvironment(directory)) {
  return names.map(name => {
    if (!['api', 'worker', 'web'].includes(name)) throw new Error(`Unknown service: ${name}`);
    const web = name === 'web';
    return {
      name, command: process.execPath,
      args: web ? [resolve(directory, 'apps/web/node_modules/vite/bin/vite.js'), 'dev', '--host', '127.0.0.1', '--port', '5173', '--strictPort'] : [`--env-file-if-exists=${resolve(directory, '.env')}`, `src/${name}.mjs`],
      cwd: resolve(directory, web ? 'apps/web' : 'services/control-plane'), env,
      host: web ? '127.0.0.1' : env[`CONTROL_${name.toUpperCase()}_HOST`] || '127.0.0.1',
      port: web ? 5173 : Number(env[`CONTROL_${name.toUpperCase()}_PORT`] || (name === 'api' ? 8787 : 8788))
    };
  });
}
export function validateConfiguration(specs, env) {
  if (env.NODE_ENV === 'production' || (env.CONTROL_RUNTIME_MODE && env.CONTROL_RUNTIME_MODE !== 'development')) throw new Error('Development scripts require CONTROL_RUNTIME_MODE=development and a non-production NODE_ENV.');
  if (specs.some(s => s.name !== 'web')) {
    const names = ['CONTROL_SQL_SERVER', 'CONTROL_SQL_DATABASE', 'CONTROL_STORAGE_ACCOUNT', 'CONTROL_STORAGE_CONTAINER', 'CONTROL_RENDERER_URL', 'CONTROL_RENDERER_REVISION', 'CONTROL_RENDERER_IMAGE_DIGEST'];
    const missing = names.filter(name => !env[name]?.trim() || /REQUIRED|REPLACE_ME/.test(env[name]));
    if (missing.length) throw new Error(`Configure root .env before startup. Missing: ${missing.join(', ')}. See docs/LOCAL_DEVELOPMENT.md.`);
    try { const url = new URL(env.CONTROL_RENDERER_URL); if (!['http:', 'https:'].includes(url.protocol)) throw new Error(); }
    catch { throw new Error('CONTROL_RENDERER_URL must be an HTTP(S) URL.'); }
  }
  const ports = new Set();
  for (const spec of specs) {
    if (!['127.0.0.1', 'localhost', '::1'].includes(spec.host)) throw new Error(`${spec.name}: local development listeners must use loopback.`);
    if (!Number.isInteger(spec.port) || spec.port < 1 || spec.port > 65535) throw new Error(`${spec.name}: port must be an integer between 1 and 65535.`);
    if (ports.has(spec.port)) throw new Error(`Duplicate development port ${spec.port}; configure separate API, worker and web ports.`);
    ports.add(spec.port);
  }
}
export async function assertPortAvailable({ name, host, port }) {
  await new Promise((resolvePromise, reject) => {
    const server = createServer();
    server.once('error', error => reject(new Error(`${name}: cannot bind ${host}:${port} (${error.code}). An existing process may own this port; stop it yourself or change CONTROL_API_PORT/CONTROL_WORKER_PORT and matching proxy targets. No existing process was stopped.`)));
    server.listen({ host, port, exclusive: true }, () => server.close(resolvePromise));
  });
}

// Spawn Node directly, not pnpm/shell wrappers, so only our own children receive signals.
export function supervise(specs, { spawnChild = spawn, signals = process, log = line => console.log(line), graceMs = 30000 } = {}) {
  return new Promise(resolvePromise => {
    const children = new Map();
    let stopping = false, result = 0, timer, launching = true;
    const complete = () => {
      if (launching || children.size || !stopping) return;
      clearTimeout(timer);
      signals.removeListener('SIGINT', interrupt);
      signals.removeListener('SIGTERM', terminate);
      resolvePromise(result);
    };
    const stop = code => {
      if (stopping) return;
      stopping = true; result = code;
      for (const child of children.keys()) child.kill('SIGTERM');
      timer = setTimeout(() => {
        for (const child of children.keys()) child.kill('SIGKILL');
      }, graceMs);
      complete();
    };
    const interrupt = () => stop(130);
    const terminate = () => stop(143);
    signals.on('SIGINT', interrupt);
    signals.on('SIGTERM', terminate);
    for (const spec of specs) {
      if (stopping) break;
      let child;
      try { child = spawnChild(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ['ignore', 'pipe', 'pipe'] }); }
      catch (error) { log(`[${spec.name}] startup failed: ${error.message}`); stop(1); break; }
      children.set(child, spec.name);
      for (const stream of [child.stdout, child.stderr]) {
        if (stream) createInterface({ input: stream }).on('line', line => log(`[${spec.name}] ${line}`));
      }
      child.once('error', error => { log(`[${spec.name}] startup failed: ${error.message}`); children.delete(child); stop(1); complete(); });
      child.once('exit', (code, signal) => {
        children.delete(child);
        log(`[${spec.name}] exited (${signal || code})`);
        if (!stopping) stop(Number.isInteger(code) && code !== 0 ? code : 1);
        complete();
      });
      log(`[${spec.name}] starting on ${spec.host}:${spec.port}`);
    }
    launching = false;
    if (!specs.length) stop(0);
    complete();
  });
}
export async function main(names) {
  const env = readEnvironment();
  const specs = serviceSpecs(names, root, env);
  validateConfiguration(specs, env);
  for (const spec of specs) await assertPortAvailable(spec);
  if (specs.some(s => s.name !== 'web')) console.log('[dev] Cloud-backed development: Azure CLI login, SQL/Blob permissions and renderer access are required. Worker startup contacts SQL; queued work can invoke paid rendering. See docs/LOCAL_DEVELOPMENT.md.');
  process.exitCode = await supervise(specs);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => { console.error(`[dev] ${error.message}`); process.exitCode = 1; });
