import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { arrangementGridFromComposition } from '../src/lib/workspace/arrangement-grid.ts';
import { validateArrangementDocument } from '../../../services/control-plane/src/arrangement.mjs';
import { validateSongPlanDocument } from '../../../services/control-plane/src/song-plan.mjs';
import { assembleCompositionV3 } from '../../../services/control-plane/src/composition-v3.mjs';
import { rationalFixture } from '../../../services/control-plane/test/fixtures/rational-commit-fixture.mjs';
import { sha256Hex, stableJson, stableUuid } from '../../../services/control-plane/src/domain.mjs';

const id = name => stableUuid(`arrangement-grid:${name}`);
const beat = (n, d = 1) => ({ n, d });
const panel = readFileSync(new URL('../src/lib/workspace/ArrangementPanel.svelte', import.meta.url), 'utf8');
const workspace = readFileSync(new URL('../src/lib/workspace/SongWorkspace.svelte', import.meta.url), 'utf8');
const surface = readFileSync(new URL('../src/lib/workspace/HumanSongSurface.svelte', import.meta.url), 'utf8');
function ast(source) {
  return ts.createSourceFile('Component.ts', source.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1], ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}
function contextWithHandlers(source, names, state) {
  const tree = ast(source);
  const code = names.map(name => {
    const node = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(node, `actual ${name} handler exists`);
    return node.getText(tree);
  }).join('\n');
  const context = vm.createContext({ structuredClone, crypto, arrangementGridFromComposition, ...state });
  vm.runInContext(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText, context);
  return context;
}
function document(maps = {}) {
  const fixture = rationalFixture();
  fixture.planRevisionId = id('source');
  fixture.planDocument = { schemaVersion: 1, notes: '', sectionDefinitions: [], sectionInstances: [], musicalPlan: {
    schemaVersion: 1, referenceUses: [], protectedMaterial: [], vocalTreatment: 'Reviewed lead', ...fixture.planDocument.musicalPlan, ...maps
  } };
  fixture.planDocument.musicalPlan.occurrences.at(-1).transitionIntent = 'End on the held chord.';
  fixture.planSha256 = sha256Hex(stableJson(fixture.planDocument));
  for (const unit of fixture.units) Object.assign(unit, { planRevisionId: fixture.planRevisionId, planSha256: fixture.planSha256 });
  return { ...fixture.planDocument, schemaVersion: 2, composition: assembleCompositionV3(fixture) };
}
function arrangement(composition) {
  const context = contextWithHandlers(panel, ['makeArrangement'], { currentDocument: { composition }, planRevisionId: id('source') });
  return structuredClone(context.makeArrangement());
}
function grid(composition) { return arrangement(composition).grid; }
function simple(tempoMap = [{ atBeat: beat(0), bpm: 87 }], meterMap = [{ atBeat: beat(0), numerator: 7, denominator: 8 }]) {
  return { schemaVersion: 3, tempoMap, meterMap };
}
const panelState = overrides => ({
  disabled: false, savedArrangement: null, arrangementDraft: null, currentDocument: { composition: simple() }, planRevisionId: id('source'),
  undoDraft: null, hasUndo: false, tickEditByClip: {}, sectionEditByClip: {}, selectedTrackId: '', statusMessage: '', errorMessage: '', ...overrides
});

