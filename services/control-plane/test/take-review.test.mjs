import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpError } from '../src/domain.mjs';
import { dispatchCommitRoute, validateEvaluation } from '../src/commit-api.mjs';

const takeId = '12ede89b-09b7-4fc4-99a3-242344fe2b58';
const instanceA = '8f9e4920-3b73-4e66-b8c9-5719c63883de';
const instanceB = '071e5046-b8ab-44d5-b0c3-4a3af79583b5';
const source = {
  commitId: '18df1ed9-ae2b-4f4a-86c5-36c88da3cc91',
  sourcePlanRevisionId: '295f266f-9921-4dd6-a294-9d5d49b65fd5',
  sourcePlanRevisionNumber: 4,
  manifestSha256: 'a'.repeat(64),
  sections: [
    { sectionInstanceId: instanceA, sectionDefinitionId: '3be367cf-349e-42d7-9707-82ddbb66d49e', name: 'Verse', kind: 'Verse', order: 1, occurrence: 1 },
    { sectionInstanceId: instanceB, sectionDefinitionId: 'c25db0d6-433f-4d56-9c8e-7975054905a1', name: 'Chorus', kind: 'Chorus', order: 2, occurrence: 1 }
  ]
};

function fakeRepository() {
  let saved = null;
  let saves = 0;
  return {
    repository: {
      getTakeReviewSource: async id => id === takeId ? structuredClone(source) : null,
      saveTakeEvaluation: async input => {
        saves += 1;
        const normalizedSections = input.sections?.map(section => ({
          ...structuredClone(section),
          name: source.sections.find(item => item.sectionInstanceId === section.sectionInstanceId)?.name,
          sectionDefinitionId: source.sections.find(item => item.sectionInstanceId === section.sectionInstanceId)?.sectionDefinitionId
        }));
        saved = {
          id: 'ca9bda82-a713-4765-9fca-a9846cc4f5c0',
          takeId: input.takeId,
          evaluator: 'service-road-workstation',
          ...Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'takeId' && key !== 'sections')),
          ...(normalizedSections ? { sections: normalizedSections } : {}),
          commitId: source.commitId,
          sourcePlanRevisionId: source.sourcePlanRevisionId,
          sourcePlanRevisionNumber: source.sourcePlanRevisionNumber,
          manifestSha256: source.manifestSha256,
          updatedAt: new Date('2026-09-25T12:00:00.000Z')
        };
        return structuredClone(saved);
      },
      getTakeEvaluation: async id => id === takeId && saved ? structuredClone(saved) : null
    },
    saves: () => saves
  };
}

test('sparse review saves preserve only supplied fields and GET returns persisted lineage', async () => {
  const { repository } = fakeRepository();
  const body = {
    sections: [{ sectionInstanceId: instanceB, traits: [{ trait: 'groove', state: 'keep' }, { trait: 'ending', state: 'change', note: 'Hold the final decay longer.' }] }]
  };
  const put = await dispatchCommitRoute({ method: 'PUT', pathname: `/v1/takes/${takeId}/evaluation`, body }, repository);
  assert.equal(put.status, 200);
  assert.equal(put.body.evaluation.commitId, source.commitId);
  assert.equal(put.body.evaluation.sourcePlanRevisionId, source.sourcePlanRevisionId);
  assert.equal(put.body.evaluation.sourcePlanRevisionNumber, 4);
  assert.equal(put.body.evaluation.manifestSha256, source.manifestSha256);
  assert.equal(put.body.evaluation.rating, undefined);
  assert.equal(put.body.evaluation.sections[0].name, 'Chorus');
  const get = await dispatchCommitRoute({ method: 'GET', pathname: `/v1/takes/${takeId}/evaluation` }, repository);
  assert.deepEqual(get.body.evaluation, put.body.evaluation);
  assert.equal((await dispatchCommitRoute({ method: 'GET', pathname: `/v1/takes/${takeId}/evaluation` }, { getTakeEvaluation: async () => null })).body.evaluation, null);
});

