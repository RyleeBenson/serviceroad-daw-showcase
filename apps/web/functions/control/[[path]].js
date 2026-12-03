// Same-origin, fixed-destination bridge. Azure independently verifies the JWT.
// Only configured origins and the Access assertion cross this boundary.
const requestHeaders = ['accept', 'content-type', 'content-length', 'content-encoding', 'range', 'if-range', 'if-none-match', 'if-modified-since', 'idempotency-key', 'x-file-name', 'x-asset-metadata', 'origin', 'sec-fetch-site'];
const responseHeaders = ['content-type', 'content-length', 'content-encoding', 'content-disposition', 'content-range', 'accept-ranges', 'etag', 'last-modified', 'server-timing', 'retry-after', 'x-plan-revision-id', 'x-plan-revision-number', 'x-content-sha256', 'x-export-manifest-sha256'];
const error = (status, code) => Response.json({ error: { code } }, { status, headers: { 'cache-control': 'no-store' } });

export async function proxyControl(request, env, fetchImpl = fetch) {
  let upstream;
  let publicOrigin;
  try {
    upstream = new URL(env.CONTROL_API_ORIGIN);
    publicOrigin = new URL(env.CONTROL_PUBLIC_ORIGIN);
    if (upstream.protocol !== 'https:' || !upstream.hostname.endsWith('.azurecontainerapps.io') || upstream.port || upstream.username || upstream.password || upstream.pathname !== '/' || upstream.search || upstream.hash ||
        publicOrigin.protocol !== 'https:' || publicOrigin.origin !== env.CONTROL_PUBLIC_ORIGIN) throw new Error();
  } catch { return error(503, 'proxy_not_configured'); }
  const incoming = new URL(request.url);
  if (incoming.origin !== publicOrigin.origin) return error(403, 'host_rejected');
  if (incoming.pathname !== '/control' && !incoming.pathname.startsWith('/control/')) return error(404, 'not_found');
  const route = incoming.pathname.slice('/control'.length) || '/';
  if (!/^\/(v1(?:\/|$)|healthz$)/.test(route)) return error(404, 'not_found');
  const assertion = request.headers.get('cf-access-jwt-assertion');
  if (!assertion || assertion.length > 16384) return error(401, 'authentication_required');
  const origin = request.headers.get('origin');
  if ((origin && origin !== publicOrigin.origin) || (!['GET', 'HEAD'].includes(request.method) && origin !== publicOrigin.origin)) return error(403, 'origin_rejected');
  const site = request.headers.get('sec-fetch-site');
  if (site && !['same-origin', 'none'].includes(site)) return error(403, 'cross_site_rejected');
  const headers = new Headers();
  for (const name of requestHeaders) if (request.headers.has(name)) headers.set(name, request.headers.get(name));
  headers.set('cf-access-jwt-assertion', assertion);
  // Never forward caller cookies, Authorization, or arbitrary forwarding headers.
  upstream.pathname = route;
  upstream.search = incoming.search;
  try {
    const response = await fetchImpl(upstream.toString(), {
      method: request.method, headers, redirect: 'manual', signal: request.signal,
      ...(!['GET', 'HEAD'].includes(request.method) ? { body: request.body, duplex: 'half' } : {})
    });
    if (response.status >= 300 && response.status < 400 && response.status !== 304) return error(502, 'upstream_redirect_rejected');
    const outgoing = new Headers({ 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' });
    for (const name of responseHeaders) if (response.headers.has(name)) outgoing.set(name, response.headers.get(name));
    return new Response(response.body, { status: response.status, headers: outgoing });
  } catch { return error(502, 'upstream_unavailable'); }
}

export const onRequest = ({ request, env }) => proxyControl(request, env);