test('normal route sends the full fresh v3 Plan through HumanSongSurface to the actual arrangement initializer', () => {
  const route = readFileSync(new URL('../src/routes/+page.svelte', import.meta.url), 'utf8');
  assert.match(route, /humanWorkspace=\{true\}/);
  const planExpression = workspace.match(/<HumanSongSurface\s[^>]*?\bplan=\{([^}]+)\}/)?.[1];
  const full = { songId: id('song'), currentRevision: { id: id('source'), document: document({ tempoMap: [{ atBeat: beat(0), bpm: 87 }], meterMap: [{ atBeat: beat(0), numerator: 7, denominator: 8 }] }) } };
  const received = vm.runInNewContext(planExpression, { durablePlan: full });
  assert.strictEqual(received, full);
  assert.match(surface, /<ArrangementPanel[\s\S]*?\{plan\}/);
  assert.deepEqual(full.currentRevision.document.sectionDefinitions, []);
  assert.deepEqual(full.currentRevision.document.sectionInstances, []);
  const actual = arrangement(received.currentRevision.document.composition);
  assert.deepEqual(actual.grid.tempoMap, [{ tick: 0, bpm: 87 }]);
  assert.deepEqual(actual.grid.meterMap, [{ tick: 0, numerator: 7, denominator: 8 }]);
  assert.equal(actual.grid.sourceCompositionRevisionId, id('source'));
  assert.deepEqual(validateSongPlanDocument({ ...full.currentRevision.document, arrangement: actual }).arrangement, actual);
});

test('all initial and changed tempo/meter events survive exactly once and pass real full-document validation', () => {
  const doc = document({
    tempoMap: [{ atBeat: beat(0), bpm: 87 }, { atBeat: beat(1, 3), bpm: 91.5 }, { atBeat: beat(7, 2), bpm: 103 }],
    meterMap: [{ atBeat: beat(0), numerator: 7, denominator: 8 }, { atBeat: beat(7, 2), numerator: 3, denominator: 4 }, { atBeat: beat(13, 2), numerator: 1, denominator: 8 }]
  });
  const before = stableJson(doc);
  const actual = arrangement(doc.composition);
  assert.equal(actual.grid.ticksPerQuarter, 960);
  assert.deepEqual(actual.grid.tempoMap, [{ tick: 0, bpm: 87 }, { tick: 320, bpm: 91.5 }, { tick: 3360, bpm: 103 }]);
  assert.deepEqual(actual.grid.meterMap, [{ tick: 0, numerator: 7, denominator: 8 }, { tick: 3360, numerator: 3, denominator: 4 }, { tick: 6240, numerator: 1, denominator: 8 }]);
  validateSongPlanDocument({ ...doc, arrangement: actual });
  assert.equal(stableJson(doc), before);
});

for (const [denominator, resolution] of [[7, 6720], [17, 17], [1024, 15360], [15360, 15360]]) {
  test(`fractional beat 1/${denominator} uses exact supported resolution ${resolution} without changing composition`, () => {
    const doc = document({ tempoMap: [{ atBeat: beat(0), bpm: 87 }, { atBeat: beat(1, denominator), bpm: 91 }] });
    const before = stableJson(doc);
    const actual = arrangement(doc.composition);
    assert.equal(actual.grid.ticksPerQuarter, resolution);
    assert.equal(actual.grid.tempoMap[1].tick * denominator, resolution);
    validateSongPlanDocument({ ...doc, arrangement: actual });
    assert.equal(stableJson(doc), before);
  });
}

test('resolution considers both maps and reduced fractions, retaining 960 whenever exact', () => {
  const actual = grid(simple([{ atBeat: beat(0), bpm: 87 }, { atBeat: beat(2, 6), bpm: 100 }], [
    { atBeat: beat(0), numerator: 7, denominator: 8 }, { atBeat: beat(1, 7), numerator: 3, denominator: 4 }
  ]));
  assert.equal(actual.ticksPerQuarter, 6720);
  assert.equal(actual.tempoMap[1].tick, 2240);
  assert.equal(actual.meterMap[1].tick, 960);
  assert.equal(grid(simple([{ atBeat: beat(0), bpm: 87 }, { atBeat: beat(64, 15360), bpm: 100 }])).ticksPerQuarter, 960);
});

