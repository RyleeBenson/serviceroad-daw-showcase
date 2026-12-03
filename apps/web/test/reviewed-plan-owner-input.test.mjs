import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import {compile} from 'svelte/compiler';

const source=await readFile(new URL('../src/lib/workspace/ReviewedPlan.svelte',import.meta.url),'utf8');
const script=source.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
const ast=ts.createSourceFile('ReviewedPlan.ts',script,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const save=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='saveChanges').getText(ast);
const dirty=ast.statements.find(node=>ts.isLabeledStatement(node)&&/^\$:\s*planDirty=/.test(node.getText(ast))).getText(ast);
const resolve=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='resolveOpenChoice').getText(ast);
const verify=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='hasVerifiedOwnerBrief').getText(ast);
const tentative=ast.statements.find(node=>ts.isVariableStatement(node)&&node.getText(ast).startsWith('const tentativeProducerResolution=')).getText(ast);
const js=ts.transpileModule(`${tentative}\n${verify}\n${resolve}\n${save}`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
function setup(overrides={}){
  const musicalPlan={brief:'Saved brief',style:'Saved style',tempoMap:[{bpm:93}],occurrences:[{id:'intro'}],parts:[{id:'texture'}],openChoices:['Choose the source cuts','Choose the ending'],deferredLyrics:[],ownerInput:{brief:'Saved brief',contentHash:'a'.repeat(64)}};
  const calls=[];
  const state=vm.createContext({structuredClone,JSON,mounted:true,actionBusy:false,active:false,openChoiceResolutionDirty:false,choiceResolutions:{},error:'',songId:'song',review:null,plan:{ownerInputVerification:{planRevisionId:'revision',ownerInputHash:musicalPlan.ownerInput.contentHash,verified:true},currentRevision:{id:'revision',document:{schemaVersion:1,musicalPlan}}},draft:structuredClone(musicalPlan),brief:musicalPlan.brief,style:musicalPlan.style,briefEdited:false,styleEdited:false,notice:'',act:async(_label,fn)=>fn(),onSaved:plan=>calls.push({saved:plan}),appendSongPlanRevision:async(songId,input)=>{calls.push({songId,input});return{plan:{currentRevision:{id:'next',document:input.document}}};},prepareMusicalPlan:()=>assert.fail('Saving local plan edits must not invoke paid planning'),...overrides});
  vm.runInContext(js,state);
  const verifyOwner=()=>vm.runInContext('canResolveOpenChoice=hasVerifiedOwnerBrief(plan,review)',state);
  verifyOwner();
  return{state,calls,verifyOwner,isDirty:()=>vm.runInContext(`${dirty}\nplanDirty`,state)};
}

test('editing only the top brief/style enables ordinary Save and persists exact text with unchanged proposals',async()=>{
  compile(source,{filename:'ReviewedPlan.svelte',generate:false});
  const {state,calls,isDirty}=setup();assert.equal(isDirty(),false);
  state.brief='  Exact new owner direction\nwith deliberate spaces.  ';state.briefEdited=true;
  state.style='  New style  ';state.styleEdited=true;
  assert.equal(isDirty(),true);await state.saveChanges();
  assert.equal(calls.length,2);const input=calls[0].input;
  assert.equal(input.document.musicalPlan.brief,state.brief);assert.equal(input.document.musicalPlan.style,state.style);
  assert.deepEqual(input.document.musicalPlan.tempoMap,state.draft.tempoMap);
  assert.deepEqual(input.document.musicalPlan.occurrences,state.draft.occurrences);
  assert.deepEqual(input.document.musicalPlan.parts,state.draft.parts);
  assert.equal(input.baseRevisionId,'revision');assert.equal(input.origin,'user_edit');
  assert.match(state.notice,/needs approval again/);
});

test('a structure-only save preserves saved direction and does not submit unrelated unedited text',async()=>{
  const {state,calls,isDirty}=setup();state.brief='Unsubmitted top-field value';state.draft.parts[0].id='new-texture';
  assert.equal(isDirty(),true);await state.saveChanges();
  assert.equal(calls[0].input.document.musicalPlan.brief,'Saved brief');
  assert.equal(calls[0].input.document.musicalPlan.parts[0].id,'new-texture');
});

test('editing and restoring the exact text clears dirty state; empty brief/style cannot be saved',()=>{
  const {state,isDirty}=setup();state.briefEdited=true;assert.equal(isDirty(),false);
  state.brief='changed';assert.equal(isDirty(),true);state.brief='Saved brief';assert.equal(isDirty(),false);
  assert.match(source,/disabled=\{actionBusy\|\|active\|\|!planDirty\|\|planDetailsDirty\|\|openChoiceResolutionDirty\|\|!brief\.trim\(\)\|\|!style\.trim\(\)\} onclick=\{\(\)=>void saveChanges\(\)\}/);
  assert.match(source,/if\(draft\)\{briefEdited=false;styleEdited=false;\}if\(mounted\)void refresh\(\)/);
});

test('a late save cannot overwrite another Song or a newer revision and busy actions do not resubmit',async()=>{
  for(const change of [state=>state.songId='another-song',state=>state.plan.currentRevision.id='newer-revision',state=>state.mounted=false]){
    let finish;const pending=new Promise(resolve=>finish=resolve);
    const {state,calls}=setup({appendSongPlanRevision:async()=>pending});
    state.brief='new direction';state.briefEdited=true;
    const saved=state.saveChanges();change(state);finish({plan:{currentRevision:{id:'late'}}});await saved;
    assert.equal(calls.length,0);assert.equal(state.notice,'');
  }
  const {state,calls}=setup({actionBusy:true});await state.saveChanges();assert.equal(calls.length,0);
});

test('an explicit tentative resolution removes only its question and saves exact decision text without inference',async()=>{
  const {state,calls,isDirty}=setup();
  vm.runInContext('resolveOpenChoice(0,tentativeProducerResolution)',state);
  assert.deepEqual(Array.from(state.draft.openChoices),['Choose the ending']);
  assert.equal(state.plan.currentRevision.document.musicalPlan.openChoices.length,2);
  assert.match(state.brief,/^Saved brief\n\nMy resolution:\n/);
  assert.doesNotMatch(state.brief,/Choose the source cuts/);
  assert.equal(state.plan.currentRevision.document.musicalPlan.openChoices[0],'Choose the source cuts');
  assert.match(state.brief,/For open decision 1 in saved plan revision revision/);
  assert.match(state.brief,/tentative musical choices for this open decision/);
  assert.doesNotMatch(state.brief,/tentative bounded source cuts and resequencing/);
  assert.match(state.brief,/does not establish exact score adherence/);
  assert.match(state.brief,/Keep uncertainty and renderer limitations visible/);
  assert.equal(isDirty(),true);assert.equal(calls.length,0);
  await state.saveChanges();
  assert.equal(calls.length,2);assert.equal(calls[0].input.origin,'user_edit');
  assert.equal(calls[0].input.document.musicalPlan.brief,state.brief);
  assert.deepEqual(Array.from(calls[0].input.document.musicalPlan.openChoices),['Choose the ending']);
});

test('custom resolutions preserve other resolution drafts and unresolved duplicate questions',()=>{
  const {state}=setup();state.draft.openChoices=['Choose cuts','Choose cuts','Choose ending'];
  state.choiceResolutions={0:'  My exact decision\nKeep its spacing.  ',1:'another draft',2:'ending draft'};
  state.resolveOpenChoice(0,state.choiceResolutions[0]);
  assert.deepEqual(Array.from(state.draft.openChoices),['Choose cuts','Choose ending']);
  assert.equal(state.choiceResolutions[0],'another draft');assert.equal(state.choiceResolutions[1],'ending draft');
  assert.ok(state.brief.endsWith('  My exact decision\nKeep its spacing.  '));
});

test('legacy unbound summaries cannot acquire owner authority through a resolution shortcut',()=>{
  const {state,calls,isDirty,verifyOwner}=setup();delete state.plan.ownerInputVerification;assert.equal(verifyOwner(),false);
  const before=structuredClone(state.draft);
  vm.runInContext('resolveOpenChoice(0,tentativeProducerResolution)',state);
  assert.deepEqual(state.draft,before);assert.equal(state.brief,'Saved brief');assert.equal(isDirty(),false);assert.equal(calls.length,0);
  assert.match(source,/replace the generated summary with your exact brief and style and save plan changes/);
  assert.match(source,/Do not copy the model summary as your own direction/);
  assert.match(source,/disabled=\{actionBusy\|\|active\|\|!canResolveOpenChoice\} onclick=\{\(\)=>resolveOpenChoice\(index,tentativeProducerResolution\)\}/);
});

test('owner resolution requires a server verification of the exact displayed revision and owner input hash',()=>{
  for(const mutate of [
    state=>delete state.plan.ownerInputVerification,
    state=>{state.plan.ownerInputVerification.verified=false;},
    state=>{state.plan.ownerInputVerification={verified:false,unavailable:true,planRevisionId:'revision',ownerInputHash:'a'.repeat(64)};},
    state=>{state.plan.ownerInputVerification.planRevisionId='older-revision';},
    state=>{state.plan.ownerInputVerification.ownerInputHash='b'.repeat(64);},
    state=>{state.plan.currentRevision.document.musicalPlan.ownerInput.contentHash='b'.repeat(64);},
    state=>{state.plan.currentRevision.document.musicalPlan.brief='Changed without matching owner input';},
    state=>{delete state.plan.ownerInputVerification;state.plan.currentRevision.document.musicalPlan.ownerInputVerification={verified:true,planRevisionId:'revision',ownerInputHash:'a'.repeat(64)};}
  ]){
    const {state,verifyOwner}=setup();mutate(state);assert.equal(verifyOwner(),false);
    vm.runInContext('resolveOpenChoice(0,tentativeProducerResolution)',state);
    assert.equal(state.draft.openChoices.length,2);assert.equal(state.brief,'Saved brief');
  }
});

test('a matching fresh review response enables resolution while stale review proof cannot override a mismatch',()=>{
  const {state,verifyOwner}=setup();const proof=state.plan.ownerInputVerification;
  delete state.plan.ownerInputVerification;
  state.review={ownerInputVerification:{...proof,planRevisionId:'REVISION'}};
  assert.equal(verifyOwner(),true);
  state.review.ownerInputVerification.planRevisionId='previous';assert.equal(verifyOwner(),false);
  state.review.ownerInputVerification={...proof,ownerInputHash:'b'.repeat(64)};assert.equal(verifyOwner(),false);
  state.plan.ownerInputVerification=proof;assert.equal(verifyOwner(),true);
});


test('original composition renderer caveat gets a neutral tentative resolution without source-cut instructions',()=>{
 const {state}=setup();
 state.brief='Create an original instrumental composition; keep the written melody.';
 state.draft.openChoices=['Exact renderer score adherence is unverified'];
 vm.runInContext('resolveOpenChoice(0,tentativeProducerResolution)',state);
 assert.match(state.brief,/^Create an original instrumental composition; keep the written melody/);
 assert.match(state.brief,/does not establish exact score adherence/);
 assert.match(state.brief,/existing brief, protected material and supported tools/);
 assert.doesNotMatch(state.brief,/bounded source cuts|resequencing|broad listening estimates/);
 assert.equal(state.draft.openChoices.length,0);
});


test('successive tentative resolutions retain the original saved decision ordinals without copying model questions',()=>{
 const {state}=setup();
 vm.runInContext('resolveOpenChoice(0,tentativeProducerResolution)',state);
 vm.runInContext('resolveOpenChoice(0,tentativeProducerResolution)',state);
 assert.match(state.brief,/For open decision 1 in saved plan revision revision/);
 assert.match(state.brief,/For open decision 2 in saved plan revision revision/);
 assert.doesNotMatch(state.brief,/Choose the source cuts|Choose the ending/);
});


test('duplicate planner questions do not invent a unique saved decision identity',()=>{
 const {state}=setup();state.plan.currentRevision.document.musicalPlan.openChoices=['Same question','Same question'];state.draft.openChoices=['Same question','Same question'];
 vm.runInContext('resolveOpenChoice(1,tentativeProducerResolution)',state);
 assert.match(state.brief,/displayed open decision 2/);assert.match(state.brief,/saved decision identity is ambiguous or unavailable/);assert.doesNotMatch(state.brief,/For open decision 1 in saved plan revision/);
});