test('section feedback rejects IDs outside the Take Commit PlanSnapshot before saving', async () => {
  const { repository, saves } = fakeRepository();
  await assert.rejects(
    dispatchCommitRoute({ method: 'PUT', pathname: `/v1/takes/${takeId}/evaluation`, body: { sections: [{ sectionInstanceId: '46a6b2b7-bc28-566a-a9d3-9522a6b111d9', traits: [] }] } }, repository),
    error => error instanceof HttpError && error.status === 400 && error.code === 'invalid_evaluation'
  );
  assert.equal(saves(), 0);
});

test('legacy worked and needsWork evaluations remain accepted', () => {
  assert.deepEqual(validateEvaluation({ rating: 'maybe', worked: ['groove'], needsWork: ['chorus'], note: 'The pocket works; revisit the hook.' }), {
    rating: 'maybe', worked: ['groove'], needsWork: ['chorus'], note: 'The pocket works; revisit the hook.'
  });
  assert.deepEqual(validateEvaluation({ rating: null }), { rating: null });
});

test('section review validates trait states, trait names, and duplicate instances', () => {
  assert.deepEqual(validateEvaluation({ sections: [{ sectionInstanceId: instanceA, traits: [{ trait: 'melody', state: 'unsure' }] }] }).sections[0].traits[0], { trait: 'melody', state: 'unsure' });
  for (const bad of [
    { sections: [{ sectionInstanceId: instanceA, traits: [{ trait: 'lyrics', state: 'keep' }, { trait: 'lyrics', state: 'change' }] }] },
    { sections: [{ sectionInstanceId: instanceA, traits: [{ trait: 'vocal', state: 'keep' }] }] },
    { sections: [{ sectionInstanceId: instanceA, traits: [{ trait: 'melody', state: 'maybe' }] }] },
    { sections: [{ sectionInstanceId: instanceA, traits: [] }, { sectionInstanceId: instanceA, traits: [] }] }
  ]) assert.throws(() => validateEvaluation(bad), error => error instanceof HttpError && error.status === 400);
});

test('v3 Take review uses exact case-sensitive occurrence IDs from the immutable Commit score', async () => {
  const { takeReviewSource, bindTakeReviewSections } = await import('../src/commit-repository.mjs');
  const rationalSource = takeReviewSource({ CommitId: source.commitId, ManifestSha256: source.manifestSha256,
    ManifestJson: JSON.stringify({ planRevisionId: source.sourcePlanRevisionId, planSnapshot: {
      sectionInstances: [{ id: instanceA }], composition: { schemaVersion: 3, occurrences: [{ id: 'Verse:A', name: 'Verse A', startBeat: { n: 0, d: 1 }, durationBeats: { n: 4, d: 1 } }] }
    } }) });
  assert.equal(rationalSource.compositionSchemaVersion, 3);
  assert.equal(rationalSource.sections[0].sectionInstanceId, 'Verse:A');
  assert.equal(rationalSource.sections.length, 1);
  let saved = null;
  const repository = {
    getTakeReviewSource: async () => rationalSource,
    saveTakeEvaluation: async request => { saved = { ...request, sections: bindTakeReviewSections(rationalSource, request.sections) }; return saved; }
  };
  const put = body => dispatchCommitRoute({ method: 'PUT', pathname: `/v1/takes/${takeId}/evaluation`, body }, repository);
  await put({ sections: [{ sectionInstanceId: 'Verse:A', traits: [{ trait: 'ending', state: 'keep' }] }] });
  assert.equal(saved.sections[0].name, 'Verse A');
  assert.equal(saved.sections[0].sectionInstanceId, 'Verse:A');
  for (const invalidId of ['verse:a', instanceA, 'other:occurrence']) {
    await assert.rejects(put({ sections: [{ sectionInstanceId: invalidId, traits: [] }] }), /does not belong/);
    assert.throws(() => bindTakeReviewSections(rationalSource, [{ sectionInstanceId: invalidId }]), /does not belong/);
  }
  assert.throws(() => bindTakeReviewSections(rationalSource, [{ sectionInstanceId: 'Verse:A' }, { sectionInstanceId: 'Verse:A' }]), /duplicated/);
  assert.equal(bindTakeReviewSections(source, [{ sectionInstanceId: instanceA.toUpperCase() }])[0].sectionInstanceId, instanceA);
});