test('unrepresentable valid maps fail explicitly without rounding, dropping changes, or placeholder fallback', () => {
  const doc = document({ tempoMap: [{ atBeat: beat(0), bpm: 87 }, { atBeat: beat(1, 131), bpm: 90 }, { atBeat: beat(1, 127), bpm: 100 }] });
  validateSongPlanDocument(doc);
  const before = stableJson(doc);
  assert.throws(() => arrangement(doc.composition), /cannot be represented exactly.*15360/);
  assert.equal(stableJson(doc), before);
});

test('unsupported map counts, meter ranges, unsafe ticks and missing source cannot silently degrade', () => {
  for (const composition of [
    simple([{ atBeat: beat(0), bpm: 87 }, { atBeat: beat(Number.MAX_SAFE_INTEGER), bpm: 90 }]),
    simple([], [{ atBeat: beat(0), numerator: 7, denominator: 8 }]),
    simple(Array.from({ length: 513 }, (_, n) => ({ atBeat: beat(n), bpm: 87 }))),
    simple(undefined, [{ atBeat: beat(0), numerator: 64, denominator: 64 }]),
    simple([{ atBeat: beat(0), bpm: 87 }, { atBeat: beat(0), bpm: 90 }])
  ]) assert.throws(() => arrangement(composition), /cannot be represented exactly/);
  assert.throws(() => arrangementGridFromComposition(simple(), null), /source Plan revision/);
});

