import test from 'node:test';
import assert from 'node:assert/strict';
import { sameStemRegion, stemJobMatchesSelection, stemSeparationKey, stemRegionError, stemJobRoles } from '../src/lib/workspace/stem-selection-state.ts';
const song = '22222222-2222-4222-8222-222222222222', asset = '33333333-3333-4333-8333-333333333333', hash = 'a'.repeat(64);
const region = { startSample: 2400000, endSample: 3120000, sampleRateHz: 48000 };
test('legacy full-source request key is unchanged; exact ranges are stable and distinct', async () => {
  assert.equal(await stemSeparationKey(song, asset, hash), `stem-${song}-${asset}-${hash}`);
  const key = await stemSeparationKey(song, asset, hash, region);
  assert.equal(key, await stemSeparationKey(song.toUpperCase(), asset.toUpperCase(), hash.toUpperCase(), { ...region }));
  assert.ok(key.length <= 160);
  for (const changed of [{ ...region, startSample: region.startSample + 1 }, { ...region, endSample: region.endSample - 1 }, { ...region, sampleRateHz: 44100 }]) assert.notEqual(key, await stemSeparationKey(song, asset, hash, changed));
  assert.notEqual(key, await stemSeparationKey(song, asset, 'b'.repeat(64), region));
});
test('full-source and other-excerpt retained jobs do not block or replace the chosen excerpt', () => {
  assert.equal(stemJobMatchesSelection({ sourceAssetId: asset }, asset, region), false);
  assert.equal(stemJobMatchesSelection({ sourceAssetId: asset, sourceRegion: region }, asset, { ...region }), true);
  assert.equal(stemJobMatchesSelection({ sourceAssetId: asset, sourceRegion: region }, asset), false);
  assert.equal(stemJobMatchesSelection({ sourceAssetId: asset, sourceRegion: { ...region, startSample: 0 } }, asset, region), false);
  assert.equal(sameStemRegion(null, undefined), true);
});
test('saved excerpt must retain exact parent sample grid; invalid data never requests the whole source', () => {
  const source = { decodeSampleRateHz: 48000, sampleCount: 11356800 };
  assert.equal(stemRegionError(source, region), '');
  for (const bad of [{ ...region, startSample: -1 }, { ...region, endSample: source.sampleCount + 1 }, { ...region, endSample: region.startSample }, { ...region, sampleRateHz: 44100 }, { ...region, startSample: 0.5 }]) assert.match(stemRegionError(source, bad), /whole recording was not substituted/);
});


test('explicit six model has separate whole/excerpt identities and fixed six-category contract',async()=>{
 const four=await stemSeparationKey(song,asset,hash,region),six=await stemSeparationKey(song,asset,hash,region,'htdemucs_6s');
 assert.notEqual(four,six);assert.equal(six,await stemSeparationKey(song,asset,hash,region,'htdemucs_6s'));assert.ok(six.length<=160);
 assert.notEqual(await stemSeparationKey(song,asset,hash),await stemSeparationKey(song,asset,hash,undefined,'htdemucs_6s'));
 assert.equal(stemJobMatchesSelection({sourceAssetId:asset,sourceRegion:region},asset,region,'htdemucs_6s'),false);
 assert.equal(stemJobMatchesSelection({sourceAssetId:asset,sourceRegion:region,modelName:'htdemucs_6s'},asset,region,'htdemucs_6s'),true);
 assert.deepEqual(stemJobRoles({}),['drums','bass','other','vocals']);
 assert.deepEqual(stemJobRoles({modelName:'htdemucs_6s'}),['drums','bass','other','vocals','guitar','piano']);
 assert.deepEqual(stemJobRoles({modelName:'invented'}),[]);
});
