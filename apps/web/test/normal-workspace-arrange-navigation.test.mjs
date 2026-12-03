import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { compile } from 'svelte/compiler';

const surfacePath = new URL('../src/lib/workspace/HumanSongSurface.svelte', import.meta.url);
const workspacePath = new URL('../src/lib/workspace/SongWorkspace.svelte', import.meta.url);
const surface = await readFile(surfacePath, 'utf8');
const workspace = await readFile(workspacePath, 'utf8');

test('the normal Song surface compiles with an embedded arrangement view', () => {
  assert.doesNotThrow(() => compile(surface, { filename: surfacePath.pathname, generate: false }));
  assert.match(surface, /<ArrangementPanel[\s\S]*?onSaveArrangement=\{onSaveArrangement\}/);
  assert.match(surface, /onTools\('arrange'\).*disabled=\{!canOpenArrange\}/);
});

test('Arrange opens in the same Song surface and keeps the panel mounted on return', () => {
  const script = workspace.match(/<script lang="ts">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, 'SongWorkspace has a typed script block');
  const ast = ts.createSourceFile('SongWorkspace.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const handler = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'openHumanTools');
  assert.ok(handler, 'normal Song toolbar handler exists');
  const runnable = ts.transpileModule(handler.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const views=[];
  const context = vm.createContext({ humanSongSurface:{openWorkspaceTool:view=>views.push(view)}, activeLens: 'discuss', arrangementPanelVisited: false, showLegacyTools: false, humanWorkspace: true });
  vm.runInContext(runnable, context);

  context.openHumanTools('arrange');
  assert.equal(context.activeLens, 'arrange');
  assert.equal(context.arrangementPanelVisited, true);
  assert.equal(context.showLegacyTools, false);
  assert.match(workspace, /arrangementActive=\{activeLens==='arrange'\}/);
  assert.match(workspace, /onSaveArrangement=\{saveArrangementRevision\}/);
  assert.match(workspace, /\{#if humanWorkspace\}\s*<div class:human-surface-hidden=\{showLegacyTools\}>\s*<HumanSongSurface/);
  assert.match(workspace, /\{#if !humanWorkspace \|\| showLegacyTools\}/);
  assert.match(workspace, /\.human-surface-hidden\s*\{\s*display:\s*none\s*;\s*\}/);
  assert.match(workspace, /\{#if !humanWorkspace && arrangementPanelVisited && workspaceSource === 'durable' && openedSong && durablePlan\}/, 'human workspace uses only the embedded ArrangementPanel');
  assert.match(surface, /class:arrangement-lens-hidden=\{!arrangementActive\}/);
  assert.ok(surface.indexOf('aria-label="Your saved songs"') < surface.indexOf('class:arrangement-lens-hidden={arrangementActive}'), 'Song switcher remains outside the region hidden in Arrange');

  context.openHumanTools('plan');
  assert.equal(context.activeLens, 'plan');
  assert.equal(context.showLegacyTools, false, 'Plan stays in the normal Song workspace');
  assert.equal(context.arrangementPanelVisited, true);
  context.openHumanTools('arrange');
  assert.equal(context.activeLens, 'arrange');
  assert.equal(context.showLegacyTools, false, 'returning from legacy tools opens the embedded Arrange view');
  assert.match(workspace, /onclick=\{\(\) => openHumanTools\('arrange'\)\}/);
  for(const view of ['preview','commit']){context.openHumanTools(view);assert.equal(context.activeLens,view);assert.equal(context.showLegacyTools,false);}
  assert.deepEqual(views,['arrange','plan','arrange','preview','commit']);
  context.humanWorkspace=false;context.openHumanTools('plan');assert.equal(context.showLegacyTools,true);assert.equal(views.length,5,'legacy workspace does not invoke normal workspace tools');
});
