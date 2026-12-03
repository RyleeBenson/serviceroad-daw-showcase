import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const root = new URL('../', import.meta.url);
const patchRoot = new URL('native-patches/htdemucs-six-stems/', root);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const PATCH_SHA = '8913dd3d94c188f46e6e98d2eb74bb4a940882988079ce278958aec0e4a25faf';
const BASE = 'f2b4937306daa25f5c78520f3c626ed31495a37a';

test('six-stem native patch is exact, narrow, and retains the four-stem registration', async () => {
  const patchBytes = await readFile(new URL('pr-694.patch', patchRoot));
  const patch = patchBytes.toString('utf8');
  const provenance = JSON.parse(await readFile(new URL('PROVENANCE.json', patchRoot), 'utf8'));
  assert.equal(sha256(patchBytes), PATCH_SHA);
  assert.equal(provenance.patchSha256, PATCH_SHA);
  assert.equal(provenance.baseCommit, BASE);
  assert.equal(provenance.upstreamCommit, '94bd4656399180befc141b17bd6696bf84df0a9f');
  assert.deepEqual(provenance.adaptations, []);
  const paths = [...patch.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].map(match => {
    assert.equal(match[1], match[2]);
    return match[1];
  });
  assert.deepEqual(paths, provenance.selection);
  assert.equal(paths.length, 7);
  assert.ok(paths.every(path => path === 'CMakeLists.txt' || path === 'model_specs/htdemucs_6stems.json' || /^(include\/engine|src)\/models\/demucs\//.test(path)));
  assert.match(patch, /\+        engine::models::demucs::make_htdemucs_6stems_loader/);
  assert.doesNotMatch(patch, /^-        engine::models::demucs::make_htdemucs_loader/m);
  assert.match(patch, /\+    bool has_channel_sampler = false;/);
  assert.match(patch, /ScaledDotProductAttentionLowering::Explicit/);
  assert.match(patch, /release_backend_graph_resources\(backend_, graph_, true\)/);
});

test('CPU packaging verifies patch and both pinned model artifacts without inference', async () => {
  const docker = await readFile(new URL('Dockerfile', root), 'utf8');
  const stem = docker.split('FROM gcc:13-bookworm AS stem-builder')[1].split('FROM python:')[0];
  assert.ok(stem.includes('git fetch --depth 1 origin ' + BASE));
  assert.ok(stem.includes(PATCH_SHA + '  /opt/service-road-stem-patches/pr-694.patch'));
  assert.ok(stem.indexOf('sha256sum -c -') < stem.indexOf('git apply --check'));
  assert.match(stem, /git apply --check[^\n]*\n[^\n]*git apply /);
  assert.match(stem, /-DAUDIOCPP_MODELS=htdemucs /);
  assert.match(stem, /-DENGINE_ENABLE_CUDA=OFF/);
  assert.match(stem, /source\/htdemucs-six.patch.sha256/);
  assert.match(stem, /source\/commit.txt/);
  assert.match(stem, /f8c54ba35df95aafea7881eac214b58ec18a73cbcb6ff5a90f4b762631a286b6/);
  assert.match(stem, /1db9bd58af6995d8caab209c99f5a284212e5bd0654fbfd7e50ce1d5ac140ba9/);
  assert.match(stem, /= 84059168/);
  assert.match(stem, /= 54919200/);
  assert.doesNotMatch(stem, /--task sep|--audio |--out-dir /);
  const license = await readFile(new URL('LICENSE-Demucs', patchRoot));
  assert.equal(sha256(license), 'cf9b17822d1fcd4ff32ccbe14183386fb3adf6f2ff92dc184130823f7fc28173');
  assert.match(stem, /source\/LICENSE-Demucs/);
});

