import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { compile } from 'svelte/compiler';

const paths = {
  preview: new URL('../src/lib/workspace/SectionPreviewPanel.svelte', import.meta.url),
  workspace: new URL('../src/lib/workspace/SongWorkspace.svelte', import.meta.url),
  arrangement: new URL('../src/lib/workspace/ArrangementPanel.svelte', import.meta.url),
  human: new URL('../src/lib/workspace/HumanSongSurface.svelte', import.meta.url)
};
const [preview, workspace, arrangement, human] = await Promise.all(Object.values(paths).map((path) => readFile(path, 'utf8')));

test('Preview to Arrange components compile and expose a saved-Take-only explicit action', () => {
  for (const [filename, source] of [[paths.preview, preview], [paths.workspace, workspace], [paths.arrangement, arrangement], [paths.human, human]]) {
    assert.doesNotThrow(() => compile(source, { filename: filename.pathname, generate: false }));
  }
  assert.match(preview, /candidateStatus\(candidate\) === 'succeeded' && candidate\.takes\.some\(\(take\) => take\.generationId === candidate\.generationId\)/);
  assert.match(preview, /handoffCandidateTake\(candidate, savedTake\)/);
  assert.match(preview, /Use this Take in Arrange/);
  assert.match(preview, /does not apply Preview direction or approve the music/);
  assert.match(preview, /onUseCandidateTake: \(take: PreviewCandidateRead\['takes'\]\[number\], previewSetId: string, candidateId: string\)/);
  assert.match(preview, /activePreviewSet\.songId\.toLowerCase\(\) !== songId\.toLowerCase\(\)/);
  assert.match(preview, /take\.generationId !== candidate\.generationId/);
});

test('Arrange source selection prioritizes the exact Preview candidate for a Take and falls back to its generic Take row', () => {
  const script = arrangement.match(/<script lang="ts">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, 'ArrangementPanel has a typed script block');
  const ast = ts.createSourceFile('ArrangementPanel.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const helper = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'requestedTakeSource');
  assert.ok(helper, 'Arrange exposes deterministic requested Take source matching');
  const runnable = ts.transpileModule(helper.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const context = vm.createContext({});
  vm.runInContext(`${runnable}; globalThis.resolveRequestedTakeSource = requestedTakeSource;`, context);
  const generic = { key: 'take:1', takeId: 'take-1' };
  const candidateA = { key: 'preview:candidate-a:take-1', takeId: 'take-1', previewCandidateId: 'candidate-a' };
  const candidateB = { key: 'preview:candidate-b:take-1', takeId: 'take-1', previewCandidateId: 'candidate-b' };
  assert.equal(context.resolveRequestedTakeSource([generic, candidateA, candidateB], 'TAKE-1', 'CANDIDATE-B').key, candidateB.key);
  assert.equal(context.resolveRequestedTakeSource([generic], 'take-1', 'candidate-b').key, generic.key);
  assert.match(arrangement, /Promote the candidate-specific row when it arrives/);
});

test('handoff routes the persisted candidate Take through same-Song verification without deciding or placing it', () => {
  assert.match(workspace, /onUseCandidateTake=\{\(take, _previewSetId, candidateId\) => void prepareTakeForArrange\(take, candidateId\)\}/);
  assert.match(workspace, /async function prepareTakeForArrange\(take: ControlTake, previewCandidateId\?: string, estimateClip\?: ArrangementClip\)/);
  assert.match(workspace, /addTakeAudioSource\(songId, take\.id\)/);
  assert.match(workspace, /arrangementRequestedPreviewCandidateId = previewCandidateId \?\? ''/);
  assert.match(workspace, /requestedPreviewCandidateId=\{arrangementRequestedPreviewCandidateId\}/);
  assert.match(human, /export let requestedPreviewCandidateId = ''/);
  assert.match(human, /\{requestedPreviewCandidateId\}/);
  assert.match(arrangement, /source\.previewCandidateId\?\.toLowerCase\(\) === candidateKey/);
  assert.ok(arrangement.includes('takeId: take.id, ...(previewCandidateId ? { previewCandidateId } : {})'));
  assert.doesNotMatch(workspace, /onUseCandidateTake[^\n]*applyPreviewSet|onUseCandidateTake[^\n]*savePreviewDecision/);
});
