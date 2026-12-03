import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../src/lib/workspace/CommitPanel.svelte', import.meta.url), 'utf8');
const types = readFileSync(new URL('../src/lib/control-api.ts', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('  function compositionDurationTarget('), source.indexOf('  function setProjectionPartSelected('));
const { compositionDurationTarget, listProjectionPartChoices } = Function(`${stripTypeScriptTypes(helpers)}; return { compositionDurationTarget, listProjectionPartChoices };`)();
const beat = (n, d = 1) => ({ n, d });

function fixture() {
  return {
    schemaVersion: 3, durationSeconds: beat(4127, 20),
    parts: [
      { id: 'Lead:Main', name: 'Lead', role: 'voice', kind: 'vocal' },
      { id: 'guitar', name: 'Guitar', role: 'harmony', kind: 'pitched' },
      { id: 'kit', name: 'Kit', role: 'drums', kind: 'percussion' },
      { id: 'silent', name: 'Silent', role: 'pad', kind: 'pitched' }
    ],
    events: [
      { id: 'one:n', partId: 'Lead:Main', kind: 'note', startBeat: beat(0), durationBeats: beat(1, 3), midi: 60 },
      { id: 'one:c', partId: 'guitar', kind: 'chord', pitchesMidi: [48, 55] },
      { id: 'one:p', partId: 'kit', kind: 'percussion', hitMidi: 36 },
      { id: 'one:r', partId: 'silent', kind: 'rest' }
    ]
  };
}

test('v3 selection preserves case-sensitive IDs and reports narrow qualification without changing the rich composition', () => {
  const composition = fixture();
  const before = structuredClone(composition);
  const choices = listProjectionPartChoices(composition);
  assert.equal(choices[0].id, 'Lead:Main');
  assert.equal(choices[0].eligible, true);
  assert.equal(choices[0].nativeLane, 'Vocal');
  assert.equal(choices[1].eligible, false);
  assert.equal(choices[1].nativeLane, 'Ins');
  assert.match(choices[1].reason, /complete part stays/);
  assert.equal(choices[2].eligible, false);
  assert.equal(choices[2].nativeLane, null);
  assert.match(choices[2].reason, /Service Road/);
  assert.equal(choices[3].eligible, false);
  assert.deepEqual(composition, before);
  assert.deepEqual(listProjectionPartChoices(null), []);
  assert.deepEqual(listProjectionPartChoices({ schemaVersion: 1 }), []);
});

test('duration display uses full exact v3 rational seconds and ceiling frames without changing settings', () => {
  assert.deepEqual(compositionDurationTarget(fixture()), { exactSeconds: '4127/20', seconds: 206.35, frames: '5159' });
  assert.equal(compositionDurationTarget({ schemaVersion: 3, durationSeconds: beat(2048, 25) }).frames, '2048');
  assert.equal(compositionDurationTarget({ schemaVersion: 3, durationSeconds: beat(81920001, 1000000) }).frames, '2049');
  assert.equal(compositionDurationTarget({ schemaVersion: 2, durationSeconds: { numerator: '4127', denominator: '20' } }).frames, '5159');
  assert.equal(compositionDurationTarget({ schemaVersion: 3, durationSeconds: beat(1, 0) }), null);
  assert.equal(compositionDurationTarget(null), null);
  assert.match(source, /const commitPanelSemanticMaxTokens = 32768;/);
  assert.match(source, /semantic_max_tokens: 2048,/);
  assert.doesNotMatch(source, /settings\.semantic_max_tokens\s*=/);
  assert.match(source, /Simple recording choices select an allowance for the saved Song length/);
  assert.match(source, /successful WAV still needs review/);
});

test('v2 advisory eligibility remains supported', () => {
  const composition = { schemaVersion: 2, barCount: 1, parts: [{ id: 'part-id', name: 'Bass', role: 'bass' }], score: { ticksPerBar: 16, events: [{ eventId: 'event', partId: 'part-id', kind: 'note', bar: 1, start16th: 0, duration16ths: 16, midi: 36 }] } };
  assert.equal(listProjectionPartChoices(composition)[0].eligible, true);
});

test('changed revision or settings invalidate the displayed preflight and Commit readiness', () => {
  assert.match(source, /preflightMatchesPending = Boolean\(preflight && pending && pendingMatchesPlan && settingsSignature\(settings\) === settingsSignature\(pending\.settings\)/);
  assert.match(source, /preflightMatchesPending && preflight\?\.readiness\.ready && pending && pendingMatchesPlan/);
  assert.match(source, /compositionProjectionPartIds: \[\.\.\.\(value\.compositionProjectionPartIds \?\? \[\]\)\]/);
});

test('v3 report exposes lineage hashes, losses and qualified policy without claiming engine or completion guarantees', () => {
  assert.match(types, /rational-composition-to-yue2-abc-v1/);
  assert.match(types, /rational-composition-to-native-yue2-abc-v2/);
  assert.match(types, /eventLineage\?: Array/);
  assert.match(source, /currentComposition\?\.schemaVersion === 3/);
  assert.match(source, /Part ID: \{part\.id\}/);
  assert.match(source, /native Vocal\/Ins conditioning across the full Song timeline/);
  assert.match(source, /at most one vocal part \(Vocal\) and one pitched instrumental part \(Ins\)/);
  assert.match(source, /Complete composition SHA-256/);
  assert.match(source, /Candidate ABC: SHA-256/);
  assert.match(source, /not an intrinsic YuE2 limit/);
  assert.match(source, /Omitted from ABC; retained in the composition/);
  assert.match(source, /only a later renderer receipt can establish/);
});

// Execute the actual default helper and its reactive gate; no duplicated policy.
const defaultAst=ts.createSourceFile('CommitPanel.ts',source.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1],ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const defaultFunctions=['compositionDurationTarget','listProjectionPartChoices','applySongDefaults'].map(name=>defaultAst.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name).getText(defaultAst)).join('\n');
const defaultGate=defaultAst.statements.find(node=>ts.isLabeledStatement(node)&&node.statement.getText(defaultAst).startsWith('if (simpleMode && mounted && needsSongDefaults')).statement.getText(defaultAst);
function defaultHarness(overrides={}){
 const context=vm.createContext({simpleMode:true,mounted:true,needsSongDefaults:true,currentComposition:fixture(),currentRevision:{id:'revision'},pending:null,commitPanelSemanticMaxTokens:32768,settings:{semantic_max_tokens:1024,compositionProjectionPartIds:['original-choice'],cot:'full'},...overrides});
 vm.runInContext(ts.transpileModule(defaultFunctions+'\nfunction flushDefaults(){'+defaultGate+'}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);return context;
}
test('saved-Song defaults require Simple mode, mounting, a current composition/revision, no pending identity and a fresh-default request',()=>{
 for(const patch of [{simpleMode:false},{mounted:false},{needsSongDefaults:false},{currentComposition:null},{currentRevision:null},{pending:{commitId:'saved-commit'}}]){
  const context=defaultHarness(patch),before=JSON.stringify(context.settings);context.flushDefaults();assert.equal(JSON.stringify(context.settings),before);
 }
});
test('Simple defaults use exact full-Song frames within 2048..32768 and retain the floor for invalid or zero duration',()=>{
 for(const [durationSeconds,expected] of [[beat(4127,20),5159],[beat(1,25),2048],[beat(2000),32768],[beat(0),2048],[beat(1,0),2048]]){
  const composition={...fixture(),durationSeconds},before=structuredClone(composition),context=defaultHarness({currentComposition:composition});context.flushDefaults();
  assert.equal(context.settings.semantic_max_tokens,expected);assert.equal(context.needsSongDefaults,false);assert.deepEqual(composition,before);
  assert.equal(context.settings.cot,'full');const once=JSON.stringify(context.settings);context.flushDefaults();assert.equal(JSON.stringify(context.settings),once);
 }
});
test('whole-Song defaults select at most one eligible Vocal and Ins guide without claiming complete-score coverage',()=>{
 const composition=fixture();composition.parts.push({id:'second-vocal',kind:'vocal',name:'Second voice'},{id:'bass',kind:'pitched',name:'Bass'});
 composition.events.push({id:'second:n',partId:'second-vocal',kind:'note',midi:64},{id:'bass:n',partId:'bass',kind:'note',midi:36});
 const context=defaultHarness({currentComposition:composition});context.flushDefaults();
 assert.deepEqual(Array.from(context.settings.compositionProjectionPartIds),['Lead:Main','bass']);assert.equal(context.settings.compositionProjectionMode,'selected_parts');
 assert.equal(context.settings.useCompositionProjection,true);assert.ok(!context.settings.compositionProjectionPartIds.includes('guitar'));assert.ok(!context.settings.compositionProjectionPartIds.includes('second-vocal'));
});