test('unsupported start reports an alert and leaves draft, undo and composition state unchanged; retry is safe', () => {
  const composition = simple([{ atBeat: beat(0), bpm: 87 }, { atBeat: beat(1, 15361), bpm: 90 }]);
  const state = panelState({ currentDocument: { composition }, undoDraft: { prior: true }, hasUndo: true, tickEditByClip: { prior: 12 }, sectionEditByClip: { prior: 'section' } });
  const context = contextWithHandlers(panel, ['makeArrangement', 'startArrangement', 'replaceDraft', 'errorText'], state);
  for (let repeat = 0; repeat < 2; repeat++) {
    context.startArrangement();
    assert.equal(context.arrangementDraft, null);
    assert.deepEqual(context.undoDraft, state.undoDraft);
    assert.equal(context.hasUndo, true);
    assert.deepEqual(context.tickEditByClip, { prior: 12 });
    assert.deepEqual(context.currentDocument.composition, composition);
    assert.match(context.errorMessage, /Arrangement could not be started:.*cannot be represented exactly/);
  }
  const startBranch = panel.slice(panel.indexOf('{#if !arrangementDraft}'), panel.indexOf('<section class="editor-section"'));
  assert.match(startBranch, /\{#if errorMessage\}<p class="message error" role="alert">/);
  context.currentDocument = { composition: simple() };
  context.startArrangement();
  assert.equal(context.errorMessage, '');
  assert.equal(context.arrangementDraft.grid.tempoMap[0].bpm, 87);
});

for (const schemaVersion of [1, 2]) test(`legacy v${schemaVersion} bar-to-tick grid retains initial tempo and later changes`, () => {
  const actual = arrangement({ schemaVersion, meter: { numerator: 7, denominator: 8, unit: 'quarter-note' }, tempoMap: [{ bar: 1, bpm: 87 }, { bar: 3, bpm: 104 }] });
  assert.equal(actual.grid.ticksPerQuarter, 960);
  assert.deepEqual(actual.grid.tempoMap, [{ tick: 0, bpm: 87 }, { tick: 6720, bpm: 104 }]);
  assert.deepEqual(actual.grid.meterMap, [{ tick: 0, numerator: 7, denominator: 8 }]);
  validateArrangementDocument(actual);
});

test('only no-composition Songs use labelled unlinked 120 BPM / 4/4 placeholders', () => {
  const actual = arrangement(undefined);
  assert.equal(actual.grid.sourceCompositionRevisionId, null);
  assert.deepEqual(actual.grid.tempoMap, [{ tick: 0, bpm: 120 }]);
  assert.deepEqual(actual.grid.meterMap, [{ tick: 0, numerator: 4, denominator: 4 }]);
  validateArrangementDocument(actual);
  assert.match(panel, /120 BPM and 4\/4 placeholders/);
});

test('opening a saved v1 arrangement preserves every byte even when the current composition cannot initialize a new grid', () => {
  const saved = arrangement(undefined);
  saved.grid.ticksPerQuarter = 24;
  saved.grid.tempoMap = []; // Old persisted empty map is valid and must not be repaired on open.
  const before = JSON.stringify(saved);
  const context = contextWithHandlers(panel, ['startArrangement'], panelState({ savedArrangement: saved, makeArrangement() { throw new Error('Saved arrangement must not be reprojected'); } }));
  context.startArrangement();
  assert.equal(JSON.stringify(context.arrangementDraft), before);
  assert.equal(JSON.stringify(saved), before);
  assert.notStrictEqual(context.arrangementDraft, saved);
  assert.equal(context.hasUndo, false);
  assert.match(panel, /arrangementDraft = saved \? structuredClone\(saved\) : null/);
});

test('the actual normal-workspace save merges only arrangement into the full Plan document', async () => {
  const doc = document();
  const before = structuredClone(doc);
  const actual = arrangement(doc.composition);
  let saved;
  const context = contextWithHandlers(workspace, ['saveArrangementRevision'], {
    durablePlan: { currentRevision: { id: id('source'), document: doc } }, openedSong: { id: id('song') }, workspaceSource: 'durable',
    saveDurableRevision(next, summary) { saved = validateSongPlanDocument(next); assert.equal(summary, 'Arrangement edit'); return true; }
  });
  assert.equal(await context.saveArrangementRevision(actual, 'Arrangement edit'), true);
  assert.deepEqual(saved.arrangement, actual);
  delete saved.arrangement;
  assert.deepEqual(saved, before);
  assert.deepEqual(doc, before);
});

test('exact tick calculation avoids floating-point intermediate loss up to the safe integer bound', () => {
  const actual = arrangement(simple([{ atBeat: beat(0), bpm: 87 }, { atBeat: beat(Number.MAX_SAFE_INTEGER, 960), bpm: 90 }]));
  assert.equal(actual.grid.tempoMap[1].tick, Number.MAX_SAFE_INTEGER);
  validateArrangementDocument(actual);
});

test('a stale normal-workspace arrangement save reloads the full Plan once and never retries the write', async () => {
  const original = document();
  const latest = structuredClone(original);
  latest.notes = 'Concurrent owner edit';
  class ControlApiError extends Error { status = 409; }
  let writes = 0, reloads = 0, historyReads = 0;
  const state = {
    durablePlan: { currentRevision: { id: id('source'), document: original } }, openedSong: { id: id('song') }, workspaceSource: 'durable',
    planControlsDisabled: false, planSaving: false, planNotice: '', responseNote: '', ControlApiError,
    async appendSongPlanRevision(songId, input) {
      writes++;
      assert.equal(songId, id('song'));
      assert.equal(input.baseRevisionId, id('source'));
      validateSongPlanDocument(input.document);
      throw new ControlApiError('stale');
    },
    async loadDurablePlan(songId) { reloads++; assert.equal(songId, id('song')); context.durablePlan = { currentRevision: { id: id('latest'), document: latest } }; },
    async loadCoproducerHistory() { historyReads++; }
  };
  const context = contextWithHandlers(workspace, ['saveArrangementRevision', 'saveDurableRevision'], state);
  assert.equal(await context.saveArrangementRevision(arrangement(original.composition), 'Arrangement edit'), false);
  assert.equal(writes, 1);
  assert.equal(reloads, 1);
  assert.equal(historyReads, 1);
  assert.equal(context.planSaving, false);
  assert.match(context.planNotice, /this edit was not retried/);
  assert.deepEqual(context.durablePlan.currentRevision.document, latest);
  assert.deepEqual(context.durablePlan.currentRevision.document.composition, original.composition);
});
