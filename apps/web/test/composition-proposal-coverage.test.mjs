import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { compile } from 'svelte/compiler';
import { blankSongPlan, validateSongPlanDocument } from '../../../services/control-plane/src/song-plan.mjs';
import { stableUuid } from '../../../services/control-plane/src/domain.mjs';
import { buildCompositionSelectionContext, normalizeCompositionSelection } from '../../../services/control-plane/src/composition-edit-operations.mjs';
import { deriveCompositionRehearsal } from '../../../services/control-plane/src/composition-score.mjs';
import { compileCoproducerProposal } from '../../../services/control-plane/src/coproducer.mjs';

const componentUrl = new URL('../src/lib/workspace/SongWorkspace.svelte', import.meta.url);
const component = await readFile(componentUrl, 'utf8');
const filename = componentUrl.pathname;
const ast = ts.createSourceFile(filename, component, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

function panel(functionNames) {
  const declarations = functionNames.map(name => {
    const node = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(node, `SongWorkspace function ${name} exists`);
    return node.getText(ast);
  }).join('\n');
  const compiled = ts.transpileModule(declarations, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const context = vm.createContext({ structuredClone, TextEncoder });
  vm.runInContext(compiled, context);
  return context;
}

const songId = 'd982e609-5b80-4d90-beb3-e1e9accc0ef0';
const revisionId = '761b92f5-94a0-4d37-a812-408199fa1f50';

function initialCompositionOperation() {
  const events = Array.from({ length: 8 }, (_, index) => ({
    bar: index + 1, start16th: 0, duration16ths: 8, kind: 'note', midi: 60 + (index % 3)
  })).flatMap(note => [note, { bar: note.bar, start16th: 8, duration16ths: 8, kind: 'rest', midi: null }]);
  return {
    type: 'draft_song_composition', title: 'Synthetic open draft', key: 'C', meter: { numerator: 4, denominator: 4 },
    tempoMap: [{ bar: 1, bpm: 120, feltPulse: 'steady quarter-note pulse' }],
    sections: [
      { name: 'A', kind: 'opening', purpose: 'Introduce the supplied musical idea.', barCount: 4, roles: ['guitar'] },
      { name: 'B', kind: 'continuation', purpose: 'Develop the supplied musical idea.', barCount: 4, roles: ['guitar'] }
    ],
    tracks: [{ id: 'guitar', name: 'Guitar', role: 'guitar', behavior: 'A compact repeated note-and-rest phrase.', events }],
    harmony: Array.from({ length: 8 }, (_, index) => ({
      bar: index + 1, start16th: 0, duration16ths: 16, symbol: 'C', bassMidi: 36, voicingMidi: [48, 52, 55]
    })),
    explanation: 'A synthetic test response based only on the supplied brief.'
  };
}

function response(operations) {
  return {
    summary: 'A bounded synthetic proposal.', rationale: 'The test verifies the compiled score change reaches the normal Song workspace.',
    assumptions: [], questions: [], warnings: [], keep: [], noChange: [], operations
  };
}

function compiledBaseDocument({ repeatedHarmony = false, accidentalCarry = false } = {}) {
  const draft = compileCoproducerProposal({
    document: blankSongPlan(), response: response([initialCompositionOperation()]), idSeed: stableUuid('ui-coverage-initial-draft'),
    requestMode: 'conversation', requestMessage: 'Use my brief to compose a short symbolic draft.',
    context: { kind: 'song', id: songId, basePlanRevisionId: revisionId }
  });
  const document = structuredClone(draft.afterDocument);
  const composition = document.composition;
  const authoredHarmony = { id: 'harmony', declaration: 'V:harmony name="Authored harmony"', bars: Array.from({ length: composition.barCount }, () => '[=C,=E,=G,]16') };
  const existingIndex = composition.score.tracks.findIndex(track => track.id === authoredHarmony.id);
  if (existingIndex >= 0) composition.score.tracks[existingIndex] = authoredHarmony;
  else composition.score.tracks.push(authoredHarmony);
  if (repeatedHarmony || accidentalCarry) {
    const first = composition.harmony[0];
    first.symbol = accidentalCarry ? 'F#' : 'C';
    first.bassMidi = accidentalCarry ? 54 : 36;
    first.voicingMidi = accidentalCarry ? [54, 58, 61] : [48, 52, 55];
    first.duration16ths = 8;
    composition.harmony.splice(1, 0, {
      ...structuredClone(first), start16th: 8, duration16ths: 8,
      ...(accidentalCarry ? { voicingMidi: [54, 58, 73] } : {})
    });
    authoredHarmony.bars[0] = accidentalCarry
      ? '[^F,^A,^C]8 [F,A,c]8'
      : '[=C,=E,=G,]8 [=C,=E,=G,]8';
  }
  composition.rehearsal = deriveCompositionRehearsal(composition, composition.score);
  return validateSongPlanDocument(document);
}

function compileHarmonyProposal(kind = 'change_composition_voicing', { document: suppliedDocument, harmonyIndex = 0 } = {}) {
  const document = suppliedDocument ?? compiledBaseDocument();
  const instance = document.sectionInstances[0];
  const selection = normalizeCompositionSelection({
    targetKind: 'section', sectionInstanceId: instance.id, occurrence: instance.occurrence,
    firstBar: 1, barCount: 4, partId: null, role: null, eventIds: [], phraseIds: []
  }, instance.id);
  const compositionContext = buildCompositionSelectionContext(document, revisionId, selection);
  const targetHarmony = compositionContext.harmony.find(chord => chord.index === harmonyIndex);
  assert.ok(targetHarmony, `selected harmony index ${harmonyIndex} exists in the frozen selection`);
  const change = kind === 'change_composition_harmony'
    ? { eventId: targetHarmony.eventId, symbol: 'F/C', bassMidi: 36, voicingMidi: [48, 53, 57] }
    : { eventId: targetHarmony.eventId, symbol: null,
      bassMidi: targetHarmony.bassMidi ?? 36,
      voicingMidi: accidentalCarryTarget(document, harmonyIndex) };
  const proposal = compileCoproducerProposal({
    document,
    response: response([{
      type: kind, sectionInstanceId: instance.id, firstBar: 1, barCount: 1,
      changes: [change], explanation: 'Change the exact authored chord while preserving timing and unrelated parts.'
    }]),
    idSeed: stableUuid(`ui-coverage-${kind}`),
    context: { kind: 'section_instance', id: instance.id, section: instance, basePlanRevisionId: revisionId,
      compositionSelection: selection, compositionContext },
    requestMessage: kind === 'change_composition_harmony' ? 'Reharmonize the first chord.' : 'Change the chord voicing while keeping its symbol.'
  });
  return { ...proposal, baseRevisionId: revisionId };
}

function accidentalCarryTarget(document, harmonyIndex) {
  return document.composition.harmony[harmonyIndex].symbol === 'F#' ? [54, 58, 66] : [48, 52, 60];
}

function compileCompoundPartAndHarmonyProposal() {
  const document = compiledBaseDocument();
  const instance = document.sectionInstances[0];
  const section = document.composition.sections.find(item => item.sectionInstanceId === instance.id);
  const phraseId = section.motifIds[0];
  const selection = normalizeCompositionSelection({
    targetKind: 'section', sectionInstanceId: instance.id, occurrence: instance.occurrence,
    firstBar: section.firstBar, barCount: section.barCount, partId: null, role: null,
    eventIds: [], phraseIds: [phraseId]
  }, instance.id);
  const compositionContext = buildCompositionSelectionContext(document, revisionId, selection);
  const events = compositionContext.events.filter(event => event.partId === 'guitar');
  const partOperation = {
    type: 'replace_composition_phrase', sectionInstanceId: instance.id,
    firstBar: section.firstBar, barCount: section.barCount, phraseId,
    partId: 'guitar', role: 'guitar', eventIds: events.map(event => event.eventId),
    events: events.map(event => ({
      sourceEventId: event.eventId, bar: event.globalBar, start16th: event.start16th,
      duration16ths: event.duration16ths, kind: event.kind,
      midi: event.kind === 'note' ? event.midi + 5 : null
    })),
    explanation: 'Change the selected part phrase as one atomic proposal.'
  };
  const chord = compositionContext.harmony[0];
  const harmonyOperation = {
    type: 'change_composition_voicing', sectionInstanceId: instance.id,
    firstBar: chord.firstBar, barCount: 1,
    changes: [{ eventId: chord.eventId, symbol: null, bassMidi: chord.bassMidi, voicingMidi: [48, 52, 60] }],
    explanation: 'Change the exact harmony voicing in the same proposal.'
  };
  return {
    ...compileCoproducerProposal({
      document, response: response([partOperation, harmonyOperation]),
      idSeed: stableUuid('ui-coverage-compound-part-harmony'),
      context: { kind: 'section_instance', id: instance.id, section: instance,
        basePlanRevisionId: revisionId, compositionSelection: selection, compositionContext },
      requestMessage: 'Change the selected part and chord voicing together.'
    }),
    baseRevisionId: revisionId
  };
}

const coverage = panel([
  'valuesEqual', 'stableCompositionUuid', 'compositionHarmonyEventId', 'isBoundedCompositionOperation', 'compositionKeyAccidentals', 'compositionAbcDuration',
  'compositionChordMidis', 'compositionScoreBarEvents', 'compositionHarmonyBarsMatch', 'boundedCompositionIsCovered'
]);

test('browser-side stable composition event IDs match the API UUID derivation', () => {
  for (const seed of ['composition:harmony:0:1:1:0:16', 'composition:harmony:1:1:1:8:8']) {
    assert.equal(coverage.stableCompositionUuid(seed), stableUuid(seed));
  }
});

test('normal-workspace coverage accepts real compiled voicing and reharmonization score proposals', () => {
  assert.equal(coverage.boundedCompositionIsCovered(compileHarmonyProposal('change_composition_voicing')), true);
  assert.equal(coverage.boundedCompositionIsCovered(compileHarmonyProposal('change_composition_harmony')), true);
});

test('normal-workspace coverage disambiguates repeated identical chord events by their stable event IDs', () => {
  const document = compiledBaseDocument({ repeatedHarmony: true });
  const proposal = compileHarmonyProposal('change_composition_voicing', { document, harmonyIndex: 1 });
  assert.equal(proposal.operations[0].harmonyChanges[0].firstBar, 1);
  assert.equal(proposal.operations[0].changedEventIds[0], coverage.compositionHarmonyEventId(1, document.composition.harmony[1]));
  assert.equal(coverage.boundedCompositionIsCovered(proposal), true);
});

test('normal-workspace coverage follows ABC accidentals carried to later chord events in the same bar', () => {
  const document = compiledBaseDocument({ accidentalCarry: true });
  const proposal = compileHarmonyProposal('change_composition_voicing', { document, harmonyIndex: 1 });
  assert.equal(proposal.operations[0].harmonyChanges[0].firstBar, 1);
  assert.equal(coverage.boundedCompositionIsCovered(proposal), true);
});

test('normal-workspace coverage accepts a real atomic part and harmony proposal together', () => {
  const proposal = compileCompoundPartAndHarmonyProposal();
  assert.equal(proposal.operations.length, 2);
  assert.equal(coverage.boundedCompositionIsCovered(proposal), true);
});

test('normal-workspace coverage rejects harmony metadata with an unchanged authored score', () => {
  const proposal = compileHarmonyProposal();
  proposal.afterDocument.composition.score.tracks = structuredClone(proposal.beforeDocument.composition.score.tracks);
  assert.equal(coverage.boundedCompositionIsCovered(proposal), false);
});

test('normal-workspace coverage rejects a mutation to an unrelated part bar', () => {
  const proposal = compileHarmonyProposal();
  const unrelated = proposal.afterDocument.composition.score.tracks.find(track => track.id === 'guitar');
  unrelated.bars[0] = 'D8 z8';
  assert.equal(coverage.boundedCompositionIsCovered(proposal), false);
});

test('normal-workspace coverage rejects an unreceipted tempo directive in a changed harmony bar', () => {
  const proposal = compileHarmonyProposal();
  const harmony = proposal.afterDocument.composition.score.tracks.find(track => track.id === 'harmony');
  harmony.bars[0] = `[Q:1/4=30] ${harmony.bars[0]}`;
  assert.equal(coverage.boundedCompositionIsCovered(proposal), false);
});

test('normal-workspace coverage rejects a receipt that names the wrong chord bar', () => {
  const proposal = compileHarmonyProposal();
  proposal.operations[0].harmonyChanges[0].firstBar = 2;
  assert.equal(coverage.boundedCompositionIsCovered(proposal), false);
});

test('normal-workspace coverage rejects a stale base revision', () => {
  const proposal = compileHarmonyProposal();
  proposal.baseRevisionId = stableUuid('stale-plan-revision');
  assert.equal(coverage.boundedCompositionIsCovered(proposal), false);
});

test('metadata-only harmony cannot enable before/after audition without an explicit score voice', () => {
  const proposal = compileHarmonyProposal();
  for (const document of [proposal.beforeDocument, proposal.afterDocument]) {
    document.composition.score.tracks = document.composition.score.tracks.filter(track => track.id !== 'harmony');
  }
  assert.equal(coverage.boundedCompositionIsCovered(proposal), false);
});

test('the normal Song surface enables comparison audition only for a covered effective proposal', async () => {
  const source = await readFile(new URL('../src/lib/workspace/HumanSongSurface.svelte', import.meta.url), 'utf8');
  compile(source, { filename: 'HumanSongSurface.svelte', generate: false });
  assert.match(source, /comparisonAuditionEnabled=\{canAuditionProposal\(suggestion\)\}/);
});

test('instrument assignment review covers only the exact whole-Song binding changes',async()=>{
 const {compilePerformerAssignments}=await import('../../../services/control-plane/src/performer-assignment.mjs');
 const {assembleCompositionV3}=await import('../../../services/control-plane/src/composition-v3.mjs');
 const {rationalFixture}=await import('../../../services/control-plane/test/fixtures/rational-commit-fixture.mjs');
 const beforeDocument={...blankSongPlan(),schemaVersion:2,composition:assembleCompositionV3(rationalFixture())};
 const profile={id:'guitar',profileSha256:'a'.repeat(64),sampleManifestSha256:'b'.repeat(64),engineId:'sfizz',engineVersion:'1.2.3',available:true,sampleRates:[48000],qualification:{state:'passed',maxIsolatedLanes:2,profileSha256:'a'.repeat(64),sampleManifestSha256:'b'.repeat(64),engineVersion:'1.2.3'}};
 const result=compilePerformerAssignments({document:beforeDocument,operations:[{type:'assign_part_performer',partId:'guitar',profileId:'guitar',profileSha256:profile.profileSha256,explanation:'Use the qualified guitar.'}],profiles:[profile],baseRevisionId:revisionId});
 const item={beforeDocument,...result,baseRevisionId:revisionId};
 const c=panel(['valuesEqual','performerAssignmentsAreCovered','operationTargetLabel','emptyOperationDiff','getOperationDiff','operationKey']);
 assert.equal(c.performerAssignmentsAreCovered(item),true);assert.equal(c.getOperationDiff(item,item.operations[0]).safe,true);
 assert.match(c.getOperationDiff(item,item.operations[0]).label,/Whole-Song instrument/);
 for(const mutate of [x=>x.afterDocument.notes='hidden',x=>x.afterDocument.composition.events[0].velocity=1,x=>x.operations[0].binding.parameters={gain:1},x=>x.operations[0].baseRevisionId='other',x=>x.operations[0].binding=undefined,x=>x.operations.push(x.operations[0])]){
  const bad=structuredClone(item);mutate(bad);assert.equal(c.performerAssignmentsAreCovered(bad),false);assert.equal(c.getOperationDiff(bad,bad.operations[0]).safe,false);
 }
});
