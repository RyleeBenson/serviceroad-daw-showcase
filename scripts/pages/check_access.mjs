// Normal, anonymous Chromium navigation. No UA/header/fingerprint/egress overrides.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ROOT = 'serviceroad-daw.pages.dev';
export const ISSUER = 'rapid-king-a4b2.cloudflareaccess.com';
const PATHS = ['/', '/control/healthz', '/_app/immutable/protection-probe.js'];
const requireCondition = (condition, message) => { if (!condition) throw new Error(message); };

export function matchesLogin(location, requested, audience) {
  try {
    const target = new URL(location);
    const source = new URL(requested);
    return target.protocol === 'https:' && target.hostname === ISSUER && !target.username && !target.password && !target.port &&
      target.pathname === `/cdn-cgi/access/login/${source.hostname}` &&
      JSON.stringify(target.searchParams.getAll('kid')) === JSON.stringify([audience]) &&
      JSON.stringify(target.searchParams.getAll('redirect_url')) === JSON.stringify([source.pathname + source.search]);
  } catch { return false; }
}

export function probeCases(selection, env, deploymentLog = null) {
  const rootAudience = env.PAGES_ROOT_ACCESS_AUDIENCE;
  const previewAudience = env.PAGES_PREVIEW_ACCESS_AUDIENCE;
  requireCondition([rootAudience, previewAudience].every(value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)), 'Read-back root and preview audiences required');
  requireCondition(Number.isSafeInteger(selection.run_id) && selection.run_id > 0, 'Invalid CI run ID');
  requireCondition(selection.branch === 'main' || /^pr-[1-9][0-9]*$/.test(selection.branch), 'Invalid release branch');
  const hosts = new Set([ROOT, `gatecheck-${selection.run_id}.${ROOT}`]);
  if (selection.branch !== 'main') hosts.add(`${selection.branch}.${ROOT}`);
  if (deploymentLog !== null) {
    const found = [...deploymentLog.matchAll(/https:\/\/([a-z0-9-]+\.serviceroad-daw\.pages\.dev)(?:\/|\s|$)/g)].map(match => match[1]);
    requireCondition(found.length > 0, 'No returned deployment URL');
    for (const host of found) hosts.add(host);
  }
  return [...hosts].sort().flatMap(host => PATHS.map(path => ({
    url: `https://${host}${path}`,
    audience: host === ROOT ? rootAudience : previewAudience,
    heading: host === ROOT ? 'Log in to ServiceRoad DAW Root' : 'Log in to ServiceRoad DAW Previews'
  })));
}

export function verifyObservation(probe, observation) {
  requireCondition([302, 303, 307, 308].includes(observation.firstStatus), 'Initial request was not an Access redirect');
  requireCondition(matchesLogin(observation.firstLocation, probe.url, probe.audience), 'Initial redirect identity/path mismatch');
  requireCondition(observation.finalStatus === 200 && matchesLogin(observation.finalURL, probe.url, probe.audience), 'Final Access login identity/path mismatch');
  requireCondition(observation.heading === probe.heading && observation.headingVisible === true, 'Expected Access login heading not visible');
}

export async function check(selection, env, deploymentLog = null) {
  // Cloudflare and repository credentials must not reach the browser process.
  for (const key of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN']) {
    requireCondition(!env[key], `Browser gate must be credential-free: ${key}`);
  }
  requireCondition(env.PAGES_BROWSER_TOOLING, 'Pinned browser tooling directory required');
  const toolingRequire = createRequire(resolve(env.PAGES_BROWSER_TOOLING, 'package.json'));
  requireCondition(toolingRequire('playwright/package.json').version === '1.62.1', 'Unexpected Playwright version');
  const { chromium } = toolingRequire('playwright');
  const probes = probeCases(selection, env, deploymentLog);
  const browser = await chromium.launch({ headless: true });
  try {
    for (const probe of probes) {
      // No saved cookies, authentication state or shared context between probes.
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        const firstResponse = page.waitForResponse(response => response.url() === probe.url && response.request().isNavigationRequest(), { timeout: 30000 });
        const [first, final] = await Promise.all([firstResponse, page.goto(probe.url, { waitUntil: 'domcontentloaded', timeout: 30000 })]);
        const heading = page.getByRole('heading', { name: probe.heading, exact: true });
        const visible = await heading.count() === 1 && await heading.isVisible();
        verifyObservation(probe, {
          firstStatus: first.status(), firstLocation: await first.headerValue('location'),
          finalStatus: final?.status(), finalURL: page.url(), heading: visible ? probe.heading : '', headingVisible: visible
        });
        // Do not log signed/session-bound login query metadata.
        console.log(`Access verified: ${probe.url}`);
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const selection = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const log = process.argv[3] ? await readFile(process.argv[3], 'utf8') : null;
  await check(selection, process.env, log);
}
