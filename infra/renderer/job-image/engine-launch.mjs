/** Fixed launch contract from pinned-image inventory; not a deployment approval. */
import { ENGINE_EXECUTABLE_SHA256, ENGINE_DIGEST, MODEL_ACCESS_BASE, validateModelAccess, hashJson, decodeJson, JSON_LIMIT,
  boundedResponseBytes } from '../../../services/control-plane/src/renderer-job-protocol.mjs';
import { hashVerifiedFile, assertFileUnchanged, readBoundedLocalFile } from './file-integrity.mjs';
export const ENGINE_EXECUTABLE = '/app/audiocpp_server';
export { ENGINE_EXECUTABLE_SHA256 };
export const ENGINE_CONFIG = '/opt/service-road/infra/renderer/job-image/server.json';
export const MODEL_MOUNT_SOURCE = '//stmediagen788794672fc6.file.core.windows.net/models';
export const MODEL_PATH = '/models/Yue2-3B-Q4_0/yue2-3b-q4_0.gguf';
const ORIGIN = 'http://127.0.0.1:8080';
const fail = code => Object.assign(new Error('Pinned renderer launch qualification failed.'), { code });
export function engineLaunch({ manifest, config } = {}) {
  if (!manifest?.modelAccess || !config) throw fail('RENDERER_ENGINE_UNVERIFIED');
  validateModelAccess(manifest.modelAccess);
  if (manifest.engineImageDigest !== ENGINE_DIGEST || config.engineImageDigest !== ENGINE_DIGEST ||
      config.modelSha256 !== manifest.modelAccess.modelSha256 || config.modelAccessSha256 !== hashJson(manifest.modelAccess)) throw fail('RENDERER_ENGINE_CONFIG');
  return Object.freeze({ qualified: true, executable: ENGINE_EXECUTABLE, executableSha256: ENGINE_EXECUTABLE_SHA256,
    argv: Object.freeze(['--config', ENGINE_CONFIG]), cwd: '/app', engineImageDigest: ENGINE_DIGEST,
    origin: ORIGIN, requestPath: '/v1/tasks/run', modelPath: MODEL_PATH, modelSha256: manifest.modelAccess.modelSha256,
    modelAccessSha256: config.modelAccessSha256, probe: probeEngine });
}
export function validateModelMountInfo(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > JSON_LIMIT) throw fail('RENDERER_MODEL_MOUNT');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw fail('RENDERER_MODEL_MOUNT'); }
  const unescape = value => value.replace(/\\([0-7]{3})/g, (_all, octal) => String.fromCharCode(parseInt(octal, 8)));
  const matches = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    const fields = line.split(' '), split = fields.indexOf('-');
    if (split < 6 || fields.length < split + 4) throw fail('RENDERER_MODEL_MOUNT');
    const point = unescape(fields[4]);
    if (point.startsWith(MODEL_ACCESS_BASE.mountPath + '/')) throw fail('RENDERER_MODEL_MOUNT');
    if (point === MODEL_ACCESS_BASE.mountPath) matches.push({ fields, split });
  }
  if (matches.length !== 1) throw fail('RENDERER_MODEL_MOUNT');
  const { fields, split } = matches[0], options = fields[5].split(',');
  if (unescape(fields[3]) !== '/' + MODEL_ACCESS_BASE.subPath || fields[split + 1] !== 'cifs' ||
      unescape(fields[split + 2]) !== MODEL_MOUNT_SOURCE || !options.includes('ro') || options.includes('rw')) throw fail('RENDERER_MODEL_MOUNT');
  return Object.freeze({ readOnly: true, mountPath: MODEL_ACCESS_BASE.mountPath, filesystem: 'cifs' });
}
export async function verifyLaunchFiles(command, { signal, readMountInfo = readBoundedLocalFile,
  hashFile = hashVerifiedFile, unchangedFile = assertFileUnchanged } = {}) {
  if (command.executable !== ENGINE_EXECUTABLE || command.executableSha256 !== ENGINE_EXECUTABLE_SHA256 ||
      command.modelPath !== MODEL_PATH || !/^[a-f0-9]{64}$/.test(command.modelSha256 ?? '')) throw fail('RENDERER_ENGINE_CONFIG');
  const checkMount = async currentSignal => validateModelMountInfo(await readMountInfo('/proc/self/mountinfo', JSON_LIMIT, { signal: currentSignal }));
  await checkMount(signal);
  const engine = await hashFile(ENGINE_EXECUTABLE, ENGINE_EXECUTABLE_SHA256, { signal });
  const model = await hashFile(MODEL_PATH, command.modelSha256, { signal });
  const verifyUnchanged = async ({ signal: currentSignal = signal } = {}) => {
    await checkMount(currentSignal);
    await unchangedFile(engine, { signal: currentSignal }); await unchangedFile(model, { signal: currentSignal });
  };
  await verifyUnchanged();
  return { fileIntegrity: Object.freeze({ engineSha256: engine.sha256, modelSha256: model.sha256, modelBytes: model.bytes, modelMountReadOnly: true }), verifyUnchanged };
}
export async function probeEngine({ fetchImpl, signal }) {
  async function json(path) {
    signal?.throwIfAborted();
    let response;
    try { response = await fetchImpl(ORIGIN + path, { method: 'GET', redirect: 'error', signal, headers: { accept: 'application/json' } }); }
    catch { signal?.throwIfAborted(); throw fail('RENDERER_NOT_READY'); }
    if (response.status !== 200) { void response.body?.cancel?.().catch(() => {}); throw fail('RENDERER_NOT_READY'); }
    try { return decodeJson(await boundedResponseBytes(response, JSON_LIMIT, signal)); }
    catch { signal?.throwIfAborted(); throw fail('RENDERER_NOT_READY'); }
  }
  const health = await json('/health');
  if (health?.status !== 'ok' || !Number.isSafeInteger(Number(health.models)) || Number(health.models) < 1) throw fail('RENDERER_NOT_READY');
  const response = await json('/v1/models?include_session_options=true');
  const models = Array.isArray(response?.data) ? response.data : [];
  const q4 = models.find(m => m?.id === 'yue2-q4' && m.family === 'yue2');
  if (!q4 || q4.loaded !== true) throw fail('RENDERER_NOT_READY');
  if (q4.session_options?.['yue2.model_gguf'] !== MODEL_ACCESS_BASE.modelFile) throw fail('RENDERER_ENGINE_CONFIG');
}
