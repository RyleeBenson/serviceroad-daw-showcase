import { createPublicKey, verify } from 'node:crypto';
import { HttpError } from './domain.mjs';

const denied = () => new HttpError(401, 'authentication_required', 'Valid authorized Access authentication is required.');
const readPart = part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

/** Cloudflare keys are fetched only from the configured issuer, never JWT input. */
export function createAccessVerifier({ issuer, audience, allowedEmails }, { fetchImpl = fetch, now = Date.now } = {}) {
  let keys = [];
  let fetchedAt = 0;
  let refreshing;
  async function refresh() {
    if (!refreshing) refreshing = (async () => {
      const response = await fetchImpl(`${issuer}/cdn-cgi/access/certs`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw denied();
      const body = await response.text();
      if (body.length > 128 * 1024) throw denied();
      const value = JSON.parse(body);
      if (!Array.isArray(value.keys) || value.keys.length > 32) throw denied();
      keys = value.keys.filter(key => key.kty === 'RSA' && (!key.use || key.use === 'sig') && (!key.alg || key.alg === 'RS256'));
      fetchedAt = now();
    })().finally(() => { refreshing = undefined; });
    return refreshing;
  }
  return async function verifyAccess(token) {
    try {
      if (typeof token !== 'string' || token.length > 16384 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw denied();
      const [head, payload, signature] = token.split('.');
      const header = readPart(head);
      if (header.alg !== 'RS256' || typeof header.kid !== 'string' || header.crit) throw denied();
      if (!fetchedAt || now() - fetchedAt >= 300000) await refresh();
      // Throttle unknown-key refreshes, including attacker-controlled kids.
      if (!keys.some(key => key.kid === header.kid) && now() - fetchedAt >= 30000) await refresh();
      const jwk = keys.find(key => key.kid === header.kid);
      if (!jwk || !verify('RSA-SHA256', Buffer.from(`${head}.${payload}`), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(signature, 'base64url'))) throw denied();
      const claims = readPart(payload);
      const seconds = Math.floor(now() / 1000);
      const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (claims.iss !== issuer || !audiences.includes(audience) || !Number.isFinite(claims.exp) || claims.exp <= seconds ||
          (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > seconds)) ||
          !Number.isFinite(claims.iat) || claims.iat > seconds || typeof claims.sub !== 'string' || !claims.sub ||
          typeof claims.email !== 'string' || !allowedEmails.has(claims.email.toLowerCase())) throw denied();
      return { subject: claims.sub, email: claims.email.toLowerCase() };
    } catch { throw denied(); }
  };
}

export function createRequestAuthorizer(config, dependencies) {
  const verifyAccess = config.production ? createAccessVerifier(config.access, dependencies) : null;
  return async function authorize(request) {
    const origin = request.headers.origin;
    if (origin && !config.allowedOrigins.has(origin)) throw new HttpError(403, 'origin_rejected', 'Browser origin is not allowed.');
    if (!config.production) return;
    if (!['GET', 'HEAD'].includes(request.method) && origin !== config.publicOrigin) {
      throw new HttpError(403, 'origin_required', 'State-changing requests require the configured same origin.');
    }
    if (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin' && request.headers['sec-fetch-site'] !== 'none') {
      throw new HttpError(403, 'cross_site_rejected', 'Cross-site requests are not accepted.');
    }
    request.identity = await verifyAccess(request.headers['cf-access-jwt-assertion']);
  };
}
