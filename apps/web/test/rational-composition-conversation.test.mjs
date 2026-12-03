import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {compile} from 'svelte/compiler';
const editor=await readFile(new URL('../src/lib/workspace/RationalComposition.svelte',import.meta.url),'utf8');
const review=await readFile(new URL('../src/lib/workspace/ReviewedPlan.svelte',import.meta.url),'utf8');
test('rational composer requests pin the current revision and selected occurrence/part',()=>{
 compile(editor,{generate:false});compile(review,{generate:false});
 assert.match(editor,/expectedRevisionId=revisionId,occurrenceId=selectedOccurrenceId,partId=selectedPartId/);
 assert.match(editor,/proposalPending\|\|isDirty\|\|!musicalRequest.trim\(\)/);
 assert.match(review,/rationalSelection:\{occurrenceId:request.occurrenceId,partId:request.partId,allowedChanges:request.allowedChanges,alternatives:request.alternatives,/);
 assert.match(review,/request.expectedRevisionId!==plan.currentRevision.id/);
 assert.match(review,/otherUnsavedChanges=openChoiceResolutionDirty\|\|referenceNotesDirty\|\|compositionDirty\|\|compositionRequestDirty/);
});
test('proposal comparison tears down prior playback and protects unsaved work before Apply',()=>{
 assert.match(review,/\{#key `\$\{pending.id\}:\$\{comparisonSource\}`\}/);
 assert.match(review,/pending.beforeDocument:pending.afterDocument/);
 assert.match(review,/disabled=\{actionBusy\|\|planDirty\|\|planDetailsDirty\|\|compositionDirty\}/);
 assert.match(review,/composition\?\.schemaVersion===3 && !pending/);
 assert.match(editor,/onDestroy\(\(\) => \{\s*disposed = true;\s*requestDirty = false;\s*stopAudition\(\)/);
});
test('the main Song conversation receives the same rational selection and refreshes its review panel',async()=>{
 const song=await readFile(new URL('../src/lib/workspace/SongWorkspace.svelte',import.meta.url),'utf8');
 assert.match(song,/onMusicalSelection=\{selected=>\{rationalSelection=selected;rationalOccurrenceId=selected.occurrenceId;coproducerContextChosenByUser=false;conversationScope='selected-section';\}\}/);
 assert.match(song,/rationalSelection:\{occurrenceId:rationalSelection.occurrenceId,partId:rationalSelection.partId,allowedChanges:/);
 assert.match(song,/conversationContextLabel=\{conversationScope==='song' \? 'Whole Song' : coproducerContextChosenByUser/);
 assert.match(song,/scoreFocused \? rationalSelectionLabel : null/);
 assert.match(song,/proposalHistoryKey=\{/);
 assert.match(review,/proposalHistoryKey!==receivedProposalHistoryKey/);
 assert.match(song,/!reviewedPlanDirty && !reviewedPlanWorking/);
});
test('preservation is saved as its own revision and hard locks stop scoped proposal submission',()=>{
 assert.match(editor,/readonly\|\|hardLocked\|\|proposalDisabled/);
 assert.match(editor,/if\(proposalPending\|\|hardLocked\)return/);
 assert.match(review,/summary:'Changed musical preservation rule'/);
 assert.match(review,/compositionConstraints=\[/);
 assert.match(editor,/Hard lock: keep this score exact/);
 assert.match(editor,/These rules protect written notes and timing/);
 assert.match(editor,/Instrument choices and recorded-audio locks are separate/);
 assert.match(editor,/Soft lock: vary only the selected quality/);
});
test('held score audition is read-only, capability gated, and pinned to the retained composition and run state',()=>{
 assert.match(review,/savedScoreAvailable=c.capabilities\?\.savedCompositionScore===true/);
 assert.match(review,/result.stateSha256!==expectedState/);
 assert.match(review,/sha256HexV3\(result.composition\)!==expectedScore/);
 assert.match(review,/Saved draft · not applied/);
 assert.match(review,/composition=\{heldScore.composition\} revisionId=\{heldScore.baseRevisionId\} readonly=\{true\} \{compact\} initialAuditionTarget="full"/);
});
test('rational auditions join the existing exclusive audio ownership signal',()=>{
 assert.match(editor,/window.addEventListener\('service-road:pause-audio',pausePeer\)/);
 assert.match(editor,/window.removeEventListener\('service-road:pause-audio',pausePeer\)/);
 assert.match(editor,/getAudioTransport\(\).claim\(playbackId,\{stop:stopAudition\}\)/);
 assert.match(editor,/lease.isCurrent\(\)/);
 assert.match(editor,/transportLease\?\.release\(\)/);
 assert.match(editor,/generation !== auditionGeneration/);
});
test('disabled composer leaves retained auditions and local review available',()=>{
 assert.match(review,/composerPaused=c.capabilities\?\.composerInferenceEnabled===false/);
 assert.match(review,/Composer inference is paused/);
 assert.match(review,/proposalDisabled=\{composerPaused\|\|actionBusy/);
 assert.match(review,/disabled=\{actionBusy\} onclick=\{\(\)=>void openSavedScore\(\)\}>Listen to the written draft/);
 assert.match(review,/canApply=\{!planDirty&&!planDetailsDirty&&!compositionDirty\}/);
});

test('phrase authoring pins voice and fixed range, blocks locked phrase mode and includes new phrase review',()=>{
 assert.match(editor,/Phrase start beat/);assert.match(editor,/Phrase end beat/);assert.match(editor,/voiceId:selectedVoiceId,startBeat,endBeat/);
 assert.match(editor,/phraseLocked=replacePhrase&&selectedConstraint\?\.state==='soft_lock'/);
 assert.match(review,/voiceId:request.voiceId,startBeat:request.startBeat,endBeat:request.endBeat/);
 assert.match(review,/rationalEdit.type==='replace_rational_phrase'/);
});
