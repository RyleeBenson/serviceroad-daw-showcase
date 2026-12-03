import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { compile } from 'svelte/compiler';

const path = new URL('../src/lib/workspace/DurableAudioWorkbench.svelte', import.meta.url);
const source = await readFile(path, 'utf8');
const script = source.match(/<script lang="ts">([\s\S]*?)<\/script>/)?.[1];
assert.ok(script, 'workbench has a typed script block');

function componentFunctions(names) {
  const ast = ts.createSourceFile('DurableAudioWorkbench.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  return names.map((name) => {
    const node = ast.statements.find((item) => ts.isFunctionDeclaration(item) && item.name?.text === name);
    assert.ok(node, `component declares ${name}`);
    return node.getText(ast);
  }).join('\n');
}

function reactiveValue(name, state) {
  const ast = ts.createSourceFile('DurableAudioWorkbench.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const statement = ast.statements.find((item) => ts.isLabeledStatement(item)
    && item.label.text === '$'
    && ts.isExpressionStatement(item.statement)
    && ts.isBinaryExpression(item.statement.expression)
    && ts.isIdentifier(item.statement.expression.left)
    && item.statement.expression.left.text === name);
  assert.ok(statement, `component declares reactive ${name}`);
  const expression = statement.statement.expression.right.getText(ast);
  const runnable = ts.transpileModule(`globalThis.value = ${expression};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
  }).outputText;
  const context = vm.createContext({ ...state });
  vm.runInContext(runnable, context);
  return context.value;
}

test('sample editor compiles and exposes explicit, optional owner metadata controls only for literal samples', () => {
  assert.doesNotThrow(() => compile(source, { filename: path.pathname, generate: false }));
  assert.match(source, /\{#if regionIntent === 'literal_sample'\}[\s\S]*?Sample type/);
  assert.match(source, /value="one_shot">One-shot/);
  assert.match(source, /value="loop">Loop/);
  assert.match(source, /Declared BPM \(optional\)/);
  assert.match(source, /Declared key \(optional\)/);
  assert.match(source, /region\.sampleType \?\? null/);
  assert.match(source, /region\.tempoBpm \?\? undefined/);
  assert.match(source, /region\.musicalKey \?\? ''/);
  assert.match(source, /\(sampleType \?\? null\) !== selectedRegion\.sampleType/);
  assert.match(source, /regionIntent !== 'literal_sample' \|\| selectedRegion \|\| sampleType/);
});

test('metadata payload retains the exact chosen asset and half-open sample range', () => {
  const runnable = ts.transpileModule(componentFunctions(['savePayload', 'handleRegionIntentChange']), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
  }).outputText;
  const context = vm.createContext({
    selectedSource: { asset: { id: 'source-asset-7' } },
    draftRange: { startSample: 1200, endSample: 4812 },
    rangeValid: true,
    regionIntent: 'literal_sample',
    sampleType: 'loop',
    tempoBpmInput: 92.5,
    musicalKey: 'D minor',
    selectedSampleRate: 48000,
    regionLabel: 'picked phrase',
    sectionOptions: [],
    formatDuration: () => '0:0.1'
  });
  vm.runInContext(`${runnable}\nglobalThis.makePayload = savePayload; globalThis.changeIntent = handleRegionIntentChange;`, context);
  const payload = context.makePayload();
  assert.equal(payload.sourceAssetId, 'source-asset-7');
  assert.equal(payload.startSample, 1200);
  assert.equal(payload.endSample, 4812);
  assert.equal(payload.sampleRateHz, 48000);
  assert.equal(payload.sampleType, 'loop');
  assert.equal(payload.tempoBpm, 92.5);
  assert.equal(payload.musicalKey, 'D minor');

  context.regionIntent = 'flip';
  context.changeIntent();
  assert.equal(context.sampleType, null);
  assert.equal(context.tempoBpmInput, undefined);
  assert.equal(context.musicalKey, '');
  const flipPayload = context.makePayload();
  assert.equal(flipPayload.sourceAssetId, 'source-asset-7');
  assert.equal(flipPayload.startSample, 1200);
  assert.equal(flipPayload.endSample, 4812);
  assert.equal(flipPayload.sampleType, null);
  assert.equal(flipPayload.tempoBpm, null);
  assert.equal(flipPayload.musicalKey, null);
});

test('choosing literal sample does not assign classification or inferred tempo/key', () => {
  const runnable = ts.transpileModule(componentFunctions(['handleRegionIntentChange']), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
  }).outputText;
  const context = vm.createContext({ regionIntent: 'literal_sample', sampleType: null, tempoBpmInput: undefined, musicalKey: '' });
  vm.runInContext(`${runnable}\nglobalThis.changeIntent = handleRegionIntentChange;`, context);
  context.changeIntent();
  assert.equal(context.sampleType, null);
  assert.equal(context.tempoBpmInput, undefined);
  assert.equal(context.musicalKey, '');
});

test('three-decimal BPM is invalid and disables saving', () => {
  const state = {
    tempoBpmInput: 120.123,
    selectedSource: {},
    rangeValid: true,
    regionIntent: 'literal_sample',
    selectedRegion: null,
    sampleType: 'one_shot',
    busy: '',
    regionDirty: false
  };
  const invalidBpmValid = reactiveValue('sampleMetadataValid', state);
  assert.equal(invalidBpmValid, false);
  assert.equal(reactiveValue('canSaveRegion', { ...state, sampleMetadataValid: invalidBpmValid }), false);
  const validBpmState = { ...state, tempoBpmInput: 120.12 };
  const validBpm = reactiveValue('sampleMetadataValid', validBpmState);
  assert.equal(validBpm, true);
  assert.equal(reactiveValue('canSaveRegion', { ...validBpmState, sampleMetadataValid: validBpm }), true);
});
