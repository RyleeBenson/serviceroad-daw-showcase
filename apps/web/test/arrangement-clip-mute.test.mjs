import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

async function handlers(filename, names, state = {}) {
  const component = await readFile(new URL(filename, import.meta.url), 'utf8');
  const script = component.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
  const ast = ts.createSourceFile('Arrangement.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  // Run the component's actual handlers without an external browser or Song.
  const declarations = names.map(name => {
    const node = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(node, `Component handler ${name} exists`);
    return node.getText(ast);
  }).join('\n');
  const compiled = ts.transpileModule(declarations, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const context = vm.createContext({ structuredClone, ...state });
  vm.runInContext(compiled, context);
  return context;
}
const panel = '../src/lib/workspace/ArrangementPanel.svelte';
const audition = '../src/lib/workspace/ArrangementAudition.svelte';
function fixture() {
  const clip = { id: 'clip-one', trackId: 'track', source: { assetId: 'asset', sha256: 'a'.repeat(64), sampleRateHz: 48000, startSample: 0, endSample: 4800 },
    timelineStartFrame: 0, musicalAnchor: { tick: 0, basis: 'planned' }, sectionInstanceId: 'section',
    muted: false, gainDb: 0, pan: 0, fadeInFrames: 0, fadeOutFrames: 0, playbackRate: 1, locks: [] };
  return { id: 'arrangement', renderSampleRateHz: 48000,
    tracks: [{ id: 'track', name: 'Audio', muted: false, solo: false, locks: [] }],
    clips: [clip, { ...structuredClone(clip), id: 'clip-two' }] };
}
async function editor(overrides = {}) {
  return handlers(panel, ['clipPropertyLocked', 'replaceDraft', 'updateClip', 'undoDraftEdit', 'saveArrangement'], {
    songId: 'song', plan: { songId: 'song', currentRevision: { id: 'revision' } }, arrangementSessionId: 0, saveRequestId: 0, savedArrangement: null, arrangementBase: null,
    arrangementDraft: fixture(), selectedTrackId: 'track', disabled: false, hasUndo: false, undoDraft: null,
    canUndo: true, tickEditByClip: {}, sectionEditByClip: {}, statusMessage: '', errorMessage: '',
    saving: false, isDirty: true, arrangementConflict: false, initializedPlanRevisionId: 'revision', validateDraft: () => [], onSaveArrangement: async () => true, ...overrides
  });
}

test('clip mute updates only the selected clip and actual Undo restores its complete source/placement state', async () => {
  const context = await editor();
  const original = structuredClone(context.arrangementDraft);
  context.updateClip('clip-two', { muted: true });
  assert.equal(context.arrangementDraft.clips[0].muted, false);
  assert.equal(context.arrangementDraft.clips[1].muted, true);
  assert.deepEqual(context.arrangementDraft.clips[1].source, original.clips[1].source);
  assert.deepEqual(context.arrangementDraft.clips[1].musicalAnchor, original.clips[1].musicalAnchor);
  assert.equal(context.hasUndo, true);
  context.undoDraftEdit();
  assert.deepEqual(context.arrangementDraft, original);
  assert.equal(context.hasUndo, false);
  context.updateClip('clip-two', { muted: true });
  context.updateClip('clip-two', { muted: false });
  assert.deepEqual(context.arrangementDraft, original);
});

test('clip mute obeys disabled/locked controls and is passed intact to the existing Plan save callback', async () => {
  const context = await editor();
  context.disabled = true; context.updateClip('clip-two', { muted: true });
  assert.equal(context.arrangementDraft.clips[1].muted, false);
  context.disabled = false; context.arrangementDraft.clips[1].locks = ['muted'];
  context.updateClip('clip-two', { muted: true });
  assert.equal(context.arrangementDraft.clips[1].muted, false);
  context.arrangementDraft.clips[1].locks = []; context.updateClip('clip-two', { muted: true });
  let received;
  context.onSaveArrangement = async document => { received = document; return true; };
  await context.saveArrangement();
  assert.equal(received.clips[1].muted, true);
  assert.equal(received.clips[0].muted, false);
  assert.equal(context.hasUndo, false);
  assert.equal(context.saving, false);
  assert.notEqual(received, context.arrangementDraft, 'save callback receives an independent document');
});

test('actual browser audition clip selection omits a muted clip and restores it on unmute', async () => {
  const context = await handlers(audition, ['validClip', 'getAudibleClips'], { lower: value => value.toLowerCase() });
  const document = fixture();
  assert.equal(context.getAudibleClips(document).length, 2);
  document.clips[1].muted = true;
  assert.deepEqual(Array.from(context.getAudibleClips(document), entry => entry.clip.id), ['clip-one']);
  document.clips[1].muted = false;
  assert.equal(context.getAudibleClips(document).length, 2);
});
