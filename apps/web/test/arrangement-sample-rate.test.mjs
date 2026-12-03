import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';

const component = await readFile(new URL('../src/lib/workspace/ArrangementPanel.svelte', import.meta.url), 'utf8');
const script = component.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
const ast = ts.createSourceFile('ArrangementPanel.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const names = ['frameAtSample', 'clipDurationFrames', 'clipPropertyLocked', 'clipHasLocks', 'canSplitClip', 'canDuplicateClip', 'splitClipAtMidpoint', 'duplicateClipAfterDuration'];
const declarations = names.map(name => ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name).getText(ast)).join('\n');
const compiled = ts.transpileModule(declarations, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
function panel(sourceRate, startSample, endSample, outputRate = 48000) {
  const clip = { id: 'clip', trackId: 'track', source: { assetId: 'asset', sha256: 'a'.repeat(64), sampleRateHz: sourceRate, startSample, endSample }, timelineStartFrame: 12000, fadeInFrames: 0, fadeOutFrames: 0, locks: [], musicalAnchor: { sectionInstanceId: 'opening', tick: 0 } };
  const context = vm.createContext({ arrangementBase: null, structuredClone, crypto: { randomUUID }, disabled: false, statusMessage: '', errorMessage: '', arrangementDraft: { renderSampleRateHz: outputRate, clips: [clip] } });
  context.replaceDraft = value => { context.arrangementDraft = value; };
  vm.runInContext(compiled, context);
  return context;
}
const frame = (sample, sourceRate, outputRate) => Math.floor(sample * outputRate / sourceRate + 0.5);

for (const [sourceRate, outputRate, start, end] of [[44100,48000,22050,110250],[48000,44100,24000,120000],[96000,48000,13,96014],[48000,48000,101,96002]]) {
  test(`actual split/repeat handlers preserve frame boundaries at ${sourceRate} -> ${outputRate}`, () => {
    const c = panel(sourceRate,start,end,outputRate);
    const before = structuredClone(c.arrangementDraft.clips[0]);
    const midpoint = start + Math.floor((end-start)/2);
    const left = frame(midpoint,sourceRate,outputRate)-frame(start,sourceRate,outputRate);
    const right = frame(end,sourceRate,outputRate)-frame(midpoint,sourceRate,outputRate);
    assert.equal(c.clipDurationFrames(before,outputRate),left+right);
    assert.equal(c.canSplitClip(before,outputRate),true);
    c.splitClipAtMidpoint('clip');
    const [a,b] = c.arrangementDraft.clips;
    assert.equal(a.source.endSample,midpoint); assert.equal(b.source.startSample,midpoint);
    assert.equal(b.timelineStartFrame,before.timelineStartFrame+left);
    assert.equal(c.clipDurationFrames(a,outputRate)+c.clipDurationFrames(b,outputRate),left+right);
    assert.equal(b.timelineStartFrame+c.clipDurationFrames(b,outputRate),before.timelineStartFrame+left+right);
    assert.ok(a.musicalAnchor); assert.equal(b.musicalAnchor,undefined);
    const repeat = panel(sourceRate,start,end,outputRate);
    repeat.duplicateClipAfterDuration('clip');
    assert.equal(repeat.arrangementDraft.clips[1].timelineStartFrame,12000+left+right);
    assert.deepEqual(repeat.arrangementDraft.clips[1].source,before.source);
    assert.equal(repeat.arrangementDraft.clips[1].musicalAnchor,undefined);
  });
}
test('split fade guards use timeline frames rather than inverted source-rate conversion', () => {
  const c=panel(44100,22050,110250); const clip=c.arrangementDraft.clips[0];
  clip.fadeInFrames=48000; clip.fadeOutFrames=48000;
  assert.equal(c.canSplitClip(clip,48000),true);
  clip.fadeInFrames=48001; assert.equal(c.canSplitClip(clip,48000),false);
  clip.fadeInFrames=0; clip.locks=['source']; assert.equal(c.canSplitClip(clip,48000),false);
});
