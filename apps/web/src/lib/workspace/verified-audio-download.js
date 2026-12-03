/**
 * @typedef {{ id: string; sha256: string; contentType: string; byteCount: number; contentUrl: string }} VerifiedAudioAsset
 * @typedef {{ click: () => void; remove: () => void; href: string; download: string; style: { display: string } }} DownloadAnchor
 * @typedef {{ body: { appendChild: (node: DownloadAnchor) => unknown }; createElement: (tagName: 'a') => DownloadAnchor }} DownloadDocument
 * @typedef {{ createObjectURL: (blob: Blob) => string; revokeObjectURL: (url: string) => void }} ObjectUrlApi
 * @typedef {{ fetcher?: typeof fetch; cryptoApi?: Pick<Crypto, 'subtle'>; urlApi?: ObjectUrlApi; documentApi?: DownloadDocument; schedule?: typeof setTimeout; isCurrent?: () => boolean }} DownloadDependencies
 */

/**
 * Verify a saved WAV against its durable Asset receipt before triggering a browser download.
 * @param {VerifiedAudioAsset} asset
 * @param {string} fileName
 * @param {DownloadDependencies} [dependencies]
 */
export async function downloadVerifiedWav(asset, fileName, dependencies = {}) {
  const fetcher = dependencies.fetcher ?? fetch;
  const cryptoApi = dependencies.cryptoApi ?? crypto;
  const urlApi = dependencies.urlApi ?? URL;
  const documentApi = dependencies.documentApi ?? /** @type {DownloadDocument} */ (/** @type {unknown} */ (document));
  const schedule = dependencies.schedule ?? setTimeout;

  if (asset.contentType.toLowerCase() !== 'audio/wav') throw new Error('The saved arrangement is not WAV audio.');
  if (!Number.isSafeInteger(asset.byteCount) || asset.byteCount < 1) throw new Error('The saved arrangement byte count is unavailable.');
  if (!/^[a-f0-9]{64}$/i.test(asset.sha256)) throw new Error('The saved arrangement SHA-256 is unavailable.');

  const response = await fetcher(asset.contentUrl, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const responseType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (responseType && responseType !== asset.contentType.toLowerCase()) {
    throw new Error('The downloaded content type does not match the saved arrangement.');
  }
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== asset.byteCount) throw new Error('The downloaded byte count does not match the saved arrangement.');
  const digest = await cryptoApi.subtle.digest('SHA-256', bytes);
  const sha256 = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
  if (sha256.toLowerCase() !== asset.sha256.toLowerCase()) throw new Error('The downloaded SHA-256 does not match the saved arrangement.');

  if (dependencies.isCurrent && !dependencies.isCurrent()) return;

  const objectUrl = urlApi.createObjectURL(new Blob([bytes], { type: asset.contentType }));
  const anchor = documentApi.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName;
  anchor.style.display = 'none';
  documentApi.body.appendChild(anchor);
  try {
    anchor.click();
  } catch (error) {
    anchor.remove();
    urlApi.revokeObjectURL(objectUrl);
    throw error;
  }
  anchor.remove();
  schedule(() => urlApi.revokeObjectURL(objectUrl), 10000);
}
