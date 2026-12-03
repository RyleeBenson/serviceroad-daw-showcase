import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { downloadVerifiedWav } from '../src/lib/workspace/verified-audio-download.js';

const bytes = Buffer.from('RIFFverified-test-WAVE');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const asset = {
  id: '11111111-1111-4111-8111-111111111111',
  sha256,
  contentType: 'audio/wav',
  byteCount: bytes.byteLength,
  contentUrl: '/v1/assets/11111111-1111-4111-8111-111111111111/content'
};

function environment({ responseType = 'audio/wav', responseBytes = bytes } = {}) {
  const state = { fetches: [], clicked: 0, removed: 0, appended: 0, revoked: [], blob: null, fileName: '' };
  const anchor = {
    href: '', download: '', style: { display: '' },
    click() { state.clicked++; },
    remove() { state.removed++; }
  };
  return {
    state,
    dependencies: {
      fetcher: async (url, options) => {
        state.fetches.push({ url, options });
        return {
          ok: true,
          status: 200,
          headers: { get: name => name.toLowerCase() === 'content-type' ? responseType : null },
          arrayBuffer: async () => responseBytes.buffer.slice(responseBytes.byteOffset, responseBytes.byteOffset + responseBytes.byteLength)
        };
      },
      cryptoApi: webcrypto,
      urlApi: {
        createObjectURL(blob) { state.blob = blob; return 'blob:verified-arrangement'; },
        revokeObjectURL(url) { state.revoked.push(url); }
      },
      documentApi: {
        body: { appendChild(node) { state.appended++; assert.equal(node, anchor); } },
        createElement(tag) { assert.equal(tag, 'a'); return anchor; }
      },
      schedule(callback, delay) { assert.equal(delay, 10000); callback(); return 1; }
    },
    anchor
  };
}

test('verified arrangement download checks receipt and starts a browser file download', async () => {
  const env = environment();
  await downloadVerifiedWav(asset, 'arrangement-test.wav', env.dependencies);
  assert.deepEqual(env.state.fetches.map(item => item.url), [asset.contentUrl]);
  assert.equal(env.state.clicked, 1);
  assert.equal(env.state.appended, 1);
  assert.equal(env.state.removed, 1);
  assert.equal(env.anchor.download, 'arrangement-test.wav');
  assert.equal(env.anchor.href, 'blob:verified-arrangement');
  assert.equal(env.state.blob.type, 'audio/wav');
  assert.deepEqual(env.state.revoked, ['blob:verified-arrangement']);
});

test('verified arrangement download refuses type, byte-count, and hash mismatches before creating a download', async () => {
  const wrongType = environment({ responseType: 'application/octet-stream' });
  await assert.rejects(downloadVerifiedWav(asset, 'arrangement-test.wav', wrongType.dependencies), /content type/);
  assert.equal(wrongType.state.clicked, 0);
  assert.equal(wrongType.state.appended, 0);

  const wrongSize = environment({ responseBytes: Buffer.from('short') });
  await assert.rejects(downloadVerifiedWav(asset, 'arrangement-test.wav', wrongSize.dependencies), /byte count/);
  assert.equal(wrongSize.state.clicked, 0);
  assert.equal(wrongSize.state.appended, 0);

  const wrongHash = environment({ responseBytes: Buffer.from('RIFFdifferent-WAVE') });
  const sameLengthAsset = { ...asset, byteCount: Buffer.byteLength('RIFFdifferent-WAVE') };
  await assert.rejects(downloadVerifiedWav(sameLengthAsset, 'arrangement-test.wav', wrongHash.dependencies), /SHA-256/);
  assert.equal(wrongHash.state.clicked, 0);
  assert.equal(wrongHash.state.appended, 0);
});

test('fresh and historical arrangement receipts both use the verified download handler', async () => {
  const source = await readFile(new URL('../src/lib/workspace/ArrangementPanel.svelte', import.meta.url), 'utf8');
  assert.match(source, /import \{ downloadVerifiedWav \} from '\.\/verified-audio-download\.js'/);
  assert.match(source, /downloadArrangementWav\(renderReceipt!\)/);
  assert.match(source, /downloadArrangementWav\(render\)/);
  assert.equal((source.match(/Verify & download WAV/g) ?? []).length, 2);
});
