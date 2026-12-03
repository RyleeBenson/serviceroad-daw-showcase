import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import {compile} from 'svelte/compiler';
import {exactRecordingCapability,recordingProtectionLayoutIssues,recordingProtectionTransitionIssues,recordingProtectionSummary} from '../src/lib/workspace/arrangement-recording-protection.ts';
import {validateArrangementDocument,assertArrangementRevisionLocks} from '../../../services/control-plane/src/arrangement.mjs';
import {ids,capability,arrangement,plan,receipt} from './fixtures/arrangement-recording-protection.mjs';
const text=await readFile(new URL('../src/lib/workspace/ArrangementPanel.svelte',import.meta.url),'utf8');
const tree=ts.createSourceFile('panel.ts',text.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1],ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const code=ts.transpileModule(tree.statements.filter(ts.isFunctionDeclaration).map(n=>n.getText(tree)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
const clean=value=>JSON.parse(JSON.stringify(value));
function panel(extra={}) {
 const state={AbortController,renderObservation:null,structuredClone,exactRecordingCapability,recordingProtectionLayoutIssues,recordingProtectionTransitionIssues,
 songId:ids.song,loadedSongId:ids.song,planRevisionId:ids.revision,initializedPlanRevisionId:ids.revision,plan:plan(),arrangementDraft:arrangement(),arrangementBase:arrangement(),savedArrangement:arrangement(),arrangementConflict:false,disabled:false,selectedTrackId:ids.track,undoDraft:null,hasUndo:false,tickEditByClip:{},sectionEditByClip:{},isDirty:true,saving:false,errorMessage:'',statusMessage:'',sourceChoices:[],arrangementSessionId:1,saveRequestId:0,renderRequestId:0,protectionCapabilityRequestId:0,protectionCapability:capability,protectionCapabilityState:'ready',protectionCapabilityError:'',renderReceipt:null,renderReceiptSongId:'',renderBusy:false,renderError:'',renderMessage:'',renderAttemptedRevisionId:'',renderReconciledRevisionId:'',canRetrySaved:false,canRenderSaved:true,renderHistory:[],renderHistoryState:'idle',renderHistoryError:'',renderHistoryRequestId:0,getArrangementRecordingProtectionCapability:async()=>({recordingProtection:capability}),listArrangementRenders:async()=>({renders:[]}),...extra};
 const ui=vm.createContext(state);vm.runInContext(code,ui);return ui;
}
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
test('components compile with explicit scope and read-only receipt recovery',async()=>{
 compile(text,{generate:false});compile(await readFile(new URL('../src/lib/workspace/ArrangementRecordingProof.svelte',import.meta.url),'utf8'),{generate:false});
 assert.match(text,/server checks the actual format during export/);assert.match(text,/Ordinary layered arrangements remain available/);assert.match(text,/Refresh saved WAV receipts/);assert.equal((text.match(/<ArrangementRecordingProof/g)||[]).length,2);
});
test('actual toggle/save/reopen/unlock handlers preserve source and require a separate unlock revision',async()=>{
 const ui=panel();let writes=0;ui.onSaveArrangement=async(document,_summary,base)=>{
 assert.equal(base,ui.initializedPlanRevisionId);validateArrangementDocument(document);assertArrangementRevisionLocks({arrangement:ui.arrangementBase},{arrangement:document});
 const saved=plan(`revision-${++writes}`,clean(document));ui.plan=saved;ui.planRevisionId=saved.currentRevision.id;ui.savedArrangement=structuredClone(document);ui.reconcileArrangementRevision(saved);return true;};
 ui.toggleRecordingProtection(ids.clip,true);assert.equal(ui.arrangementDraft.clips[0].recordingProtection,'exact_master_pcm');assert.equal(ui.arrangementBase.clips[0].recordingProtection,undefined);
 await ui.saveArrangement();assert.equal(writes,1);assert.equal(ui.hasUndo,false);
 const reopened=panel({arrangementDraft:null,arrangementBase:null});reopened.reconcileArrangementRevision(clean(ui.plan));assert.equal(reopened.arrangementDraft.clips[0].recordingProtection,'exact_master_pcm');
 ui.toggleRecordingProtection(ids.clip,false);assert.equal(ui.clipPropertyLocked(ui.arrangementDraft.clips[0],'source.startSample'),true);ui.updateClipSourceSample(ids.clip,'startSample','174');assert.equal(ui.arrangementDraft.clips[0].source.startSample,173);
 await ui.saveArrangement();assert.equal(writes,2);assert.equal(ui.clipPropertyLocked(ui.arrangementDraft.clips[0],'source.startSample'),false);
 ui.updateClipSourceSample(ids.clip,'startSample','174');await ui.saveArrangement();assert.equal(writes,3);assert.equal(ui.arrangementBase.clips[0].source.startSample,174);
});
for(const [name,mutate] of [['overlap',a=>a.clips.push({...structuredClone(a.clips[0]),id:ids.other})],['gain',a=>{a.tracks[0].gainDb=-3;}],['fades',a=>{a.clips[0].fadeInFrames=10;}],['rate',a=>{a.renderSampleRateHz=44100;}],['mute',a=>{a.clips[0].muted=true;}]])test(`diagnoses ${name} without altering ordinary recording use`,()=>{
 const ui=panel();mutate(ui.arrangementDraft);const before=clean(ui.arrangementDraft);ui.toggleRecordingProtection(ids.clip,true);assert.deepEqual(clean(ui.arrangementDraft),before);assert.ok(ui.errorMessage);assert.equal(ui.validateDraft(ui.arrangementDraft).length,0);
});
test('saved protection is still enforced after a staged unlock',()=>{const ui=panel();ui.arrangementBase.clips[0].recordingProtection='exact_master_pcm';ui.arrangementDraft.clips[0].source.startSample++;assert.match(ui.validateDraft(ui.arrangementDraft)[0],/save removal/);});
test('capability mismatch cannot enable protection',async()=>{const ui=panel({getArrangementRecordingProtectionCapability:async()=>({recordingProtection:{...capability,sourceChannels:1}})});await ui.loadRecordingProtectionCapability(ui.songId);assert.equal(ui.protectionCapabilityState,'error');ui.toggleRecordingProtection(ids.clip,true);assert.equal(ui.arrangementDraft.clips[0].recordingProtection,undefined);});
for(const mutation of ['song','leave-and-return','newer-request'])test(`late capability cannot overwrite ${mutation}`,async()=>{
 const pending=deferred(),ui=panel({getArrangementRecordingProtectionCapability:()=>pending.promise});const read=ui.loadRecordingProtectionCapability(ui.songId);
 if(mutation==='song')ui.songId=ids.other;else if(mutation==='leave-and-return')ui.arrangementSessionId++;else ui.protectionCapabilityRequestId++;
 ui.protectionCapabilityState='idle';pending.resolve({recordingProtection:capability});await read;assert.equal(ui.protectionCapabilityState,'idle');
});
test('lost render acknowledgement recovers exact saved proof by GET without another render',async()=>{
 let posts=0,reads=0;const ui=panel({renderSavedArrangement:async()=>{posts++;throw Error('lost connection');},listArrangementRenders:async()=>{reads++;return {renders:[receipt()]};}});
 await ui.renderArrangement();assert.equal(posts,1);assert.equal(reads,1);assert.equal(ui.renderError,'');assert.match(ui.renderMessage,/Recovered/);assert.equal(recordingProtectionSummary(ui.renderHistory[0]),'verified');await ui.loadRenderHistory(ui.songId);assert.equal(posts,1);
});
for(const change of ['song','revision','leave-and-return','closed'])test(`late render cannot display proof in ${change} state`,async()=>{
 const pending=deferred(),ui=panel({renderSavedArrangement:()=>pending.promise});const render=ui.renderArrangement();if(change==='song')ui.songId=ids.other;else if(change==='revision')ui.planRevisionId=ids.other;else ui.arrangementSessionId++;
 ui.renderMessage='Current screen';pending.resolve({render:receipt()});await render;assert.equal(ui.renderReceipt,null);assert.equal(ui.renderMessage,'Current screen');
});
test('wrong-revision response cannot claim the current export',async()=>{const ui=panel({renderSavedArrangement:async()=>({render:receipt(ids.other)})});await ui.renderArrangement();assert.equal(ui.renderReceipt,null);assert.match(ui.renderError,/different Plan revision/);});
test('late save cannot clear a newer draft or another Song state',async()=>{
 for(const change of ['draft','song','leave-and-return']){const pending=deferred(),ui=panel({onSaveArrangement:()=>pending.promise,hasUndo:true,undoDraft:arrangement()});const save=ui.saveArrangement();if(change==='draft')ui.arrangementDraft.clips[0].timelineStartFrame++;else if(change==='song')ui.songId=ids.other;else ui.arrangementSessionId++;ui.statusMessage='Current screen';pending.resolve(true);await save;assert.equal(ui.hasUndo,true);assert.equal(ui.statusMessage,'Current screen');}
});
test('stale Song/Plan controls cannot mutate or persist protection',async()=>{
 for(const change of ['owner','revision','conflict']){let writes=0;const ui=panel({onSaveArrangement:async()=>{writes++;return true;}});if(change==='owner')ui.plan.songId=ids.other;else if(change==='revision')ui.plan.currentRevision.id=ids.other;else ui.arrangementConflict=true;ui.toggleRecordingProtection(ids.clip,true);await ui.saveArrangement();assert.equal(writes,0);assert.equal(ui.arrangementDraft.clips[0].recordingProtection,undefined);}
});
test('proof summary requires matching file hash, exact ranges and PCM hashes; historical exports acquire no claim',()=>{
 assert.equal(recordingProtectionSummary(receipt()),'verified');const old=receipt();delete old.recordingProtection;assert.equal(recordingProtectionSummary(old),'none');
 for(const mutate of [r=>r.asset.sha256='f'.repeat(64),r=>r.recordingProtection.regions[0].timelineEndFrame++,r=>r.recordingProtection.regions[0].renderedPcmSha256='e'.repeat(64),r=>r.recordingProtection.regions=[],r=>r.recordingProtection.regions.push(structuredClone(r.recordingProtection.regions[0]))]){const r=receipt();mutate(r);assert.equal(recordingProtectionSummary(r),'invalid');}
});

test('same output Asset in an older revision cannot hide the new revision proof',()=>{
 const statement=tree.statements.find(n=>ts.isLabeledStatement(n)&&n.getText(tree).includes('renderReceiptInHistory ='));
 const ui=vm.createContext({AbortController,renderObservation:null,renderReceipt:receipt(),renderHistory:[receipt(ids.other)]});
 const evaluate=()=>vm.runInContext(ts.transpileModule(statement.statement.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText,ui);
 evaluate();assert.equal(ui.renderReceiptInHistory,false);ui.renderHistory.push(receipt());evaluate();assert.equal(ui.renderReceiptInHistory,true);
});
for(const failure of [false,true])test(`newest saved-receipt GET wins over stale ${failure?'failure':'success'}`,async()=>{
 const old=deferred(),fresh=deferred();let count=0;const ui=panel({listArrangementRenders:()=>++count===1?old.promise:fresh.promise});
 const first=ui.loadRenderHistory(ui.songId),second=ui.loadRenderHistory(ui.songId);fresh.resolve({renders:[receipt()]});await second;
 if(failure)old.reject(Error('old error'));else old.resolve({renders:[receipt(ids.other)]});await first;assert.equal(ui.renderHistory[0].planRevisionId,ids.revision);assert.equal(ui.renderHistoryError,'');
});

test('production capability client uses an encoded Song-scoped GET with no mutation payload',async()=>{
 const api=await readFile(new URL('../src/lib/control-api.ts',import.meta.url),'utf8');
 const declaration=api.match(/export const getArrangementRecordingProtectionCapability = [\s\S]*?\n\);/)[0].replace('export const','const');let call;
 const context=vm.createContext({AbortController,renderObservation:null,request:(...args)=>{call=args;return Promise.resolve({recordingProtection:capability});}});
 vm.runInContext(ts.transpileModule(declaration+'\nglobalThis.readCapability=getArrangementRecordingProtectionCapability;',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText,context);
 await context.readCapability('song/id');assert.deepEqual(call,['/v1/songs/song%2Fid/arrangement/capabilities']);
});

test('explicit retry requires a completed history reconciliation and never starts automatically',async()=>{
 let posts=0;const ui=panel({isDirty:false,renderSavedArrangement:async()=>{if(++posts===1)throw Error('storage unavailable');return {render:receipt()};}});
 await ui.renderArrangement();assert.equal(posts,1);assert.equal(ui.renderReconciledRevisionId,ids.revision);
 ui.canRenderSaved=false;
 const rule=tree.statements.find(n=>ts.isLabeledStatement(n)&&n.getText(tree).includes('canRetrySaved ='));
 const evaluate=()=>vm.runInContext(ts.transpileModule(rule.statement.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText,ui);
 evaluate();assert.equal(ui.canRetrySaved,true);assert.equal(posts,1);await ui.renderArrangement(true);assert.equal(posts,2);assert.equal(ui.renderReceipt.planRevisionId,ids.revision);
 ui.renderReconciledRevisionId='';evaluate();assert.equal(ui.canRetrySaved,false);ui.renderHistoryState='error';evaluate();assert.equal(ui.canRetrySaved,false);
});
