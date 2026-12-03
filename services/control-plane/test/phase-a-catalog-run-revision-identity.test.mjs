import test from 'node:test';
import assert from 'node:assert/strict';
import {findCatalogRunForRevision} from '../scripts/run-phase-a-catalog.mjs';

const revision='1eb14879-de9c-4eab-914d-0979992353ec';
test('catalog continuation reuses the exact run with SQL uppercase revision identity',()=>{
  const run={id:'retained',state:{baseRevisionId:revision.toUpperCase(),units:[{id:'saved'}]}};
  const before=JSON.stringify(run);
  assert.equal(findCatalogRunForRevision([run],revision),run);
  assert.equal(findCatalogRunForRevision([run],revision.toUpperCase()),run);
  assert.equal(JSON.stringify(run),before);
});
test('catalog continuation does not reuse another revision or malformed missing identity',()=>{
  const other={state:{baseRevisionId:'2eb14879-de9c-4eab-914d-0979992353ec'}};
  assert.equal(findCatalogRunForRevision([{},other],revision),undefined);
});
test('catalog continuation rejects a malformed requested revision',()=>{
  assert.throws(()=>findCatalogRunForRevision([],'not-a-revision'),/UUID/i);
});
const review={id:'47c8bf6a-7c52-4935-a021-0b9a0c15bff5',planSha256:'a'.repeat(64),referenceSetSha256:'b'.repeat(64)};
const currentRun={id:'ba448cdd-fb06-4668-be8a-1b450f103003',reviewId:review.id.toUpperCase(),state:{baseRevisionId:revision.toUpperCase(),planSha256:review.planSha256,referenceSetSha256:review.referenceSetSha256}};
test('catalog retained run must belong to exact current approval and reference pins',()=>{
  const stale={...currentRun,reviewId:'57c8bf6a-7c52-4935-a021-0b9a0c15bff5'};
  const changedRefs={...currentRun,state:{...currentRun.state,referenceSetSha256:'c'.repeat(64)}};
  assert.equal(findCatalogRunForRevision([stale,changedRefs,currentRun],revision,{review}),currentRun);
  assert.equal(findCatalogRunForRevision([stale,changedRefs],revision,{review}),undefined);
});
test('catalog multiple matching runs need an exact saved run identity',()=>{
  const second={...currentRun,id:'ca448cdd-fb06-4668-be8a-1b450f103003'};
  assert.throws(()=>findCatalogRunForRevision([second,currentRun],revision,{review}),/Multiple catalog runs/);
  assert.equal(findCatalogRunForRevision([second,currentRun],revision,{review,preferredRunId:currentRun.id.toUpperCase()}),currentRun);
});
