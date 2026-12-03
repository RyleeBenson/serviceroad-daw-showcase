import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {clearPendingSectionPreview, findRecoveredSectionPreview, readPendingSectionPreview, sectionPreviewStorageKey, sectionPreviewNotAdmitted} from '../src/lib/section-preview-recovery.ts';
import {exactKeptRecordingClip} from '../src/lib/workspace/kept-recording-source.ts';
const pending={version:1,songId:'song-a',key:'request-key-original',input:{planRevisionId:'revision-a',sectionDefinitionId:'definition-a',sectionInstanceId:'instance-a',context:{},constraints:{},candidates:[]}};
const receipt={id:'preview-a',songId:pending.songId,idempotencyKey:pending.key,sourcePlanRevisionId:pending.input.planRevisionId,sectionDefinitionId:pending.input.sectionDefinitionId,sectionInstanceId:pending.input.sectionInstanceId};
function storage(){const data=new Map();return {data,getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};}
test('only exact request identity recovers; nearby same-revision request never does',()=>{
 assert.equal(findRecoveredSectionPreview([{...receipt,idempotencyKey:'another-request'}],pending),null);
 assert.equal(findRecoveredSectionPreview([{...receipt,songId:'other'}],pending),null);
 assert.equal(findRecoveredSectionPreview([{...receipt,sourcePlanRevisionId:'other'}],pending),null);
 assert.equal(findRecoveredSectionPreview([{...receipt,sectionInstanceId:'other'}],pending),null);
 assert.equal(findRecoveredSectionPreview([receipt],pending),receipt);
});
test('exact request body survives reload and malformed or wrong-Song records remain blocked',()=>{
 const s=storage(),key=sectionPreviewStorageKey(pending.songId);s.setItem(key,JSON.stringify(pending));
 assert.deepEqual(readPendingSectionPreview(s,pending.songId),pending);
 s.setItem(key,JSON.stringify({...pending,songId:'other'}));assert.throws(()=>readPendingSectionPreview(s,pending.songId));
 s.setItem(key,'{broken');assert.throws(()=>readPendingSectionPreview(s,pending.songId));assert.equal(s.getItem(key),'{broken');
});
test('late acknowledgment cannot clear another tab request',()=>{
 const s=storage(),key=sectionPreviewStorageKey(pending.songId),newer={...pending,key:'new-request-key'};
 s.setItem(key,JSON.stringify(newer));assert.equal(clearPendingSectionPreview(s,pending),false);assert.equal(s.getItem(key),JSON.stringify(newer));
 s.setItem(key,JSON.stringify(pending));assert.equal(clearPendingSectionPreview(s,pending),true);assert.equal(s.getItem(key),null);
});
test('Keep uses exact clip identity, not first same-asset crop, and has no ambiguous fallback',()=>{
 const output={assetId:'asset-a',sha256:'a'.repeat(64)};
 const first={id:'old-crop',source:{...output,audioRegionId:'wrong-region'}},kept={id:'kept-clip',source:{...output,audioRegionId:'right-region'}};
 const arrangement={clips:[first,kept]};
 assert.equal(exactKeptRecordingClip(arrangement,output,'kept-clip'),kept);
 assert.equal(exactKeptRecordingClip(arrangement,output,undefined),null);
 assert.equal(exactKeptRecordingClip(arrangement,{...output,sha256:'b'.repeat(64)},'kept-clip'),null);
 assert.equal(exactKeptRecordingClip({clips:[kept,kept]},output,'kept-clip'),null);
});
test('component submits saved body/key, persists before admission, and removes fuzzy time recovery',async()=>{
 const s=await readFile(new URL('../src/lib/workspace/SectionPreviewPanel.svelte',import.meta.url),'utf8');
 assert.ok(s.indexOf('localStorage.setItem(sectionPreviewStorageKey(songId), JSON.stringify(pending))') < s.indexOf('await submitPendingPreview(pending)'));
 assert.match(s,/createPreviewSet\(owner, pending.input, pending.key\)/);
 assert.doesNotMatch(s,/requestStartedAt|uncertainRequestKey|Date\.parse\(item\.createdAt\)/);
 assert.match(s,/findRecoveredSectionPreview\(\[result.previewSet\], pending\)/);
});

test('only confirmed non-admission rejections release the pending identity',()=>{
 assert.equal(sectionPreviewNotAdmitted('stale_plan_revision'),false);assert.equal(sectionPreviewNotAdmitted('preview_context_mismatch'),false);
 assert.equal(sectionPreviewNotAdmitted('invalid_preview',true),true);assert.equal(sectionPreviewNotAdmitted('invalid_preview',false),false);
 assert.equal(sectionPreviewNotAdmitted('provider_dispatch_disabled',false),false);assert.equal(sectionPreviewNotAdmitted('preview_idempotency_conflict'),false);
 assert.equal(sectionPreviewNotAdmitted('preview_recovery_failed'),false);assert.equal(sectionPreviewNotAdmitted(undefined),false);
});
