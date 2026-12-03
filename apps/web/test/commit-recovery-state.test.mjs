import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const source = readFileSync(new URL('../src/lib/workspace/CommitPanel.svelte', import.meta.url), 'utf8').match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
const ast = ts.createSourceFile('CommitPanel.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const functions = ['sameUuid', 'recoverPending', 'startPolling', 'stopPolling', 'pollCommitStatus'];
const code = functions.map(name => ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name).getText(ast)).join('\n');
const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
for (const delayedList of [false, true]) test(`recovered Commit state survives the watch transition with ${delayedList ? 'delayed' : 'immediate'} history`, async () => {
  const envelope = { commitId: 'saved-commit', songId: 'saved-song', phase: 'commit_submitted' };
  const status = { commit: { id: envelope.commitId, songId: envelope.songId }, generation: { status: 'running' }, job: { status: 'running' } };
  const reads = [];
  let releaseList;
  const listGate = delayedList ? new Promise(resolve => { releaseList = resolve; }) : Promise.resolve();
  const context = vm.createContext({
    pending: envelope, songId: envelope.songId, loadSequence: 0, activeStatus: null, statusMessage: '', errorMessage: '', pollingCommitId: '', pollTimer: null,
    getSongCommit: async id => { reads.push(id); return status; }, refreshCommitList: () => listGate,
    generationPhase: value => value, isTerminal: () => false, isPollingVisible: () => true,
    setTimeout: () => 1, clearTimeout: () => {}, ControlApiError: class extends Error {}, safeError: String
  });
  vm.runInContext(js, context);
  const recovery = context.recoverPending(true);
  if (delayedList) {
    await new Promise(resolve => setImmediate(resolve));
    assert.match(context.statusMessage, /^Commit status recovered:/, 'the recovery notice is transient while history loads');
    releaseList();
  }
  await recovery;
  assert.equal(context.statusMessage, 'Watching saved control-plane status…');
  assert.equal(context.activeStatus, status, 'watch startup retains the recovered record');
  assert.equal(context.pollingCommitId, envelope.commitId);
  assert.equal(context.pending, envelope, 'the same recovery envelope remains saved while running');
  await context.pollCommitStatus(envelope.commitId);
  assert.equal(context.activeStatus, status, 'ongoing polling retains the same recovered record');
  assert.equal(context.statusMessage, 'running · job running.');
  assert.deepEqual(reads, [envelope.commitId, envelope.commitId], 'startup and polling only read the saved identity');
});
