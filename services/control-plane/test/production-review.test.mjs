import test from 'node:test';
import assert from 'node:assert/strict';
import { createProductionReview, validateProductionReview } from '../src/production-review.mjs';
import { compileProductionDecision } from '../src/production-compiler.mjs';
import { productionHash } from '../src/production-decision.mjs';
import { sha256Hex, stableUuid } from '../src/domain.mjs';
import { productionFixture, runtime } from './fixtures/production-fixture.mjs';
function fixture() {
  const f = productionFixture(), compilation = compileProductionDecision({ ...f, compiledCommit: f.commit() });
  const bytes = Buffer.from('synthetic offline returned asset identity; not real music');
  const outputs = [{ assetId: stableUuid('production-output'), bytes, sha256: sha256Hex(bytes), byteCount: bytes.length }];
  return { compilation, outputs };
}
test('review retains exact input/output hashes and leaves quality, listening and taste unqualified', () => {
  const f = fixture(), review = createProductionReview(f);
  assert.equal(review.binding.exactEffectiveInputHash, f.compilation.exactEffectiveInputHash); assert.equal(review.binding.compilationHash, f.compilation.contentHash);
  assert.equal(review.outputs[0].sha256, sha256Hex(f.outputs[0].bytes)); assert.equal(review.outputs[0].bytesVerifiedHere, true);
  assert.equal(review.technical.status, 'unqualified'); assert.equal(review.sourceInfluence.status, 'unqualified'); assert.equal(review.productionQuality.status, 'unqualified'); assert.equal(review.ownerListening.status, 'not_performed');
  assert.equal(review.acceptance.automaticallyAccepted, false); assert.equal(review.acceptance.acceptedAssetChanged, false); assert.ok(Object.isFrozen(review));
  assert.deepEqual(validateProductionReview(JSON.parse(JSON.stringify(review)), f), review);
});
test('technical validity and explicit listening feedback never perform Keep or promise preservation', () => {
  const f = fixture();
  const review = createProductionReview({ ...f, technicalChecks: [{ id: 'wav-format', status: 'passed', detail: 'Mocked format check for this offline fixture.', evidenceHash: sha256Hex('format-receipt') }], ownerFeedback: { reviewerId: 'song-owner', rating: 'keep', note: 'A useful idea in this test feedback.', listenedAssetHashes: [f.outputs[0].sha256] } });
  assert.equal(review.technical.status, 'checks_passed'); assert.equal(review.ownerListening.rating, 'keep'); assert.equal(review.preservation.exactPcmProof, false); assert.equal(review.acceptance.automaticallyAccepted, false);
  assert.equal(review.productionQuality.status, 'unqualified');
});
test('mutated input/output bytes, asset identities and review content fail closed', () => {
  const f = fixture(), review = createProductionReview(f);
  const changed = structuredClone(f.compilation); changed.exactEffectiveInput += ' '; assert.throws(() => createProductionReview({ ...f, compilation: changed }), /hash differs/);
  assert.throws(() => createProductionReview({ ...f, outputs: [{ ...f.outputs[0], bytes: Buffer.from('different') }] }), /exact retained asset hash/);
  assert.throws(() => validateProductionReview(review, { compilation: f.compilation, outputs: [{ ...f.outputs[0], sha256: 'b'.repeat(64) }] }), /asset identities/);
  const forged = structuredClone(review); forged.acceptance.automaticallyAccepted = true; const { contentHash, ...body } = forged; forged.contentHash = productionHash(body); assert.throws(() => validateProductionReview(forged), /automatically accept/);
  const revised = structuredClone(review); revised.productionQuality.status = 'passed'; assert.throws(() => validateProductionReview(revised), /hash mismatch/);
});
test('saved asset hashes remain explicit unverified-here identities and feedback cannot name other assets', () => {
  const f = fixture(); delete f.outputs[0].bytes; const review = createProductionReview(f); assert.equal(review.outputs[0].bytesVerifiedHere, false); assert.equal(review.outputs[0].identityEvidence, 'server_saved_asset_hash');
  assert.throws(() => createProductionReview({ ...f, ownerFeedback: { reviewerId: 'song-owner', rating: 'keep', note: 'Different source', listenedAssetHashes: ['b'.repeat(64)] } }), /exact returned assets/);
});

test('rehashing a fake quality pass or altered source binding cannot forge review qualification', () => {
  const f = fixture(), review = createProductionReview(f);
  for (const mutate of [value => { value.productionQuality.status = 'passed'; }, value => { value.preservation.exactPcmProof = true; }, value => { value.ownerListening = { status: 'machine_accepted' }; }, value => { value.binding.sourceSetHash = 'a'.repeat(64); }]) {
    const forged = structuredClone(review); mutate(forged); const { contentHash, ...body } = forged; forged.contentHash = productionHash(body);
    assert.throws(() => validateProductionReview(forged, f));
  }
});
