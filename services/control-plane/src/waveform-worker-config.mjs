import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** Server-owned, noncredential runtime configuration; no Azure calls on load. */
export async function loadWaveformWorkerConfig(env = process.env, { read = readFile } = {}) {
  const inline = env.CONTROL_WAVEFORM_RUNTIME_JSON, file = env.CONTROL_WAVEFORM_RUNTIME_FILE;
  if (inline && file) throw new Error('Use exactly one waveform runtime JSON source.');
  if (!inline && !file) throw new Error('A reviewed waveform runtime configuration is required.');
  const bytes = inline ? Buffer.from(inline) : await read(file);
  if (bytes.length > 65536) throw new Error('Waveform runtime configuration exceeds 64 KiB.');
  const config = JSON.parse(bytes);
  if (!config || Array.isArray(config) || config.qualified !== true) throw new Error('Waveform runtime is not GPU-qualified.');
  for (const key of ['engineSha256', 'runnerSha256']) if (!/^[a-f0-9]{64}$/.test(config[key] ?? '')) throw new Error(`Missing waveform ${key}.`);
  if (!/^sha256:[a-f0-9]{64}$/.test(config.imageDigest ?? '')) throw new Error('A pinned waveform image digest is required.');
  if (!/^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]+\/providers\/Microsoft\.App\/jobs\/[A-Za-z0-9-]+$/i.test(config.jobResourceId ?? '') || !config.jobTemplate) throw new Error('A reviewed existing waveform job and execution template are required.');
  for (const key of ['workRoot', 'ffmpegPath']) if (!path.isAbsolute(config[key] ?? '')) throw new Error(`An absolute waveform ${key} is required.`);
  if (config.pollMs !== undefined && (!Number.isInteger(config.pollMs) || config.pollMs < 1000 || config.pollMs > 30000)) throw new Error('Waveform polling must be between one and thirty seconds.');
  return config;
}
