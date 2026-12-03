import test from 'node:test';
import assert from 'node:assert/strict';
import catalog from './fixtures/phase-a-catalog-v1.mjs';
import {parseCatalogRunnerArgs,selectCatalogCases} from '../scripts/run-phase-a-catalog.mjs';

const caseIds=catalog.cases.map(item=>item.caseId);

test('default catalog selection preserves the complete declared order',()=>{
  const selected=selectCatalogCases();
  assert.equal(selected.length,80);
  assert.deepEqual(selected.map(item=>item.caseId),caseIds);
});

test('repeatable CLI skips exclude active workers while retaining deterministic order',()=>{
  const active=['style-pop-1','style-jazz-1','stress-percussion-only'];
  const options=parseCatalogRunnerArgs([
    '--concurrency','3',
    '--skip-case',active[0],
    '--skip-case',active[1],
    '--skip-case',active[2]
  ]);
  const first=selectCatalogCases(options).map(item=>item.caseId);
  const second=selectCatalogCases(options).map(item=>item.caseId);
  const expected=caseIds.filter(id=>!active.includes(id));
  assert.equal(first.length,77);
  assert.deepEqual(first,expected);
  assert.deepEqual(second,expected);
  assert.equal(new Set(first).size,77);
});

test('comma-separated skip-cases and repeated skip-case values can be combined',()=>{
  const options=parseCatalogRunnerArgs([
    '--skip-cases=style-pop-1,style-jazz-1',
    '--skip-case','stress-percussion-only',
    '--retry-failed'
  ]);
  assert.equal(options.retryFailed,true);
  assert.deepEqual(
    selectCatalogCases(options).map(item=>item.caseId),
    caseIds.filter(id=>!['style-pop-1','style-jazz-1','stress-percussion-only'].includes(id))
  );
});

test('the existing singular skipCaseId API remains supported',()=>{
  assert.deepEqual(
    selectCatalogCases({skipCaseId:'style-pop-1'}).map(item=>item.caseId),
    caseIds.filter(id=>id!=='style-pop-1')
  );
});

test('unknown skips and an empty selected set fail before any case starts',()=>{
  assert.throws(()=>selectCatalogCases({skipCaseId:'style-not-in-this-catalog'}),/Unknown catalog skip case/);
  assert.throws(()=>selectCatalogCases({caseId:'style-pop-1',skipCaseIds:['style-pop-1']}),/No catalog cases remain/);
});

test('runner arguments reject missing or conflicting singular options',()=>{
  assert.throws(()=>parseCatalogRunnerArgs(['--skip-case']),/requires a value/);
  assert.throws(()=>parseCatalogRunnerArgs(['--case','style-pop-1','--case','style-jazz-1']),/Use --case once/);
  assert.throws(()=>parseCatalogRunnerArgs(['--concurrency','4']),/one to three/);
});
