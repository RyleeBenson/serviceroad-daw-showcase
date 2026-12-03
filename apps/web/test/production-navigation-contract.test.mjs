import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { compile } from 'svelte/compiler';
const read = path => readFile(new URL(`../src/${path}`, import.meta.url), 'utf8');
const root = await read('routes/+page.svelte');
const durable = await read('routes/durable/+page.svelte');
const development = await read('routes/development/+page.svelte');
function functionCode(source, name) {
  const script = source.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
  const ast = ts.createSourceFile('component.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const node = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(node, name);
  return ts.transpileModule(node.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
}
test('production shell compiles with one canonical workspace and no direct renderer/storage client', () => {
  assert.doesNotThrow(() => compile(root, { generate: false }));
  assert.equal((root.match(/<SongWorkspace\b/g) || []).length, 1);
  assert.doesNotMatch(root, /\b(runTask|saveTrack|health\(|models\(|localStorage\.setItem)\b/);
  assert.match(root, /<SongLibrary/); assert.match(root, /<BrowserArchive/);
  assert.match(root, /creationMode=\{mode\}/); assert.match(root, /scoreFocused=\{view === 'score'\}/);
  assert.match(development, /\{#if dev\}[\s\S]*<svelte:component/);
  assert.match(durable, /\{#if dev\}\s*<div class="panel generation-panel">/);
});
test('reload raw recovery is status-only; explicit retry preserves the original envelope', async () => {
  class ControlApiError extends Error { constructor(status) { super('not found'); this.status = status; } }
  const payload = { projectId: 'project', songId: 'song', clientGenerationId: 'generation', request: { lyrics: 'exact', options: {} } };
  const pending = { clientGenerationId: 'generation', idempotencyKey: 'original-key', payload };
  const calls = []; let exists = false;
  const context = vm.createContext({ pending, missingAdmission: false, recovering: false, error: '', notice: '', generation: null, ControlApiError,
    getGeneration: async id => { calls.push(['get', id]); if (!exists) throw new ControlApiError(404); return { generation: { id, status: 'running' } }; },
    submitGeneration: async (body, key) => { calls.push(['post', body, key]); exists = true; return { generation: { id: 'generation', status: 'running' } }; },
    schedulePoll() {}, loadResult() {} });
  vm.runInContext(functionCode(durable, 'recoverAdmission'), context);
  await context.recoverAdmission(false);
  assert.equal(context.missingAdmission, true); assert.deepEqual(calls, [['get', 'generation']]);
  await context.recoverAdmission(true);
  assert.equal(calls.filter(call => call[0] === 'post').length, 1);
  assert.equal(calls[2][1], payload); assert.equal(calls[2][2], 'original-key');
  await context.recoverAdmission(false); assert.equal(calls.filter(call => call[0] === 'post').length, 1);
  assert.match(functionCode(durable, 'boot'), /recoverAdmission\(false\)/);
  assert.doesNotMatch(functionCode(durable, 'boot'), /recoverAdmission\(true\)/);
});
test('production raw submission guard blocks a new request before touching state', async () => {
  const context = vm.createContext({ dev: false });
  vm.runInContext(functionCode(durable, 'submit'), context);
  await assert.doesNotReject(context.submit());
});

test('dirty/in-flight Song navigation is guarded without touching saved state', async () => {
  const workspace = await read('lib/workspace/SongWorkspace.svelte');
  const context = vm.createContext({ outlineRecoveryRefreshing:false, audioCreateWorking:false, coproducerAction: '', planSaving: false, reviewedPlanWorking: false, reviewedPlanDirty: true, humanArrangementDirty: false, legacyArrangementDirty: false, coproducerUnsavedPlanEdits: false, coproducerMessage: '', conversationLyrics: '', conversationStyle: '', conversationReferences: '', window: { confirm: () => false, alert() {} } });
  vm.runInContext(functionCode(workspace, 'canLeaveSong'), context);
  assert.equal(context.canLeaveSong(), false);
  context.window.confirm = () => true; assert.equal(context.canLeaveSong(), true);
  context.reviewedPlanWorking = true; assert.equal(context.canLeaveSong(), false);
  context.reviewedPlanWorking = false; context.reviewedPlanDirty = false; assert.equal(context.canLeaveSong(), true);
  for(const key of ['outlineRecoveryRefreshing','audioCreateWorking']){context[key]=true;assert.equal(context.canLeaveSong(),false);context[key]=false;}
  context.window.confirm = () => false;
  context.humanArrangementDirty = true; assert.equal(context.canLeaveSong(), false);
  context.humanArrangementDirty = false; context.legacyArrangementDirty = true; assert.equal(context.canLeaveSong(), false);
});

test('a terminal raw result awaiting assets does not keep SQL awake with retries', () => {
  let timers = 0;
  const context = vm.createContext({ pollingTimer: null, notice: '', setTimeout: () => timers++, clearTimeout() {} });
  vm.runInContext(functionCode(durable, 'reportPendingResult'), context);
  context.reportPendingResult('generation');
  assert.equal(timers, 0);
  assert.match(context.notice, /Use Recover status/);
});
