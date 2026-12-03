import { fileURLToPath } from 'node:url';
import { audioPerceptionSettings } from './audio-perception-settings.mjs';

const integer = (name, fallback, min, max) => {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
};

export function providerDispatchSetting(env = process.env, production = false) {
  const value = env.CONTROL_PROVIDER_DISPATCH_ENABLED;
  if (value === undefined) return !production;
  if (value !== 'true' && value !== 'false') throw new Error('CONTROL_PROVIDER_DISPATCH_ENABLED must be exactly true or false.');
  return value === 'true';
}

export function composerDispatchSetting(env = process.env, production = false) {
  const value = env.CONTROL_COMPOSER_DISPATCH_ENABLED;
  if (value === undefined) return providerDispatchSetting(env, production);
  if (value !== 'true' && value !== 'false') throw new Error('CONTROL_COMPOSER_DISPATCH_ENABLED must be exactly true or false.');
  return value === 'true';
}

export function loopbackHost(value, name) {
  const host = String(value).trim().toLowerCase();
  if (!['127.0.0.1', '::1', 'localhost'].includes(host)) {
    throw new Error(`${name} must be a loopback address (127.0.0.1, ::1, or localhost); unauthenticated control-plane listeners cannot bind to a network interface.`);
  }
  return host;
}

export function productionBoundary(env = process.env) {
  const mode = env.CONTROL_RUNTIME_MODE || 'development';
  if (!['development', 'production'].includes(mode)) throw new Error('CONTROL_RUNTIME_MODE must be development or production.');
  if (env.NODE_ENV === 'production' && mode !== 'production') throw new Error('NODE_ENV=production requires explicit CONTROL_RUNTIME_MODE=production.');
  if (mode !== 'production') return { production: false, access: null, publicOrigin: '' };
  const required = name => {
    const value = String(env[name] || '').trim();
    if (!value || /REQUIRED|REPLACE_ME/.test(value)) throw new Error(`${name} must be explicitly configured for production.`);
    return value;
  };
  const publicOrigin = required('CONTROL_PUBLIC_ORIGIN');
  const origin = new URL(publicOrigin);
  if (origin.protocol !== 'https:' || origin.origin !== publicOrigin || origin.username || origin.password) throw new Error('CONTROL_PUBLIC_ORIGIN must be an exact HTTPS origin.');
  const issuer = required('CONTROL_ACCESS_ISSUER');
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)) throw new Error('CONTROL_ACCESS_ISSUER must be the verified Cloudflare Access team HTTPS origin.');
  const audience = required('CONTROL_ACCESS_AUDIENCE');
  const allowedEmails = new Set(required('CONTROL_ACCESS_ALLOWED_EMAILS').split(',').map(value => value.trim().toLowerCase()));
  if ([...allowedEmails].some(email => !/^[^\s@*,]+@[^\s@*,]+\.[^\s@*,]+$/.test(email))) throw new Error('CONTROL_ACCESS_ALLOWED_EMAILS must contain exact authorized owner emails.');
  const identity = required('CONTROL_AZURE_CLIENT_ID');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(identity)) throw new Error('CONTROL_AZURE_CLIENT_ID must identify the approved application managed identity.');
  return { production: true, access: { issuer, audience, allowedEmails }, publicOrigin, azureClientId: identity };
}

const boundary = productionBoundary();
export const config = Object.freeze({
  ...boundary,
  providerDispatchEnabled: providerDispatchSetting(process.env, boundary.production),
  composerDispatchEnabled: composerDispatchSetting(process.env, boundary.production),
  ...audioPerceptionSettings(),
  apiHost: boundary.production ? (process.env.CONTROL_API_HOST || '127.0.0.1') : loopbackHost(process.env.CONTROL_API_HOST || '127.0.0.1', 'CONTROL_API_HOST'),
  apiPort: integer('CONTROL_API_PORT', 8787, 1, 65535),
  workerHost: loopbackHost(process.env.CONTROL_WORKER_HOST || '127.0.0.1', 'CONTROL_WORKER_HOST'),
  workerPort: integer('CONTROL_WORKER_PORT', 8788, 1, 65535),
  workerRetryMaxMs: integer('CONTROL_WORKER_RETRY_MAX_MS', 30000, 1000, 300000),
  workerShutdownMs: integer('CONTROL_WORKER_SHUTDOWN_MS', 25000, 1000, 600000),
  workerLeaseMs: integer('CONTROL_WORKER_LEASE_MS', 90000, 30000, 600000),
  sqlServer: process.env.CONTROL_SQL_SERVER || '',
  sqlDatabase: process.env.CONTROL_SQL_DATABASE || '',
  sqlPort: integer('CONTROL_SQL_PORT', 1433, 1, 65535),
  sqlPoolIdleMs: integer('CONTROL_SQL_POOL_IDLE_MS', 5000, 1000, 60000),
  storageAccount: process.env.CONTROL_STORAGE_ACCOUNT || '',
  storageContainer: process.env.CONTROL_STORAGE_CONTAINER || '',
  rendererUrl: (process.env.CONTROL_RENDERER_URL || '').replace(/\/$/, ''),
  rendererModelId: process.env.CONTROL_RENDERER_MODEL_ID || 'yue2-q4',
  rendererRevision: process.env.CONTROL_RENDERER_REVISION || '',
  rendererImageDigest: process.env.CONTROL_RENDERER_IMAGE_DIGEST || '',
  rendererReadyTimeoutMs: integer('CONTROL_RENDERER_READY_TIMEOUT_MS', 420000, 30000, 900000),
  coproducerEndpoint: (process.env.CONTROL_COPRODUCER_ENDPOINT || '').trim().replace(/\/$/, ''),
  coproducerDeployment: (process.env.CONTROL_COPRODUCER_DEPLOYMENT || '').trim(),
  coproducerModelVersion: (process.env.CONTROL_COPRODUCER_MODEL_VERSION || '').trim(),
  coproducerTimeoutMs: integer('CONTROL_COPRODUCER_TIMEOUT_MS', 300000, 30000, 900000),
  maxAssetBytes: integer('CONTROL_MAX_ASSET_BYTES', 1073741824, 1024, 2147483648),
  acceptanceDir: process.env.CONTROL_ACCEPTANCE_DIR || fileURLToPath(new URL('../acceptance/', import.meta.url)),
  allowedOrigins: boundary.production ? new Set([boundary.publicOrigin]) : new Set((process.env.CONTROL_ALLOWED_ORIGINS || [
    'http://localhost:5173', 'http://127.0.0.1:5173',
    'http://localhost:4173', 'http://127.0.0.1:4173'
  ].join(',')).split(',').map(value => value.trim()).filter(Boolean))
});

export function requireSqlConfig() {
  if (!config.sqlServer || !config.sqlDatabase) {
    throw new Error('Set CONTROL_SQL_SERVER and CONTROL_SQL_DATABASE before using the durable API.');
  }
}

export function requireBlobConfig() {
  if (!config.storageAccount || !config.storageContainer) {
    throw new Error('Set CONTROL_STORAGE_ACCOUNT and CONTROL_STORAGE_CONTAINER before storing assets.');
  }
}
