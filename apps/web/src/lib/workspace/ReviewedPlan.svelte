<script lang="ts">
  import SupportDetails from './SupportDetails.svelte';
  import {reviewFactualArrangement,recoverSavedCompositionReview} from '$lib/phase-a-api';
  import SongProtections from './SongProtections.svelte';
  import ProductionChoices from './ProductionChoices.svelte';
  import MusicalPlanDetails from './MusicalPlanDetails.svelte';
  import ReferenceFindings from './ReferenceFindings.svelte';
  import AudioListening from './AudioListening.svelte';
  import AudioTranscription from './AudioTranscription.svelte';
  import RationalComposition from './RationalComposition.svelte';
  import ReinterpretationDrafts from './ReinterpretationDrafts.svelte';
  import {selectedReinterpretationDraft} from './reinterpretation-drafts';
  import CitationRepairAction from './CitationRepairAction.svelte';
  import PartPerformances from './PartPerformances.svelte';
  import RationalAlternativeReview from './RationalAlternativeReview.svelte';
  import {applyAlternativeWithRecovery} from '$lib/rational-alternatives';
  import FailedCompositionUnit from './FailedCompositionUnit.svelte';
  import {sha256HexV3,stableJsonV3,compositionSourcePlanV3} from '$lib/composition-v3';
  import {effectiveMusicalPlan} from '$lib/musical-plan-sections';
  import {selectCompositionReview} from '$lib/composition-review';
  import {onMount, tick} from 'svelte';
  import {isPollingVisible,watchPollingVisibility} from './poll-visibility';
  import {assignSongPerformer,appendSongPlanRevision,applyCoproducerProposal,dismissCoproducerProposal,getCoproducerHistory,createCoproducerProposal,getSongPlan,uploadAsset,uploadAudioSource,getAudioWorkbench} from '$lib/control-api';
  import type {SongPlanRead,CoproducerProposal,ControlTake} from '$lib/control-api';
  import {listMusicReferences,addMusicReference,reviewMusicReference,analyzeMusicReference,readPlanReview,approvePlan,prepareMusicalPlan,recoverMusicalPlan,listCompositionRuns,readCompositionRunDiagnostics,readSavedCompositionScore,composePlan,continueReviewedComposition,continueHeldCompositionDraft,cancelComposition,resumeComposition,retryUnknownCompositionSection,reviewSavedArrangement,recoverSavedCompositionResponse,canRecoverSavedCompositionResponse,hasCurrentReviewCitationRecovery} from '$lib/phase-a-api';
  import type {MusicReference,MusicalPlan,ReviewState,CompositionRun} from '$lib/phase-a-api';
  import {readUnitCorrection,proposeUnitCorrection,reviewUnitCorrection,type UnitRecoveryCandidate,type UnitRecoveryProposal,type RecoveryUnit} from '$lib/phase-a-api';
  export let songId:string;
  export let onUseCandidateTake:((take:ControlTake,previewSetId:string,candidateId:string)=>void|Promise<void>)|null=null;
  let generatedPreviewWorking=false,archivedPreviewWorking=false;
  export let scoreFocused=false;
  export let compact=false;
  let referencesOpen=scoreFocused&&!compact;
  let songOptionsOpen=false, songOptionsDefault:boolean|undefined;
  let sourceReferencesElement:HTMLDetailsElement|undefined;
  export let sourceReferenceFocusRequest:{referenceId:string|null;sequence:number}|null=null;
  let lastSourceReferenceFocusRequest:typeof sourceReferenceFocusRequest=null;
  $: {
    const next=!compact||(!draft&&!initialPlanPending)||needsReferenceReview||unfinishedPlanning;
    if(songOptionsDefault!==next){songOptionsDefault=next;if(next)songOptionsOpen=true;}
  }
  $: if(sourceReferenceFocusRequest&&sourceReferenceFocusRequest!==lastSourceReferenceFocusRequest){
    lastSourceReferenceFocusRequest=sourceReferenceFocusRequest;
    void revealSourceTiming(sourceReferenceFocusRequest);
  }
  async function revealSourceTiming(request:NonNullable<typeof sourceReferenceFocusRequest>){
    const owner=songId;
    songOptionsOpen=true;referencesOpen=true;
    await tick();
    if(songId!==owner||sourceReferenceFocusRequest!==request)return;
    const articles=Array.from(sourceReferencesElement?.querySelectorAll<HTMLElement>('[data-reference-id]')??[]);
    const article=articles.find(item=>item.dataset.referenceId?.toLowerCase()===request.referenceId?.toLowerCase());
    const target=article?.querySelector<HTMLElement>('[data-source-timing-review]')??article??sourceReferencesElement;
    target?.scrollIntoView({block:'nearest'});
    target?.querySelector<HTMLElement>('button, summary')?.focus({preventScroll:true});
  }
  export let externalBusy=false;
  export let alternativeGenerationDisabled=false;
  export let onGenerateAlternative:((input:import('$lib/control-api').CreateCoproducerProposalInput)=>Promise<void>)|null=null;
  export let alternativeSelection:import('$lib/control-api').ReinterpretationDraftSelection|null=null;
  export let alternativeChatActive=false;
  export let alternativeChatLocked=false;
  export let onEditAlternativeInChat:((target:import('./alternative-conversation').AlternativeEditTarget)=>void)|null=null;
  export let onAlternativeApplied:((proposal:CoproducerProposal,plan:SongPlanRead)=>void)|null=null;
  let alternativeDirty=false,alternativeWorking=false;
  export let visibleProposalId:string|null=null;
  $: visibleProposalId=pending?.id||null;
  let productionNeedsAttention=false;
  export let hasUnsavedChanges=false;
  export let working=false;
  let compositionDirty=false,compositionRequestDirty=false,planDetailsDirty=false;
  let transcriptionWorkingByReference:Record<string,boolean>={},transcriptionDirtyByReference:Record<string,boolean>={};
  let performerWorking=false,productionWorking=false,protectionWorking=false;
  let listeningWorkingByReference:Record<string,boolean>={};
  $: listeningWorking=references.some(reference=>listeningWorkingByReference[reference.id]);
  let comparisonSource:'original'|'suggestion'='suggestion';
  let comparisonProposalId='';
  $: if(pending?.id!==comparisonProposalId){comparisonProposalId=pending?.id||'';comparisonSource='suggestion';}
  $: rationalEdit=pending?.operations.find(op=>op.type==='edit_rational_composition'||op.type==='replace_rational_phrase');
  $: alternativeEdit=pending?.operations.find(op=>op.type==='edit_reinterpretation_alternative');
  $: alternativeReviewReady=!!(pending&&alternativeEdit&&selectedReinterpretationDraft(pending.beforeDocument,alternativeEdit.predecessorSelection)&&selectedReinterpretationDraft(pending.afterDocument,alternativeEdit.successorSelection));
  $: alternativeSet=pending?.operations.find(op=>op.type==='rational_composition_alternatives');
  let alternativeHistory:CoproducerProposal[]=[],archivedAlternativeId='',alternativeDecisions:Record<string,string>={};
  $: archivedAlternative=alternativeHistory.find(item=>item.id===archivedAlternativeId)||null;
  export let engineeringFixture=false;
  export let plan:SongPlanRead;
  export let initialBrief='';
  export let selectedMusicalOccurrence='';
  export let proposalHistoryKey='';
  let receivedProposalHistoryKey='';
  $: if(mounted&&proposalHistoryKey!==receivedProposalHistoryKey){receivedProposalHistoryKey=proposalHistoryKey;void refresh();}
  export let preparingInitialPlan=false;
  export let onSaved:(plan:SongPlanRead)=>void=()=>{};
  export let onRefresh:()=>void=()=>{};
  export let onMusicalSelection:((selection:import('$lib/control-api').RationalSelection&{revisionId:string;allowedChanges:string[]})=>void)|null=null;
  export let performerBlocked = false;
  export let onSourceCatalogChanged:(ownerSongId:string)=>void=()=>{};
  let referenceObservations:Record<string,string>={},completedProposalMissing=false,continuationAvailable=false,continuationSourceId='',heldDraftSourceId='';
  let reviewSavedArrangementAvailable=false,savedScoreAvailable=false,composerPaused=false,citationRepairWorking=false;
  let diagnosticsRun:CompositionRun|null=null,diagnosticsContext='',diagnosticsReadEpoch=0,diagnosticsLoading=false,diagnosticsError='';
  let diagnosticsController:AbortController|null=null;
  let factualReviewAcknowledged=false,factualReviewContext='';
  const currentFactualReviewKey=()=>JSON.stringify([songId,latest?.id,latest?.stateSha256,latest?.state.factualReviewSource,plan.currentRevision.id,review?.review?.id]);
  $: factualReviewKey=JSON.stringify([songId,latest?.id,latest?.stateSha256,latest?.state.factualReviewSource,plan.currentRevision.id,review?.review?.id]);
  $: if(factualReviewContext!==factualReviewKey){factualReviewContext=factualReviewKey;factualReviewAcknowledged=false;}
  $: canRequestFactualReview=!!latest?.state.factualReviewSource&&latest.status==='review_required'
    &&!latest.state.reviewCurrentSelected&&!latest.state.reviewCurrentMode
    &&loaded&&!composerPaused&&!actionBusy&&!working&&!active&&!performerBlocked&&!hasUnsavedChanges&&!planDirty
    &&!pending&&!pendingSectionCorrection&&!correctionCandidate&&!correctionProposal&&!!review?.review
    &&review.baseRevisionId.toLowerCase()===plan.currentRevision.id.toLowerCase();
  async function requestFactualReview(){
    if(!canRequestFactualReview||!factualReviewAcknowledged||factualReviewContext!==currentFactualReviewKey()||!latest||!review?.review)return;
    const owner=songId,run=latest,approved=review,key=currentFactualReviewKey();
    factualReviewAcknowledged=false;
    await act('Reviewing saved arrangement again',async()=>{
      if(key!==currentFactualReviewKey())throw new Error('The saved arrangement changed. Review the current version before trying again.');
      await reviewFactualArrangement(owner,run,approved);
      if(songId===owner&&latest?.id===run.id)notice='Another review was requested for the same saved notes. Checking its progress…';
    });
  }
  $: canUseSavedReview=!!latest?.state.assessmentReceiptRecovery&&latest.status==='review_required'
    &&loaded&&!actionBusy&&!working&&!active&&!performerBlocked&&!hasUnsavedChanges&&!planDirty
    &&!pending&&!pendingSectionCorrection&&!correctionCandidate&&!correctionProposal&&!!review?.review
    &&review.baseRevisionId.toLowerCase()===plan.currentRevision.id.toLowerCase();
  async function useSavedReview(){
    if(!canUseSavedReview||!latest||!review?.review)return;
    const owner=songId,run=latest,approved=review;
    await act('Using saved review',async()=>{
      const result=await recoverSavedCompositionReview(owner,run,approved);
      if(songId!==owner||latest?.id!==run.id)return;
      notice=result.run.state.planConformance?.status==='pass'
        ?'The saved review is valid. Preparing the arrangement for you to keep.'
        :'The saved review is restored. Its musical feedback is ready.';
    });
  }
  const currentDiagnosticsKey=()=>JSON.stringify([songId,latest?.id,latest?.stateSha256,latest?.status,latest?.state.compositionSha256,plan.currentRevision.id]);
  $: diagnosticsKey=JSON.stringify([songId,latest?.id,latest?.stateSha256,latest?.status,latest?.state.compositionSha256,plan.currentRevision.id]);
  $: if(diagnosticsContext!==diagnosticsKey){
    diagnosticsContext=diagnosticsKey;diagnosticsReadEpoch++;diagnosticsController?.abort();diagnosticsController=null;
    diagnosticsRun=null;diagnosticsLoading=false;diagnosticsError='';
  }
  $: diagnosticAttempts=diagnosticsRun?.state.attempts??latest?.state.attempts??[];
  $: latestFailedAssessment=[...diagnosticAttempts].reverse().find(attempt=>attempt.stage.startsWith('plan_conformance')
    &&!!latest?.state.compositionSha256&&attempt.stage.endsWith(`:${latest.state.compositionSha256}`)
    &&(['failed','outcome_unknown','not_dispatched'].includes(attempt.status)||attempt.validationFailed));
  function attemptScoreContext(stage:string,score:string|null|undefined){
    const assessedScore=/^plan_conformance[^:]*:([a-f0-9]{64})$/.exec(stage)?.[1];
    return assessedScore?(assessedScore===score?'Current saved score':'Earlier score'):'Saved run work';
  }
  async function openSavedProviderDetails(){
    if(diagnosticsLoading||!latest)return;
    const owner=songId,runId=latest.id,stateSha256=latest.stateSha256,key=currentDiagnosticsKey(),epoch=++diagnosticsReadEpoch;
    diagnosticsController?.abort();diagnosticsController=new AbortController();diagnosticsLoading=true;diagnosticsError='';
    const current=()=>mounted&&epoch===diagnosticsReadEpoch&&key===currentDiagnosticsKey();
    try{
      const result=await readCompositionRunDiagnostics(owner,runId,diagnosticsController.signal);
      if(!current())return;
      if(result.stateSha256!==stateSha256||result.run.status!==latest?.status||result.run.state.compositionSha256!==latest?.state.compositionSha256)
        throw new Error('The saved run changed while its provider details were being read. Refresh saved work, then read the details again.');
      // This is a pinned diagnostic view, never a replacement for current run state or action eligibility.
      diagnosticsRun=result.run;
    }catch(cause){if(current())diagnosticsError=cause instanceof Error?cause.message:'Saved provider details could not be read.';}
    finally{if(current()){diagnosticsLoading=false;diagnosticsController=null;}}
  }
  let heldScore:Awaited<ReturnType<typeof readSavedCompositionScore>>|null=null;
  $: if(heldScore && (heldScore.runId!==latest?.id||heldScore.stateSha256!==latest?.stateSha256))heldScore=null;
  let references:MusicReference[]=[],review:ReviewState|null=null,runs:CompositionRun[]=[],pending:CoproducerProposal|null=null;
  let brief='',style='',briefEdited=false,styleEdited=false,writeLyrics=false,writeLyricsEdited=false,referenceText='',referenceKind='lyrics',referenceRole='general',busy='',error='',notice='',submissionKey=crypto.randomUUID();
  let savedAudio:import('$lib/control-api').AudioWorkbench|null=null,savedAudioSong='',savedAudioId='',savedRegionId='';
  let audioPending:import('$lib/control-api').AudioLibraryAsset|null=null,audioStart=0,audioEnd=0,audioObservations='';
  let draft:MusicalPlan|null=null,lastRevision='',mounted=false,refreshing=false,refreshQueued=false,loaded=false,recoveryAcknowledged=false;
  let choiceResolutions:Record<number,string>={};
  const tentativeProducerResolution='Let the producer make tentative musical choices for this open decision in a reversible audition, within my existing brief, protected material and supported tools. Preserve the original request and any source recordings. Keep uncertainty and renderer limitations visible; this does not establish exact score adherence or authorize unrelated source edits.';
  type PlanningHistoryMessage={id:string;role:string;kind:string;content:string;context:unknown;createdAt?:string};
  type PlanningHistoryState={requestMessageId:string;brief:string;style?:string;writeOriginalLyrics?:boolean;referenceIds:string[];status:'pending'|'candidate_received'|'completed'|'failed';candidateAvailable:boolean;failureText?:string;createdAt?:string;baseRevisionId?:string;planRevisionId?:string};
  let planningHistoryState:PlanningHistoryState|null=null;
  let planningRecoveryAcknowledged=false;
  let observedPlanning:PlanningHistoryState|null=null,planningClock=Date.now(),planningObservationStoppedId='';
  let planningSubmission:{songId:string;baseRevisionId:string;brief:string;style:string;writeOriginalLyrics:boolean;startedAt:number}|null=null;
  let planningWatchedRequestId='',planningError=false;
  $: observingPlanning=shouldObservePlanning(planningClock,observedPlanning,busy,songId,planningSubmission,
    editedPlanningInputs,planDirty||planDetailsDirty||compositionDirty||compositionRequestDirty,planningObservationStoppedId);
  function shouldObservePlanning(now:number,history:PlanningHistoryState|null,label:string,owner:string,
    submission:typeof planningSubmission,edited:boolean,dirty:boolean,stoppedId:string){
    if(dirty||submission&&submission.songId!==owner)return false;
    if(submission){if(brief.trim()!==submission.brief||(style||brief).trim()!==submission.style||writeLyrics!==submission.writeOriginalLyrics)return false;}
    else if(edited)return false;
    const inFlight=label==='Planning your Song'||label==='Continuing saved planning';
    const started=inFlight?submission?.startedAt:Date.parse(history?.createdAt||'');
    if(!Number.isFinite(started)||started===undefined||now<started||now-started>25*60*1000)return false;
    if(inFlight)return true;
    return !!history&&history.requestMessageId!==stoppedId&&['pending','candidate_received'].includes(history.status);
  }
  function reconcilePlanningObservation(history:PlanningHistoryState|null){
    observedPlanning=history;
    if(planningSubmission&&history&&history.baseRevisionId?.toLowerCase()===planningSubmission.baseRevisionId.toLowerCase()
      &&history.brief.trim()===planningSubmission.brief&&(history.style||history.brief).trim()===planningSubmission.style
      &&(history.writeOriginalLyrics===true)===planningSubmission.writeOriginalLyrics)planningWatchedRequestId=history.requestMessageId;
    if(!planningError||history?.requestMessageId!==planningWatchedRequestId)return;
    if(history.status==='completed'&&history.planRevisionId?.toLowerCase()===plan.currentRevision.id.toLowerCase()){
      error='';notice='Your musical plan was recovered from saved work without repeating the composer request.';
      planningError=false;planningSubmission=null;
    }else if(history.status==='failed'&&history.failureText){error=history.failureText;planningError=false;}
  }
  let correctionCandidate:UnitRecoveryCandidate|null=null,correctionProposal:UnitRecoveryProposal|null=null,correctionStateSha256='',correctionSongId='';
  let correctionAttemptId='';
  $: if(correctionSongId&&correctionSongId!==songId){correctionCandidate=null;correctionProposal=null;correctionStateSha256='';correctionSongId='';}
  let refreshPromise:Promise<void>|null=null;
  let refreshContextEpoch=0,refreshContextSongId='',refreshContextRevision='',refreshContextPlan:SongPlanRead|null=null;
  $: if(songId!==refreshContextSongId||plan!==refreshContextPlan||plan.currentRevision.id!==refreshContextRevision){
    refreshContextEpoch++;refreshContextSongId=songId;refreshContextPlan=plan;refreshContextRevision=plan.currentRevision.id;
  }
  $: if(plan.currentRevision.id!==lastRevision){lastRevision=plan.currentRevision.id;draft=plan.currentRevision.document.musicalPlan ? structuredClone(plan.currentRevision.document.musicalPlan):null;brief=draft?.brief || brief;style=draft?.style || style;choiceResolutions={};if(draft){briefEdited=false;styleEdited=false;}if(mounted)void refresh();}
  $: if(initialBrief&&!draft&&!plan.currentRevision.document.musicalPlan&&!briefEdited&&!planningHistoryState){brief=initialBrief;if(!styleEdited)style=initialBrief;}
  $: if(mounted&&!preparingInitialPlan&&initialBrief&&!plan.currentRevision.document.musicalPlan&&!planningHistoryState)void refresh();
  $: latest=runs[0] || null;
  $: citationRecoveryRun=!!latest&&hasCurrentReviewCitationRecovery(latest);
  $: heldEditsAwaitingAssessment=latest?.state.seedSource?.kind==='held_complete_draft_continuation'
    &&!!latest?.state.unitRecoveryAttachments?.length&&!!latest?.state.compositionSha256
    &&latest?.state.planConformance?.compositionSha256!==latest?.state.compositionSha256;
  $: assessmentIsHistorical=!!latest?.state.compositionSha256&&!!latest?.state.planConformance?.compositionSha256
    &&latest.state.planConformance.compositionSha256!==latest.state.compositionSha256;
  $: historicalAssessmentFailure=assessmentIsHistorical&&latest?.state.failure?.code==='composition_plan_conformance_required'
    &&(latest.state.failure.message.startsWith('The original score assessment still needs review:')
      ||latest.state.failure.message.startsWith('The complete score needs a correction to match its approved plan:'));
  $: continuationSources=runs.filter(run=>run.status==='completed'&&!!run.state.compositionSha256);
  $: if(continuationSourceId&&!continuationSources.some(run=>run.id===continuationSourceId))continuationSourceId='';
  $: heldDraftSources=runs.filter(run=>{
    const state=run.state,plan=state.planDocument?.musicalPlan,report=state.planConformance;
    const decisions=state.unitRecoveryDecisions||[],attachments=new Set((state.unitRecoveryAttachments||[]).map(item=>item.decisionId));
    const recoveriesSettled=!decisions.some(item=>item.status==='pending')
      &&decisions.filter(item=>item.status==='kept').every(item=>attachments.has(item.id));
    const orderedComplete=!!plan?.occurrences&&state.units.length===plan.occurrences.length
      &&state.units.every((unit,index)=>unit.occurrenceId===plan.occurrences[index]?.id);
    // Display eligibility only. SQL replays the exact kept lineage and verifies
    // the earlier negative report against its original score before importing.
    const keptCorrectionLineage=state.seedSource?.kind==='held_complete_draft_continuation'
      &&decisions.some(item=>item.status==='kept'&&item.source.mode==='continuation_source')
      &&decisions.every(item=>item.source.mode==='continuation_source');
    return run.status==='review_required'&&state.requiresPlanConformance===true&&typeof run.stateSha256==='string'&&/^[a-f0-9]{64}$/.test(run.stateSha256)
      &&!!state.compositionSha256&&orderedComplete&&recoveriesSettled
      &&report?.status==='review_required'&&report.planSha256===state.planSha256
      &&(report.compositionSha256===state.compositionSha256||keptCorrectionLineage);
  });
  $: if(heldDraftSourceId&&!heldDraftSources.some(run=>run.id===heldDraftSourceId))heldDraftSourceId='';
  $: keptSectionCorrections=(latest?.state.unitRecoveryDecisions||[]).filter(decision=>decision.status==='kept'&&!(latest?.state.unitRecoveryAttachments||[]).some(attachment=>attachment.decisionId===decision.id));
  $: manualCorrectionReady=keptSectionCorrections.length===1&&keptSectionCorrections[0].source.replacesExistingUnit===true&&latest?.state.units.length===latest?.state.planDocument.musicalPlan.occurrences.length;
  $: pendingSectionCorrection=latest?.state.unitRecoveryDecisions?.some(decision=>decision.status==='pending')||false;
  $: canReviewSavedArrangement=reviewSavedArrangementAvailable&&!citationRecoveryRun&&!latest?.state.reviewCurrentSelected&&!latest?.state.reviewCurrentMode&&!!latest?.state.compositionSha256&&latest.state.units.length===latest.state.planDocument.musicalPlan.occurrences.length&&!pendingSectionCorrection&&!keptSectionCorrections.length;
  $: failedSectionResponses=(latest?.state.attempts||[]).filter(attempt=>!!attempt.id&&attempt.validationFailed===true
    &&attempt.stage.startsWith('occurrence:')&&!latest?.state.units.some(unit=>attempt.stage===`occurrence:${unit.occurrenceId}`));
  $: if(!failedSectionResponses.some(attempt=>attempt.id===correctionAttemptId))correctionAttemptId=failedSectionResponses.at(-1)?.id||'';
  $: interrupted=latest?.status==='running' && !!latest.leaseExpiresAt && Date.parse(latest.leaseExpiresAt)<Date.now();
  $: active=(latest?.status==='running'&&!interrupted)||latest?.status==='queued';
  $: correctingSection=active&&latest?.state.manualRecoveryMode?.mode!=='manual_only'&&latest?.state.attempts.at(-1)?.status==='started'&&latest?.state.attempts.at(-1)?.stage.startsWith('semantic_repair:');
  $: initialPlanPending=preparingInitialPlan;
  $: unfinishedPlanning=planningHistoryState?.status==='pending'||planningHistoryState?.status==='candidate_received'||(planningHistoryState?.status==='failed'&&planningHistoryState.candidateAvailable);
  $: editedPlanningInputs=briefEdited||styleEdited||writeLyricsEdited;
  $: transcriptionWorking=references.some(reference=>transcriptionWorkingByReference[reference.id]);
  $: transcriptionDirty=references.some(reference=>transcriptionDirtyByReference[reference.id]);
  // An unsaved ABC edit blocks competing mutations, but navigation may still ask
  // whether to discard it. Only an executing action is reported as working.
  $: actionBusy=alternativeWorking||externalBusy||citationRepairWorking||!!busy||preparingInitialPlan||performerWorking||transcriptionWorking||transcriptionDirty||productionWorking||protectionWorking||listeningWorking;
  $: working=alternativeWorking||citationRepairWorking||!!busy||preparingInitialPlan||performerWorking||transcriptionWorking||generatedPreviewWorking||archivedPreviewWorking||productionWorking||protectionWorking||listeningWorking;
  $: referenceNotesDirty=references.some(reference=>referenceObservations[reference.id]!==undefined&&referenceObservations[reference.id]!== (reference.observations||''));
  $: openChoiceResolutionDirty=Object.values(choiceResolutions).some(value=>value?.trim());
  $: otherUnsavedChanges=openChoiceResolutionDirty||referenceNotesDirty||compositionDirty||compositionRequestDirty||planDetailsDirty||planDirty||!!audioPending||!!referenceText.trim()||writeLyricsEdited||(briefEdited&&brief!==(plan.currentRevision.document.musicalPlan?.brief??planningHistoryState?.brief??initialBrief))||(styleEdited&&style!==(plan.currentRevision.document.musicalPlan?.style??planningHistoryState?.style??initialBrief));
  $: hasUnsavedChanges=alternativeDirty||otherUnsavedChanges||transcriptionDirty;
  $: usedReferenceIds=new Set([...(draft?.referenceUses.map(u=>u.referenceId) || []),...(draft?.lyrics.map(l=>l.referenceId) || [])]);
  $: advisorySourceUseIds=new Set((draft?.referenceUses||[]).filter(use=>!use.exact&&references.some(r=>r.id===use.referenceId&&r.kind==='audio'&&(r.audioObservationSet||r.analysis||r.observations?.trim()))).map(use=>use.referenceId));
  $: hasAdvisorySourceEstimates=references.some(r=>advisorySourceUseIds.has(r.id)&&r.reviewState!=='confirmed');
  $: needsReferenceReview=references.some(r=>usedReferenceIds.has(r.id)&&r.reviewState!=='confirmed'&&!advisorySourceUseIds.has(r.id));
  $: blockingChoices=draft?.openChoices.filter(choice=>!draft?.deferredLyrics?.some(item=>item.choice===choice))||[];
  function hasVerifiedOwnerBrief(current:SongPlanRead,state:ReviewState|null){
    const musicalPlan=current.currentRevision.document.musicalPlan,input=musicalPlan?.ownerInput;
    if(typeof input?.brief!=='string'||input.brief!==musicalPlan?.brief||!input.contentHash)return false;
    return [current.ownerInputVerification,state?.ownerInputVerification].some(verification=>verification?.verified===true
      &&typeof verification.planRevisionId==='string'
      &&verification.planRevisionId.toLowerCase()===current.currentRevision.id.toLowerCase()
      &&verification.ownerInputHash===input.contentHash);
  }
  $: canResolveOpenChoice=hasVerifiedOwnerBrief(plan,review);
  function resolveOpenChoice(index:number,resolution:string){
    if(!draft||actionBusy||active||!canResolveOpenChoice||!Number.isInteger(index)||index<0||index>=draft.openChoices.length||!resolution.trim())return;
    const choice=draft.openChoices[index];
    const savedChoiceIndices=(plan.currentRevision.document.musicalPlan?.openChoices||[]).flatMap((savedChoice,savedIndex)=>savedChoice===choice?[savedIndex]:[]);
    const savedChoiceIndex=savedChoiceIndices.length===1?savedChoiceIndices[0]:-1;
    const scope=resolution===tentativeProducerResolution?(savedChoiceIndex>=0?`For open decision ${savedChoiceIndex+1} in saved plan revision ${plan.currentRevision.id}:\n`:`For displayed open decision ${index+1} in the current draft (saved decision identity is ambiguous or unavailable):\n`):'';
    const resolvedBrief=`${brief}\n\nMy resolution:\n${scope}${resolution}`;
    if(resolvedBrief.length>40000){error='The brief is too long to include this resolution. Shorten your brief or resolution before saving.';return;}
    const next=structuredClone(draft);
    next.openChoices.splice(index,1);
    if(next.deferredLyrics&&!next.openChoices.includes(choice))next.deferredLyrics=next.deferredLyrics.filter(item=>item.choice!==choice);
    choiceResolutions=Object.fromEntries(Object.entries(choiceResolutions).filter(([key])=>Number(key)!==index).map(([key,value])=>[Number(key)>index?Number(key)-1:Number(key),value]));
    brief=resolvedBrief;briefEdited=true;draft=next;
    notice='This choice is resolved in your draft. Save plan changes to keep the resolution and review the updated plan.';
  }
  function deferLyricChoice(choice:string,defer:boolean){
    if(!draft||actionBusy||active)return;
    const next=structuredClone(draft);
    next.deferredLyrics=(next.deferredLyrics||[]).filter(item=>item.choice!==choice);
    if(defer)next.deferredLyrics.push({choice,occurrenceIds:next.occurrences.map(item=>item.id)});
    draft=next;
  }
  $: planDirty=JSON.stringify(draft)!==JSON.stringify(plan.currentRevision.document.musicalPlan || null)||(!!draft&&((briefEdited&&brief!==draft.brief)||(styleEdited&&style!==draft.style)));
  $: scoreUsesEarlierPlan=plan.currentRevision.document.composition?.schemaVersion===3&&stableJsonV3(effectiveMusicalPlan(compositionSourcePlanV3(plan.currentRevision.document.composition)?.musicalPlan))!==stableJsonV3(effectiveMusicalPlan(plan.currentRevision.document.musicalPlan));
  const beat=(v:{n:number;d:number})=>v.n/v.d;
  function planningReferenceLabel(id:string){const reference=references.find(item=>item.id===id);return reference?`${reference.kind} · ${reference.intendedRole}`:`Saved reference ${id}`;}
  function planningHistory(messages:PlanningHistoryMessage[]):PlanningHistoryState|null{
    const requestKey=(value:string)=>value.toLowerCase();
    const requests=new Map<string,{message:PlanningHistoryMessage;index:number;input:Record<string,unknown>;sequence?:number}>();
    const statuses=new Map<string,{status:PlanningHistoryState['status'];candidateAvailable:boolean;failureText?:string;planRevisionId?:string}>();
    let latestLegacyRequest:{message:PlanningHistoryMessage;index:number}|null=null;
    const contextOf=(message:PlanningHistoryMessage)=>message.context&&typeof message.context==='object'?message.context as Record<string,unknown>:{};
    const objectOf=(value:unknown)=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
    const referenceIdsOf=(input:Record<string,unknown>)=>{
      const values=input.referenceIds??input.referenceIdentities??input.references??input.referenceIdentity;
      const entries=Array.isArray(values)?values:values===undefined?[]:[values];
      return [...new Set(entries.flatMap(value=>{
        if(typeof value==='string')return [value];
        const item=objectOf(value);const id=item.referenceId??item.id??item.musicReferenceId;
        return typeof id==='string'?[id]:[];
      }))];
    };
    // SQL UUID casing and equal-timestamp message ordering must not detach a
    // terminal notice from its request. Index modern requests before notices.
    for(let index=0;index<messages.length;index++){
      const message=messages[index],context=contextOf(message);
      if(message.role!=='user'||message.kind!=='request'||context.phaseAPlanning!==true)continue;
      const sequence=typeof context.planningSequence==='number'&&Number.isSafeInteger(context.planningSequence)&&context.planningSequence>0?context.planningSequence:undefined;
      requests.set(requestKey(message.id),{message,index,input:objectOf(context.planningInput),sequence});
    }
    for(let index=0;index<messages.length;index++){
      const message=messages[index],context=contextOf(message);
      if(message.role==='user'&&message.kind==='request'){
        if(context.phaseAPlanning===true)latestLegacyRequest=null;
        else latestLegacyRequest={message,index};
        continue;
      }
      if(message.role!=='assistant'||(context.phaseAPlanning!==true&&typeof context.requestMessageId!=='string'))continue;
      const requestMessageId=typeof context.requestMessageId==='string'?context.requestMessageId:'';
      let request=requestMessageId?requests.get(requestKey(requestMessageId)):undefined;
      if(!request&&!requestMessageId&&latestLegacyRequest){const legacy=latestLegacyRequest;request={message:legacy.message,index:legacy.index,input:{}};requests.set(requestKey(request.message.id),request);latestLegacyRequest=null;}
      if(!request)continue;
      const status=context.planningStatus==='failed'||context.failure?'failed':context.planningStatus==='candidate_received'?'candidate_received':'completed';
      const key=requestKey(request.message.id),prior=statuses.get(key);
      const response=objectOf(context.plannerResponse);
      const candidateAvailable=!!(Object.keys(response).length||Object.keys(objectOf(context.musicalPlan)).length||status==='candidate_received');
      const failure=objectOf(context.failure);
      const failureText=status==='failed'?(typeof failure.message==='string'?failure.message:message.content):prior?.failureText;
      // A retained candidate is evidence, not a restart of a failed request.
      // Recovery creates its own request identity; completion stays authoritative.
      const settledStatus=prior?.status==='completed'||status==='completed'?'completed':prior?.status==='failed'||status==='failed'?'failed':status;
      statuses.set(key,{status:settledStatus,candidateAvailable:!!prior?.candidateAvailable||candidateAvailable,failureText,planRevisionId:typeof context.planRevisionId==='string'?context.planRevisionId:prior?.planRevisionId});
    }
    const latest=[...requests.values()].sort((a,b)=>a.sequence!==undefined&&b.sequence!==undefined?a.sequence-b.sequence||a.index-b.index:a.index-b.index).at(-1);
    if(!latest)return null;
    const state=statuses.get(requestKey(latest.message.id));
    const input=latest.input;
    return {requestMessageId:latest.message.id,createdAt:latest.message.createdAt,baseRevisionId:typeof contextOf(latest.message).basePlanRevisionId==='string'?contextOf(latest.message).basePlanRevisionId as string:undefined,planRevisionId:state?.planRevisionId,brief:typeof input.brief==='string'?input.brief:latest.message.content,style:typeof input.style==='string'?input.style:undefined,writeOriginalLyrics:typeof input.writeOriginalLyrics==='boolean'?input.writeOriginalLyrics:undefined,referenceIds:referenceIdsOf(input),status:state?.status||'pending',candidateAvailable:state?.candidateAvailable||false,failureText:state?.failureText};
  }
  async function refresh(){
    if(!mounted)return;
    const ownerSongId=songId;
    if(refreshing){refreshQueued=true;await refreshPromise;return;}
    refreshing=true;
    refreshPromise=(async()=>{do{refreshQueued=false;const expected=plan.currentRevision.id,expectedPlan=plan,expectedEpoch=refreshContextEpoch;
      const rootChanged=()=>expected!==plan.currentRevision.id||expectedPlan!==plan||expectedEpoch!==refreshContextEpoch;
      try{const [r,p]=await Promise.all([listMusicReferences(songId),readPlanReview(songId)]);
        const [c,h]=await Promise.all([listCompositionRuns(songId),getCoproducerHistory(songId)]);
        if(!mounted||songId!==ownerSongId)return;
        if(rootChanged()){refreshQueued=true;continue;}
        if(p.baseRevisionId!==expected.toLowerCase()){
          const current=await getSongPlan(ownerSongId);
          if(!mounted||songId!==ownerSongId)return;
          // A save or navigation may adopt another root while this read is pending.
          // Drain the queued refresh against that root instead of rolling it back.
          if(rootChanged()){refreshQueued=true;continue;}
          if(current.plan)onSaved(current.plan);refreshQueued=true;continue;
        }
        references=r.references;for(const item of references)if(referenceObservations[item.id]===undefined)referenceObservations[item.id]=item.observations||'';review=p;runs=c.runs;composerPaused=c.capabilities?.composerInferenceEnabled===false;continuationAvailable=c.capabilities?.compositionContinuation===true;reviewSavedArrangementAvailable=c.capabilities?.reviewSavedArrangement===true;savedScoreAvailable=c.capabilities?.savedCompositionScore===true;const compositionReview=selectCompositionReview(runs,h.proposals,expected);pending=compositionReview.pending;alternativeHistory=h.proposals.filter(item=>item.status!=='proposed'&&item.operations.some(op=>op.type==='rational_composition_alternatives'));alternativeDecisions=Object.fromEntries((h.messages||[]).filter(item=>item.proposalId&&item.context?.alternativeDecision?.slot).map(item=>[item.proposalId!.toLowerCase(),item.context!.alternativeDecision!.slot]));completedProposalMissing=compositionReview.needsRefresh;loaded=true;
        reconcilePlanningObservation(planningHistory((h.messages||[]) as PlanningHistoryMessage[]));
        if(plan.currentRevision.document.musicalPlan){planningHistoryState=null;}
        else{
          planningHistoryState=planningHistory((h.messages||[]) as PlanningHistoryMessage[]);
          if(planningHistoryState?.brief&&!briefEdited)brief=planningHistoryState.brief;
          if(planningHistoryState?.style!==undefined&&!styleEdited)style=planningHistoryState.style;
          else if(planningHistoryState?.brief&&!styleEdited)style=planningHistoryState.brief;
          if(planningHistoryState?.writeOriginalLyrics!==undefined&&!writeLyricsEdited)writeLyrics=planningHistoryState.writeOriginalLyrics;
        }
      }catch(e){if(!mounted||songId!==ownerSongId)return;if(rootChanged()){refreshQueued=true;continue;}error=e instanceof Error?e.message:'Could not load saved planning work.';refreshQueued=false;}
    }while(refreshQueued&&mounted);})();
    try{await refreshPromise;}finally{refreshing=false;refreshPromise=null;}
  }
  async function act(label:string,fn:()=>Promise<void>){if(externalBusy||citationRepairWorking||busy||initialPlanPending)return;if(transcriptionWorking||transcriptionDirty||productionWorking||protectionWorking||listeningWorking)return;
    const owner=songId,isPlanning=label==='Planning your Song'||label==='Continuing saved planning';
    if(isPlanning){planningSubmission={songId,baseRevisionId:plan.currentRevision.id,brief:brief.trim(),style:(style||brief).trim(),writeOriginalLyrics:writeLyrics,startedAt:Date.now()};planningError=false;planningWatchedRequestId='';planningClock=Date.now();}
    busy=label;error='';notice='';
    try{await fn();if(mounted&&songId===owner)await refresh();}
    catch(e){if(mounted&&songId===owner){error=e instanceof Error?e.message:'The action failed.';if(isPlanning){planningError=true;await refresh();}}}
    finally{busy='';}
  }
  async function openSavedScore(){
    await act('Opening saved composition',async()=>{
      if(!latest?.state.compositionSha256)return;
      const expectedSong=songId,expectedRun=latest.id,expectedState=latest.stateSha256,expectedScore=latest.state.compositionSha256;
      const result=await readSavedCompositionScore(expectedSong,expectedRun);
      if(songId!==expectedSong||latest?.id!==expectedRun||latest.stateSha256!==expectedState)return;
      if(result.runId!==expectedRun||result.stateSha256!==expectedState||result.compositionSha256!==expectedScore||await sha256HexV3(result.composition)!==expectedScore)throw new Error('The retained score changed. Refresh saved work before auditioning it.');
      heldScore=result;notice='Opened the retained score for audition. It remains unaccepted and its review findings are unchanged.';
    });
  }
  async function openSectionCorrection(occurrenceId?:string,attemptId?:string){await act('Opening saved section',async()=>{
    if(!latest)return;const expectedSong=songId,expectedRun=latest.id;
    const pendingCorrection=latest.state.unitRecoveryDecisions?.find(item=>item.status==='pending');
    const target=occurrenceId||(pendingCorrection?.source.mode==='semantic_conformance'?pendingCorrection.source.occurrenceId:undefined);
    const result=await readUnitCorrection(expectedSong,expectedRun,target,attemptId);
    if(songId!==expectedSong||latest?.id!==expectedRun)return;
    correctionSongId=expectedSong;correctionCandidate=result.candidate;correctionProposal=result.proposal;correctionStateSha256=result.candidate.runStateSha256;
  });}
  async function correctionAction(label:string,fn:()=>Promise<void>){
    if(actionBusy)throw new Error('Wait for the current Song action to finish.');
    busy=label;error='';notice='';try{await fn();await refresh();}catch(cause){error=cause instanceof Error?cause.message:'The section correction failed.';throw cause;}finally{busy='';}
  }
  async function proposeSectionCorrection(request:{correctedUnit:RecoveryUnit;reason:string}){await correctionAction('Reviewing section correction',async()=>{
    if(!correctionCandidate||correctionSongId!==songId)throw new Error('Reload the saved section before correcting it.');
    const expectedSong=songId,candidate=correctionCandidate;
    const result=await proposeUnitCorrection(expectedSong,candidate,request.correctedUnit,request.reason,engineeringFixture);
    if(songId!==expectedSong||correctionCandidate?.runId!==candidate.runId)return;
    correctionProposal=result.proposal;correctionStateSha256=result.runStateSha256;notice='The exact correction is saved for review.';
  });}
  async function decideSectionCorrection(keepCorrection:boolean){await correctionAction(keepCorrection?'Keeping section correction':'Dismissing section correction',async()=>{
    if(!correctionCandidate||!correctionProposal||correctionSongId!==songId)throw new Error('Reload the saved correction before reviewing it.');
    const expectedSong=songId,runId=correctionCandidate.runId;
    await reviewUnitCorrection(expectedSong,runId,correctionProposal,correctionStateSha256,keepCorrection);
    if(songId!==expectedSong||correctionCandidate?.runId!==runId)return;
    correctionCandidate=null;correctionProposal=null;correctionStateSha256='';recoveryAcknowledged=false;
    notice=keepCorrection&&latest?.state.seedSource?.kind==='held_complete_draft_continuation'?'Section correction saved. Finish the other section edits, then assess the final arrangement.':keepCorrection?(latest?.state.units.length===latest?.state.planDocument.musicalPlan.occurrences.length?'Section correction kept. Review it against the full arrangement before continuing.':'Section correction kept. Continue to compose the remaining sections.'):'Section correction dismissed; the original failed response remains saved.';
  });}
  async function addText(){await act('Saving reference',async()=>{if(referenceKind==='abc'){const uploaded=await uploadAsset(songId,'music_reference',new Blob([referenceText],{type:'text/x-abc'}),'source-reference.abc',{});await addMusicReference(songId,{kind:'abc',assetId:uploaded.asset.id,intendedRole:referenceRole});}else{await addMusicReference(songId,{kind:referenceKind,text:referenceText,intendedRole:referenceRole});}referenceText='';notice='Original source saved. Review its findings; the current composition was not replaced.';});}
  async function addFile(file:File){await act('Saving original file',async()=>{
    const extension=file.name.split('.').at(-1)?.toLowerCase();const audio=['wav','mp3','m4a'].includes(extension || '');
    let assetId:string;
    if(audio){
      const ownerSongId=songId;
      const uploaded=await uploadAudioSource(ownerSongId,file);
      onSourceCatalogChanged(ownerSongId);
      if(!mounted||songId!==ownerSongId)return;
      audioPending=uploaded.asset;audioStart=0;audioEnd=audioPending.sampleCount/audioPending.decodeSampleRateHz;
      notice='Original audio saved. Choose its reference range, then save it.';return;
    }
    else {const type=extension==='abc'?'text/x-abc':extension==='mid'||extension==='midi'?'audio/midi':extension==='pdf'?'application/pdf':file.type;assetId=(await uploadAsset(songId,'music_reference',new Blob([file],{type}),file.name,{})).asset.id;}
    const kind=audio?'audio':extension==='abc'?'abc':extension==='mid'||extension==='midi'?'midi':'score';
    await addMusicReference(songId,{kind,assetId,intendedRole:referenceRole});notice='Original file saved. Review its musical findings before approving the plan.';
  });}
  async function chooseSavedAudio(){if(audioPending)return;await act('Loading saved audio',async()=>{const owner=songId;const result=await getAudioWorkbench(owner);if(!mounted||songId!==owner)return;savedAudio=result;savedAudioSong=owner;savedAudioId='';savedRegionId='';notice=result.assets.some(item=>item.role==='source')?'Choose an original recording or a saved selection.':'No saved original recordings are available for this picker. Add a recording above.';});}
  function selectSavedAudio(){if(audioPending||actionBusy||savedAudioSong!==songId)return;const selected=savedAudio?.assets.find(item=>item.role==='source'&&item.asset.id.toLowerCase()===savedAudioId.toLowerCase());if(!selected)return;audioPending=selected;audioStart=0;audioEnd=selected.sampleCount/selected.decodeSampleRateHz;audioObservations='';savedRegionId='';}
  function selectSavedRegion(){if(!audioPending||actionBusy)return;const region=savedAudio?.regions.find(item=>item.id===savedRegionId&&item.sourceAssetId.toLowerCase()===audioPending!.asset.id.toLowerCase());if(!region){audioStart=0;audioEnd=audioPending.sampleCount/audioPending.decodeSampleRateHz;return;}if(region.sampleRateHz!==audioPending.decodeSampleRateHz){error='The saved selection has different source timing. Choose a current selection.';return;}audioStart=region.startSample/region.sampleRateHz;audioEnd=region.endSample/region.sampleRateHz;}
  async function saveAudioReference(){await act('Saving audio reference range',async()=>{if(!audioPending)return;const owner=songId,selected=audioPending;await addMusicReference(owner,{kind:'audio',assetId:selected.asset.id,intendedRole:referenceRole,startSample:Math.round(audioStart*selected.decodeSampleRateHz),endSample:Math.round(audioEnd*selected.decodeSampleRateHz),observations:audioObservations});if(!mounted||songId!==owner||audioPending!==selected)return;audioPending=null;notice='This reference range is pinned to the original audio.';});}
  async function referenceAction(r:MusicReference,analyze:boolean){if(analyze&&referenceNotesDirty)return;await act(analyze?'Analyzing reference':'Confirming reference',async()=>{const owner=songId;const result=analyze?await analyzeMusicReference(owner,r):await reviewMusicReference(owner,r,undefined,referenceObservations[r.id]);if(!mounted||songId!==owner)return;if(result.plan)onSaved(result.plan);notice=analyze?'Findings saved for review.':'Reference reviewed. Approve the updated plan before composing.';});}
  async function prepare(){if(initialPlanPending||referenceNotesDirty||audioPending||referenceText.trim()||!brief.trim()||(unfinishedPlanning&&(!planningRecoveryAcknowledged||!editedPlanningInputs)))return;await act('Planning your Song',async()=>{const result=await prepareMusicalPlan(songId,{baseRevisionId:plan.currentRevision.id,brief,style:style||brief,writeOriginalLyrics:writeLyrics});onSaved(result.plan);writeLyricsEdited=false;planningRecoveryAcknowledged=false;submissionKey=crypto.randomUUID();notice='Your musical plan is saved. Review it before composing.';});}
  async function continueSavedPlanning(){if(!planningHistoryState||!unfinishedPlanning||!planningRecoveryAcknowledged||initialPlanPending||active||observingPlanning)return;const requestMessageId=planningHistoryState.requestMessageId;await act('Continuing saved planning',async()=>{const result=await recoverMusicalPlan(songId,{baseRevisionId:plan.currentRevision.id,recoverRequestId:requestMessageId,acknowledgeUnfinishedPlanning:true});onSaved(result.plan);writeLyricsEdited=false;planningRecoveryAcknowledged=false;submissionKey=crypto.randomUUID();notice=result.planningDisposition==='partial_draft'?'Your saved choices are restored as a reversible draft. Timing and the remaining decisions are still open.':planningHistoryState?.candidateAvailable?'The saved plan candidate was recovered. Review it before composing.':'Planning resumed from the saved brief and references. Review the plan before composing.';});}
  async function saveChanges(){
    if(actionBusy||active||openChoiceResolutionDirty||!draft||!brief.trim()||!style.trim())return;
    const owner=songId,baseRevisionId=plan.currentRevision.id;
    await act('Saving plan changes',async()=>{
      const document=structuredClone(plan.currentRevision.document);
      document.musicalPlan={...structuredClone(draft!),...(briefEdited?{brief}:{}),...(styleEdited?{style}:{})};
      const result=await appendSongPlanRevision(owner,{baseRevisionId,document,origin:'user_edit',summary:'Reviewed musical plan changes'});
      if(!mounted||songId!==owner||plan.currentRevision.id!==baseRevisionId)return;
      onSaved(result.plan);notice='Changes saved. This plan needs approval again.';
    });
  }
  async function approve(){await act('Approving plan',async()=>{if(!review)return;await approvePlan(songId,review);notice=draft?.deferredLyrics?.length?'Musical plan approved with lyrics explicitly left unwritten.':'Plan approved. You can now compose the full arrangement.';});}
  async function continueReviewed(){await act('Continuing saved composition',async()=>{const source=continuationSources.find(run=>run.id===continuationSourceId);if(!review?.review||!source||!continuationAvailable)throw new Error('Choose a saved complete composition and approve the current plan first.');await continueReviewedComposition(songId,review,source,submissionKey);submissionKey=crypto.randomUUID();notice='Saved sections carried into a separate continuation. The original composition remains in its history.';});}
  async function continueHeldDraft(){await act('Starting from held draft',async()=>{const source=heldDraftSources.find(run=>run.id===heldDraftSourceId);if(!review?.review||!source||!continuationAvailable||!source.stateSha256)throw new Error('Choose a complete held draft, review its saved state, and approve the current plan first.');await continueHeldCompositionDraft(songId,review,source,submissionKey);submissionKey=crypto.randomUUID();notice='A separate run started from this held draft. Its previous negative review stays in history, and this run needs a fresh review against the approved plan.';});}
  async function compose(){await act('Starting composition',async()=>{if(!review?.review||completedProposalMissing)return;await composePlan(songId,review,submissionKey);submissionKey=crypto.randomUUID();notice='Composing your approved arrangement. Finished sections are saved as it works.';});}
  function describeMusicalChange(change:Extract<import('$lib/control-api').CoproducerOperation,{type:'edit_rational_composition'}>['changes'][number]){
    const score=pending?.beforeDocument.composition;
    const event=score?.schemaVersion===3?score.events.find(item=>item.id===change.eventId):null;
    const pitch=(midi:number)=>`${['C','C♯','D','E♭','E','F','F♯','G','A♭','A','B♭','B'][midi%12]}${Math.floor(midi/12)-1}`;
    const time=(value:{n:number;d:number})=>value.d===1?String(value.n):`${value.n}/${value.d}`;
    const changes:string[]=[];
    if(change.midi!=null)changes.push(`${event?.midi!=null?pitch(event.midi):'Note'} → ${pitch(change.midi)}`);
    if(change.pitchesMidi!=null)changes.push(`Chord → ${change.pitchesMidi.map(pitch).join(' / ')}`);
    if(change.startBeat!=null)changes.push(`start → beat ${time(change.startBeat)}`);
    if(change.durationBeats!=null)changes.push(`length → ${time(change.durationBeats)} beats`);
    if(change.velocity!=null)changes.push(`strength → ${change.velocity}`);
    return `${event?`Beat ${time(event.startBeat)}`:'Selected event'}: ${changes.join(' · ')}`;
  }
  async function saveCompositionProtection(request:{expectedRevisionId:string;constraint:import('$lib/control-api').CompositionConstraint}){
    await correctionAction('Saving musical protection',async()=>{
      if(planDirty||compositionDirty||pending||request.expectedRevisionId!==plan.currentRevision.id)throw new Error('Save your edits and review any pending suggestion before changing protection.');
      const document=structuredClone(plan.currentRevision.document),constraint=request.constraint;
      document.compositionConstraints=[...(document.compositionConstraints||[]).filter(item=>item.occurrenceId!==constraint.occurrenceId||item.partId!==constraint.partId),constraint];
      const result=await appendSongPlanRevision(songId,{baseRevisionId:request.expectedRevisionId,document,origin:'user_edit',summary:'Changed musical preservation rule'});
      onSaved(result.plan);onRefresh();notice='Musical protection saved. The notes remain unchanged.';
    });
  }
  async function proposeComposition(request:import('$lib/control-api').RationalSelection&{expectedRevisionId:string;allowedChanges:string[];message:string}){
    await correctionAction('Preparing musical suggestion',async()=>{
      if(planDirty||compositionDirty||pending||request.expectedRevisionId!==plan.currentRevision.id)throw new Error('Save your current edits and review the pending suggestion first.');
      const result=await createCoproducerProposal(songId,{baseRevisionId:request.expectedRevisionId,message:request.message,mode:'conversation',context:{kind:'song',id:songId,rationalSelection:{occurrenceId:request.occurrenceId,partId:request.partId,allowedChanges:request.allowedChanges,alternatives:request.alternatives,...(request.voiceId?{voiceId:request.voiceId,startBeat:request.startBeat,endBeat:request.endBeat}:{})}}});
      notice=result.proposal?.operations.length?'Your musical suggestion is saved for comparison.':result.messages.filter(item=>item.role==='assistant').at(-1)?.content||'The composer needs more direction; the score is unchanged.';
      onRefresh();
    });
  }
  async function savePerformers(request:{expectedRevisionId:string;partId:string;profileId:string;profileSha256:string}){
    if(citationRepairWorking||busy||preparingInitialPlan||hasUnsavedChanges)throw new Error('Save current edits before assigning instruments.');
    const owner=songId;busy='Saving instruments';error='';notice='';
    try{
      if(request.expectedRevisionId!==plan.currentRevision.id)throw new Error('The Song changed. Reopen its current instruments before saving.');
      const result=await assignSongPerformer(owner,{revisionId:request.expectedRevisionId,partId:request.partId,profileId:request.profileId,profileSha256:request.profileSha256});
      if(!mounted||songId!==owner||plan.currentRevision.id!==request.expectedRevisionId)return;
      onSaved(result.plan);onRefresh();
    }finally{busy='';}
  }
  async function saveComposition(request:{expectedRevisionId:string;baseCompositionSha256:string;composition:import('$lib/composition-v3').CompositionV3}){
    await correctionAction('Saving composition',async()=>{
    if(request.expectedRevisionId!==plan.currentRevision.id)throw new Error('The Song changed. Reopen the current composition before saving.');
    const source=plan.currentRevision.document.composition;
    if(source?.schemaVersion!==3||await sha256HexV3(source)!==request.baseCompositionSha256)throw new Error('The musical source changed. Reopen it before saving.');
    const document={...structuredClone(plan.currentRevision.document),composition:request.composition};
    const result=await appendSongPlanRevision(songId,{baseRevisionId:request.expectedRevisionId,document,origin:'user_edit',summary:'Edited reviewed composition'});onSaved(result.plan);onRefresh();
    });
  }
  async function undoComposition(request:{expectedRevisionId:string}){
    await correctionAction('Restoring composition',async()=>{
    if(request.expectedRevisionId!==plan.currentRevision.id||!plan.undoTarget)throw new Error('There is no current edit to undo.');
    const target=plan.undoTarget;
    const result=await appendSongPlanRevision(songId,{baseRevisionId:request.expectedRevisionId,document:target.document,origin:'restore',restoreFromRevisionId:target.id,summary:'Undo composition edit'});onSaved(result.plan);onRefresh();
    });
  }
  async function keepAlternative(slot:'A'|'B'|'C'){
    await act('Keeping musical alternative',async()=>{
      if(!pending||!alternativeSet||planDirty||planDetailsDirty||compositionDirty)throw new Error('Review the current saved alternative set before applying it.');
      const proposal=pending,revisionId=plan.currentRevision.id;
      const result=await applyAlternativeWithRecovery({proposal,slot,apply:()=>applyCoproducerProposal(proposal.id,revisionId,slot),readPlan:()=>getSongPlan(songId),readHistory:()=>getCoproducerHistory(songId)});onSaved(result.plan);onRefresh();notice=`Alternative ${slot} is now your current music. The original and all siblings remain in saved history.${result.recovered?' Its saved result was recovered without applying it again.':''}`;
    });
  }
  async function keep(){await act('Keeping composition',async()=>{if(!pending)return;const isScoped=!!rationalEdit;const result=await applyCoproducerProposal(pending.id,plan.currentRevision.id);onSaved(result.plan);onAlternativeApplied?.(result.proposal,result.plan);onRefresh();notice=alternativeEdit?'Your edited alternative is saved alongside its earlier version. Audition it when ready.':isScoped?'Musical suggestion applied. Other parts and sections are preserved.':'The complete composition is saved as your current music.';});}
  async function dismiss(){await act('Dismissing composition',async()=>{if(!pending)return;await dismissCoproducerProposal(pending.id);onRefresh();notice='Composition suggestion dismissed; its run remains saved.';});}
  function refreshPendingWork(){
    if(!isPollingVisible()||refreshing)return;
    planningClock=Date.now();
    if(active||initialPlanPending)void refresh();
    else if(shouldObservePlanning(planningClock,observedPlanning,busy,songId,planningSubmission,editedPlanningInputs,planDirty||planDetailsDirty||compositionDirty||compositionRequestDirty,planningObservationStoppedId))void refresh();
  }
  function refreshVisibleRecovery(){
    if(!isPollingVisible()||refreshing)return;
    planningClock=Date.now();
    if(active||initialPlanPending||completedProposalMissing)void refresh();
    else if(shouldObservePlanning(planningClock,observedPlanning,busy,songId,planningSubmission,editedPlanningInputs,planDirty||planDetailsDirty||compositionDirty||compositionRequestDirty,planningObservationStoppedId))void refresh();
  }
  onMount(()=>{mounted=true;void refresh();const timer=setInterval(refreshPendingWork,5000);const stopVisibility=watchPollingVisibility(refreshVisibleRecovery,()=>{});window.addEventListener('focus',refreshVisibleRecovery);return()=>{mounted=false;diagnosticsReadEpoch++;diagnosticsController?.abort();clearInterval(timer);stopVisibility();window.removeEventListener('focus',refreshVisibleRecovery);};});
</script>

<section class="reviewed-plan" class:compact aria-label="Song progress and next steps">
  {#if composerPaused}<p role="status">Composer inference is paused. Saved scores, auditions, local edits, and reviewing existing suggestions remain available.</p>{/if}
  <header><div><h2>{compact ? 'Your song' : scoreFocused ? 'Saved composition and source references' : 'Plan your Song'}</h2>{#if !compact}<p>Your brief and references become a musical plan you can review before composing.</p>{/if}</div><button onclick={()=>void refresh()} disabled={actionBusy}>Check progress</button></header>
  {#if scoreFocused && !plan.currentRevision.document.composition}<p>No written composition is saved yet. Review your song plan, then choose Write the song.</p>{/if}
  {#if completedProposalMissing}<p role="status">Your composition finished, but its review hasn’t loaded yet. Check progress to open it.</p>{/if}
  {#if engineeringFixture || review?.engineeringFixture}<p>This is an engineering test Song. Approvals here are recorded as test decisions.</p>{/if}
  {#if observingPlanning && !actionBusy}
    <section aria-label="Planning status observation"><p role="status">{observedPlanning?.status==='candidate_received'?'A planner response is saved. Checking its final status…':'Checking the saved planning request…'}</p><button onclick={()=>planningObservationStoppedId=observedPlanning?.requestMessageId||''}>Review recovery options</button></section>
  {/if}
  {#if initialPlanPending}<p role="status" aria-live="polite">Developing your musical choices…</p>
  {:else if unfinishedPlanning && planningHistoryState}
    <section class="planning-recovery" aria-label="Continue saved planning">
      <h3>{planningHistoryState.status==='failed'?'Planning stopped · candidate saved':planningHistoryState.candidateAvailable?'Plan candidate saved':'Saved planning request'}</h3>
      {#if planningHistoryState.candidateAvailable}<p>{planningHistoryState.status==='failed'?'This attempt stopped. Its response remains available for review and recovery.':'The saved response is available for review and recovery.'}</p>{:else}<p>Continuing checks for a retained plan candidate first. If none is available, it starts a new attempt from the saved request and may supersede work still running in another window.</p>{/if}
      {#if planningHistoryState.failureText}<p>The last attempt stopped: {planningHistoryState.failureText}</p>{/if}
      <p>The saved brief and planning choices are restored below. Continuing uses the original request and its saved references.</p>
      {#if planningHistoryState.referenceIds.length}<p>References in that request: {planningHistoryState.referenceIds.map(planningReferenceLabel).join(', ')}</p>{/if}
      <label class="check"><input type="checkbox" bind:checked={planningRecoveryAcknowledged} disabled={actionBusy||active}/>I reviewed this saved request and want to continue it.</label>
      <button disabled={actionBusy||active||observingPlanning||!planningRecoveryAcknowledged} onclick={()=>void continueSavedPlanning()}>Continue saved planning</button>
      <p>To make a different plan, edit the brief or style below, then use Make a complete plan after checking the acknowledgment.</p>
    </section>
  {:else if planningHistoryState?.status==='failed'}<p role="status">The last planning attempt stopped: {planningHistoryState.failureText || 'No further failure detail was saved.'} Your saved brief and choices are restored; revise them or try again when ready.</p>{/if}
  <details class="song-options" bind:open={songOptionsOpen}><summary>Song direction &amp; sources{needsReferenceReview ? ' · needs your review' : ''}</summary>
  <div class="brief-grid">
    <label>Your brief<textarea bind:value={brief} oninput={()=>briefEdited=true} rows="3" placeholder="The complete song you want to build" disabled={actionBusy}></textarea></label>
    <label>Style or influences<input bind:value={style} oninput={()=>styleEdited=true} placeholder="Any style, genre, or combination" disabled={actionBusy}/></label>
  </div>
  <label class="check"><input type="checkbox" bind:checked={writeLyrics} onchange={()=>writeLyricsEdited=true} disabled={actionBusy}/>Write an original lyric draft for me to review</label>
  <details bind:open={referencesOpen} bind:this={sourceReferencesElement}><summary>Lyrics and musical references ({references.length})</summary>
    <div class="reference-entry"><label>Text type<select bind:value={referenceKind} disabled={actionBusy}><option value="lyrics">Supplied lyrics</option><option value="notes">Reference notes</option><option value="abc">ABC source reference</option></select></label><label>Use this reference for<input bind:value={referenceRole} placeholder="Groove, harmony, phrasing, exact notes…" disabled={actionBusy}/></label><label>{referenceKind==='abc'?'Original ABC source':'Original text'}<textarea bind:value={referenceText} rows="3" disabled={actionBusy}></textarea></label><button onclick={()=>void addText()} disabled={actionBusy||!referenceText.trim()}>Save original source</button><label>Audio, MIDI, ABC, score, or tab<input type="file" accept=".wav,.mp3,.m4a,.mid,.midi,.abc,.pdf,.png,.jpg,.jpeg,.webp" disabled={actionBusy||!!audioPending} onchange={e=>{const file=e.currentTarget.files?.[0];if(file)void addFile(file);e.currentTarget.value='';}}/></label></div>
    <button disabled={actionBusy||!!audioPending} onclick={()=>void chooseSavedAudio()}>Choose saved audio</button>
    {#if savedAudio&&savedAudioSong===songId}<label>Saved recording<select bind:value={savedAudioId} disabled={actionBusy||!!audioPending} onchange={selectSavedAudio}><option value="">Choose an original recording</option>{#each savedAudio.assets.filter(source=>source.role==='source') as source}<option value={source.asset.id}>{source.fileName||'Saved recording'} · {(source.sampleCount/source.decodeSampleRateHz).toFixed(2)} seconds</option>{/each}</select></label>{/if}
    {#if audioPending}<article class="reference"><strong>{audioPending.fileName}</strong><p>Select the passage this plan should use. These bounds are saved independently of later audio edits.</p>{#if savedAudio&&savedAudioSong===songId&&savedAudio.regions.some(region=>region.sourceAssetId.toLowerCase()===audioPending?.asset.id.toLowerCase())}<label>Saved passage<select bind:value={savedRegionId} disabled={actionBusy} onchange={selectSavedRegion}><option value="">Entire recording</option>{#each savedAudio.regions.filter(region=>region.sourceAssetId.toLowerCase()===audioPending?.asset.id.toLowerCase()) as region}<option value={region.id}>{region.label||'Saved passage'} · {(region.startSample/region.sampleRateHz).toFixed(2)}–{(region.endSample/region.sampleRateHz).toFixed(2)} seconds</option>{/each}</select></label>{/if}<label>Start in seconds<input type="number" min="0" step="0.001" bind:value={audioStart} disabled={actionBusy}/></label><label>End in seconds<input type="number" min="0" step="0.001" bind:value={audioEnd} disabled={actionBusy}/></label><label>Your musical observations<textarea bind:value={audioObservations} disabled={actionBusy}></textarea></label><button disabled={actionBusy||audioEnd<=audioStart} onclick={()=>void saveAudioReference()}>Save selected audio reference</button><button disabled={actionBusy} onclick={()=>{audioPending=null;audioObservations='';notice='Reference selection discarded. The original recording remains saved in this Song’s audio sources.';}}>Discard reference selection</button></article>{/if}
    {#each references as r(r.id)}<article class="reference" data-reference-id={r.id}><strong>{r.kind} · {r.intendedRole}</strong><span>{r.reviewState==='confirmed'?'Reviewed':'Needs review'}</span>{#if r.importFailure}<p role="alert">Original saved. Import needs attention: {r.importFailure.message}</p>{/if}{#if r.text}<pre>{r.text}</pre>{/if}{#if r.startSample!==undefined}<p>Selected audio: {(r.startSample/(r.sampleRateHz || 1)).toFixed(2)}–{((r.endSample || 0)/(r.sampleRateHz || 1)).toFixed(2)} seconds, pinned to the original file.</p>{/if}{#if r.assetId}<a href={`/control/v1/assets/${r.assetId}/content`} target="_blank" rel="noreferrer">Open original</a>{/if}{#if r.kind==='audio'}<AudioListening {songId} baseRevisionId={plan.currentRevision.id} reference={r} bind:working={listeningWorkingByReference[r.id]} disabled={citationRepairWorking||!!busy||preparingInitialPlan||performerWorking||productionWorking||protectionWorking||transcriptionWorking||transcriptionDirty||otherUnsavedChanges||active||references.some(other=>other.id!==r.id&&listeningWorkingByReference[other.id])} onSaved={async result=>{if(result.plan)onSaved(result.plan);await refresh();}}/>{/if}{#if r.analysis || r.symbolic || r.audioObservationSet}<details open={r.audioObservationSet?.execution?.origin==='app_native_attempt'}><summary>Review musical findings</summary><ReferenceFindings reference={r} disabled={actionBusy||referenceNotesDirty} onConfirm={events=>act("Saving reviewed score",async()=>{if(referenceNotesDirty)throw new Error('Save or discard your source notes before replacing reviewed findings.');const result=await reviewMusicReference(songId,r,events);if(result.plan)onSaved(result.plan);})}/></details>{/if}<div>{#if !r.transcription&&(r.kind==='audio'||r.kind==='score')}<button disabled={actionBusy||referenceNotesDirty} onclick={()=>void referenceAction(r,true)}>Analyze musical guidance</button>{/if}{#if !r.transcription&&['audio','score'].includes(r.kind)}<label>Your musical observations<textarea bind:value={referenceObservations[r.id]} placeholder="Describe what this source should guide" disabled={actionBusy}></textarea></label>{#if referenceObservations[r.id]!==undefined&&referenceObservations[r.id]!== (r.observations||'')}<p>Save or discard these source notes before listening or replacing findings.</p><button disabled={actionBusy} onclick={()=>referenceObservations[r.id]=r.observations||''}>Discard unsaved source notes</button>{/if}{/if}{#if !r.transcription&&!r.importFailure&&(r.reviewState!=='confirmed'||(referenceObservations[r.id]!==undefined&&referenceObservations[r.id]!== (r.observations||'')))&&(!['audio','score'].includes(r.kind)||r.analysis||r.audioObservationSet||referenceObservations[r.id]?.trim())}<button disabled={actionBusy} onclick={()=>void referenceAction(r,false)}>{r.reviewState==='confirmed'?'Save corrected guidance':r.kind==='score'?'Use reviewed findings as guidance':'Confirm this reference'}</button>{/if}</div>{#if r.kind==='audio'||r.transcription}<AudioTranscription {songId} baseRevisionId={plan.currentRevision.id} reference={r} bind:working={transcriptionWorkingByReference[r.id]} bind:hasUnsavedChanges={transcriptionDirtyByReference[r.id]} disabled={citationRepairWorking||!!busy||preparingInitialPlan||performerWorking||productionWorking||protectionWorking||listeningWorking||otherUnsavedChanges||references.some(other=>other.id!==r.id&&(transcriptionWorkingByReference[other.id]||transcriptionDirtyByReference[other.id]))} onSaved={async result=>{if(result.plan)onSaved(result.plan);await refresh();}}/>{/if}</article>{/each}
  </details>
  <button disabled={composerPaused||actionBusy||referenceNotesDirty||!!audioPending||!!referenceText.trim()||!brief.trim()||active||(unfinishedPlanning&&(!planningRecoveryAcknowledged||!editedPlanningInputs))} onclick={()=>void prepare()}>{draft?'Update the song plan':'Plan this song'}</button>
  </details>
  {#if draft}
    <section class="plan-review" aria-label="Review complete musical plan"><h3>{review?.review?'Song outline':'Review your song outline'}</h3><p>{draft.durationSeconds.toFixed(1)} seconds · {draft.vocalTreatment}</p>
      <p class="song-outline">{draft.occurrences.map(section=>section.name).join(' → ')}</p>
      <p class="song-parts">{draft.parts.map(part=>part.name).join(' · ')}</p>
      <details class="plan-options" open={!compact}><summary>Edit the song plan</summary>
      <MusicalPlanDetails bind:dirty={planDetailsDirty} musicalPlan={draft} disabled={actionBusy || active} onChange={value=>{draft=value;}}/>
      <label>Ending<input bind:value={draft.ending.intent}/></label>
      {#each draft.lyrics as lyric}<details open><summary>{lyric.origin==='supplied'?'Your exact lyrics':'Requested lyric draft'}</summary><pre>{lyric.text}</pre>{#each lyric.placements as placement}<p>{draft.occurrences.find(o=>o.id===placement.occurrenceId)?.name}: {lyric.text.slice(placement.textStart,placement.textEnd)}</p>{/each}</details>{/each}
      {#each draft.referenceUses as use}<article><label>Reference role<input bind:value={use.role}/></label><label class="check"><input type="checkbox" bind:checked={use.exact}/>Use exact reviewed musical material</label>{#if use.exact&&references.find(r=>r.id===use.referenceId)?.kind!=='lyrics'}{#each use.placements || [] as placement}<div class="parts"><label>Destination section<select bind:value={placement.occurrenceId}>{#each draft.occurrences as o}<option value={o.id}>{o.name}</option>{/each}</select></label><label>Destination part<select bind:value={placement.partId}>{#each draft.parts as p}<option value={p.id}>{p.name}</option>{/each}</select></label><label>Destination beat numerator<input type="number" bind:value={placement.startBeat.n}/></label><label>Destination beat denominator<input type="number" bind:value={placement.startBeat.d}/></label><label>Source start numerator<input type="number" bind:value={placement.sourceStartBeat.n}/></label><label>Source start denominator<input type="number" bind:value={placement.sourceStartBeat.d}/></label><label>Source end numerator<input type="number" bind:value={placement.sourceEndBeat.n}/></label><label>Source end denominator<input type="number" bind:value={placement.sourceEndBeat.d}/></label></div>{/each}<button onclick={()=>{use.placements=[...(use.placements || []),{occurrenceId:draft!.occurrences[0].id,partId:draft!.parts[0].id,startBeat:{...draft!.occurrences[0].startBeat},sourceStartBeat:{n:0,d:1},sourceEndBeat:{n:1,d:1}}];draft={...draft!};}}>Add exact source placement</button>{/if}</article>{/each}
      {#each draft.protectedMaterial as lock}<p>Preserve: {lock.description}</p>{/each}
      </details>
      {#if draft.openChoices.length}<h4>Open decisions</h4>
        {#if !canResolveOpenChoice}<p>Reopen the saved plan to check its owner direction, or replace the generated summary with your exact brief and style and save plan changes before recording a resolution. Do not copy the model summary as your own direction.</p>{/if}
        <ul>{#each draft.openChoices as choice,index}<li><p>{choice}</p>
          <label>Your resolution<textarea bind:value={choiceResolutions[index]} rows="2" disabled={actionBusy||active||!canResolveOpenChoice} placeholder="State your decision for this question"></textarea></label>
          <button disabled={actionBusy||active||!canResolveOpenChoice||!choiceResolutions[index]?.trim()} onclick={()=>resolveOpenChoice(index,choiceResolutions[index]||'')}>Resolve this choice</button>
          <button disabled={actionBusy||active||!canResolveOpenChoice} onclick={()=>resolveOpenChoice(index,tentativeProducerResolution)}>Use tentative producer choices for audition</button>
          {#if draft.parts.some(part=>part.kind==='vocal')}<label class="check"><input type="checkbox" checked={!!draft.deferredLyrics?.some(item=>item.choice===choice)} disabled={actionBusy||active} onchange={event=>deferLyricChoice(choice,event.currentTarget.checked)}/>This is a lyric decision. Leave it unwritten while composing the music.</label>{/if}
        </li>{/each}</ul><p>Resolve or clear any resolution text before saving. Your resolution is added to your brief and only that question is removed when you save plan changes. The original question stays in saved history. Deferred lyrics stay visible and are not written or marked complete.</p>{/if}
      {#if hasAdvisorySourceEstimates}<p>Plan approval lets these source estimates guide a reversible audition. It does not confirm their acoustic accuracy or exact notes. Your corrections remain authoritative.</p>{/if}
      <div class="actions">{#if !compact||planDirty||planDetailsDirty}<button disabled={actionBusy||active||!planDirty||planDetailsDirty||openChoiceResolutionDirty||!brief.trim()||!style.trim()} onclick={()=>void saveChanges()}>Save plan changes</button>{/if}{#if !compact||!review?.review}<button disabled={!loaded||actionBusy||active||planDirty||planDetailsDirty||!!blockingChoices.length||needsReferenceReview} onclick={()=>void approve()}>{review?.review?'Plan approved':hasAdvisorySourceEstimates?'Approve plan and advisory source use':'Approve this plan'}</button>{/if}{#if !compact||(review?.review&&!latest&&!pending)}<button disabled={composerPaused||!loaded||actionBusy||active||!!pending||completedProposalMissing||planDirty||planDetailsDirty||!review?.review} onclick={()=>void compose()}>Write the song</button>{/if}</div>
      {#if compact&&review?.review&&latest}<details><summary>Start another composition</summary><p>This asks the composer for another arrangement of the approved plan. Existing saved work stays available.</p><button disabled={composerPaused||!loaded||actionBusy||active||!!pending||completedProposalMissing||planDirty||planDetailsDirty||!review?.review} onclick={()=>void compose()}>Compose another arrangement</button></details>{/if}
      {#if continuationAvailable&&(continuationSources.length||heldDraftSources.length)}<details open={!compact}><summary>Use an earlier composition</summary>
      {#if continuationAvailable&&continuationSources.length}<label>Continue a completed composition<select bind:value={continuationSourceId}><option value="">Choose completed source</option>{#each continuationSources as source}<option value={source.id}>{source.state.planDocument.musicalPlan.style} · {source.state.units.length} sections · {source.createdAt?new Date(source.createdAt).toLocaleString():'Saved composition'}</option>{/each}</select></label><p>Carry its existing notes into a separately reviewed plan. The section structure, musical maps, lyrics, and references must match.</p><button disabled={composerPaused||!loaded||actionBusy||active||!!pending||planDirty||!review?.review||!continuationSourceId} onclick={()=>void continueReviewed()}>Continue with reviewed plan</button>{/if}
      {#if continuationAvailable&&heldDraftSources.length}<label>Start from a complete held draft<select bind:value={heldDraftSourceId}><option value="">Choose held draft</option>{#each heldDraftSources as source}<option value={source.id}>{source.state.planDocument.musicalPlan.style} · {source.state.units.length} sections · {source.createdAt?new Date(source.createdAt).toLocaleString():'Saved held draft'}</option>{/each}</select></label><p>This starts a separate run from the complete saved score, including its kept section corrections. The earlier assessment remains tied to the score it actually reviewed. The notes stay unchanged; a fresh assessment against this approved plan is required before the new run can be applied.</p><button disabled={composerPaused||!loaded||actionBusy||active||!!pending||planDirty||!review?.review||!heldDraftSourceId} onclick={()=>void continueHeldDraft()}>Continue from this draft</button>{/if}
      </details>{/if}
    </section>
  {/if}
  {#if plan.currentRevision.document.musicalPlan}<details open={!compact||productionNeedsAttention||productionWorking}><summary>Sound &amp; production{productionNeedsAttention ? ' · needs your attention' : ''}</summary><ProductionChoices bind:needsAttention={productionNeedsAttention} {songId} {plan} {references} inferenceEnabled={loaded&&!composerPaused} bind:working={productionWorking} disabled={citationRepairWorking||!!busy||preparingInitialPlan||performerWorking||protectionWorking||listeningWorking||transcriptionWorking||transcriptionDirty||active||hasUnsavedChanges||planDirty||planDetailsDirty||compositionDirty} onSaved={next=>{onSaved(next);onRefresh();}}/></details>{/if}
  {#if latest}<section class="composition-progress" aria-label="Composition progress"><h3>{latest.status==='completed'?'Written draft ready':heldEditsAwaitingAssessment&&!active?'Ready for review':latest.status==='review_required'?'Needs your input':latest.status==='cancelled'?'Composition stopped':latest.status==='stale'?'Your plan changed':correctingSection?'Updating a section':latest.state.units.length===latest.state.planDocument.musicalPlan.occurrences.length?'Reviewing your song':'Writing your song'}</h3><p>{latest.state.units.length} of {latest.state.planDocument.musicalPlan.occurrences.length} sections saved</p>
    {#if latest.state.failure&&latest.status!=='completed'&&!active&&!historicalAssessmentFailure}
      <p role="alert">This step needs attention. Your music is saved. Open the options below to continue.</p>
    {/if}
    {#if latest.status!=='completed'||citationRecoveryRun||pendingSectionCorrection}<details class="saved-work-options" open={!compact||active}><summary>{active?'Current progress':latest.status==='review_required'?'Review what’s needed':'Continue saved work'}</summary>{#if active}<button onclick={()=>void act('Stopping composition',async()=>{await cancelComposition(songId,latest);})} disabled={actionBusy}>Stop and keep saved work</button>{:else if latest.state.assessmentReceiptRecovery}<p>The review finished. Use its saved result without requesting another review.</p><button disabled={!canUseSavedReview} onclick={()=>void useSavedReview()}>Use saved review</button>{:else if latest.state.savedResponseRecovery}<p>The response for this section is saved. Recover it without making a new composer request.</p><button disabled={actionBusy||pendingSectionCorrection||planDirty||review?.baseRevisionId!==plan.currentRevision.id||!canRecoverSavedCompositionResponse(latest,review)} onclick={()=>void act('Recovering saved response',async()=>{if(!review||planDirty||review.baseRevisionId!==plan.currentRevision.id||pendingSectionCorrection)throw new Error('Refresh the saved response and current plan approval before recovering it.');await recoverSavedCompositionResponse(songId,latest,review);recoveryAcknowledged=false;notice='Recovery accepted. Checking saved progress to confirm the section was recovered.';})}>Recover saved response</button>{:else if heldEditsAwaitingAssessment&&!citationRecoveryRun&&(latest.status==='review_required'||latest.status==='cancelled')}<p>Your kept section edits are saved. The findings below describe the earlier score. Finish your edits before assessing the full arrangement once.</p><label class="check"><input type="checkbox" bind:checked={recoveryAcknowledged}/>I have finished these edits and want the full arrangement assessed.</label><button disabled={composerPaused||actionBusy||pendingSectionCorrection||!recoveryAcknowledged||!review?.review||planDirty} onclick={()=>void act('Assessing edited arrangement',async()=>{if(!review?.review)throw new Error('Approve the current plan before assessing its saved music.');recoveryAcknowledged=false;await reviewSavedArrangement(songId,latest,review);})}>Assess edited arrangement</button>{:else if !citationRecoveryRun&&(latest.status==='review_required'||latest.status==='cancelled'||interrupted)}<label class="check"><input type="checkbox" bind:checked={recoveryAcknowledged}/>{#if latest.state.unknownStreamRecovery}I understand the previous request may have completed unseen and want to retry this section once.{:else if latest.state.interruptionRecovery}I understand the previous request may have reached the composer and want to retry this section once.{:else}I have reviewed the saved work and want to continue this composition.{/if}</label><button disabled={composerPaused||actionBusy||pendingSectionCorrection||!recoveryAcknowledged||!review?.review||planDirty} onclick={()=>void act('Resuming saved work',async()=>{const acknowledged=recoveryAcknowledged;recoveryAcknowledged=false;if(latest.state.unknownStreamRecovery&&review)await retryUnknownCompositionSection(songId,latest,review,acknowledged);else await resumeComposition(songId,latest,acknowledged,manualCorrectionReady?true:undefined);})}>{latest.state.unknownStreamRecovery?'Retry this section once':manualCorrectionReady?'Review my section correction':latest.state.manualRecoveryMode?.mode==='manual_only'?'Review saved arrangement':'Continue from saved sections'}</button>{#if latest.state.seedSource?.kind!=='held_complete_draft_continuation'&&latest.state.manualRecoveryMode?.mode==='manual_only'&&!keptSectionCorrections.length}<button disabled={composerPaused||actionBusy||pendingSectionCorrection||!recoveryAcknowledged||!review?.review||planDirty} onclick={()=>void act('Continuing automatic correction',async()=>{recoveryAcknowledged=false;await resumeComposition(songId,latest,true,false);})}>Continue with automatic correction</button>{/if}{/if}
    {#if citationRecoveryRun&&!latest.state.assessmentReceiptRecovery}
      {#key `${songId}:${latest.id}`}<CitationRepairAction {songId} run={latest} baseRevisionId={plan.currentRevision.id.toLowerCase()} reviewId={review?.review?.id||''} bind:working={citationRepairWorking} inferenceEnabled={!composerPaused}
        disabled={!!busy||preparingInitialPlan||performerWorking||transcriptionWorking||transcriptionDirty||productionWorking||protectionWorking||listeningWorking||active||hasUnsavedChanges||pendingSectionCorrection||!review?.review}
        onUpdated={updated=>{if(updated.id===latest?.id)runs=runs.map(run=>run.id===updated.id?updated:run);}} onRefresh={refresh}/>{/key}
    {/if}
    {#if !heldEditsAwaitingAssessment&&!citationRecoveryRun&&!active&&(latest.status==='review_required'||latest.status==='cancelled')&&canReviewSavedArrangement}
      <p>Review the complete saved arrangement against the approved plan.</p>
      <button disabled={composerPaused||actionBusy||!recoveryAcknowledged||!review?.review||planDirty} onclick={()=>void act('Reviewing saved arrangement',async()=>{if(!review?.review)throw new Error('Approve the current plan before reviewing its saved music.');recoveryAcknowledged=false;await reviewSavedArrangement(songId,latest,review);})}>Review this saved arrangement</button>
    {/if}
    {#if !active&&(latest.status==='review_required'||latest.status==='cancelled')&&(pendingSectionCorrection||failedSectionResponses.length)}
      {#if !pendingSectionCorrection&&failedSectionResponses.length>1}<label>Saved composer response<select bind:value={correctionAttemptId} disabled={actionBusy}>{#each failedSectionResponses as attempt,index}<option value={attempt.id}>{latest.state.planDocument.musicalPlan.occurrences.find(item=>attempt.stage===`occurrence:${item.id}`)?.name||'Section'} · response {index+1}{index===failedSectionResponses.length-1?' (latest)':''}</option>{/each}</select></label><p>Choose a saved response to edit. Each original stays in history.</p>{/if}
      <button disabled={actionBusy||!review?.review||planDirty} onclick={()=>void openSectionCorrection(undefined,pendingSectionCorrection?undefined:correctionAttemptId||undefined)}>{pendingSectionCorrection?'Review saved section correction':'Edit failed section'}</button>
    {/if}
    {#if !active&&latest.status==='review_required'&&latest.state.planConformance?.status==='review_required'}
      <details class="musical-feedback" open><summary>Review the musical feedback ({latest.state.planConformance.assessment.requirementAssessments.filter(item=>item.status!=='pass').length})</summary>
      <h4>{assessmentIsHistorical?'Historical assessment of an earlier score':'Approved plan decisions needing correction'}</h4>
      <ul>{#each latest.state.planConformance.assessment.requirementAssessments.filter(item=>item.status!=='pass') as item}<li>{item.reason}</li>{/each}</ul>
      {#each latest.state.planConformance.failedOccurrenceIds as occurrenceId}<button disabled={actionBusy||!review?.review||planDirty||pendingSectionCorrection} onclick={()=>void openSectionCorrection(occurrenceId)}>Edit {latest.state.planDocument.musicalPlan.occurrences.find(item=>item.id===occurrenceId)?.name||'section'}</button>{/each}
    </details>{/if}
    {#if latest.state.factualReviewSource}
      <details open={!compact}><summary>Request another musical review</summary><section aria-label="Review saved arrangement again">
        <h4>Review the saved arrangement again</h4>
        <p>Request one fresh assessment of the same saved notes using their exact event types and timing. Earlier findings stay saved. The new review may still find musical issues.</p>
        {#if correctionCandidate&&!correctionProposal&&!pendingSectionCorrection}
          <p>Close the section editor first. This discards its unsaved edits and leaves your saved music unchanged.</p>
          <button disabled={actionBusy||working||active} onclick={()=>{correctionCandidate=null;correctionStateSha256='';correctionSongId='';}}>Discard unsaved section edit</button>
        {/if}
        <label class="check"><input type="checkbox" bind:checked={factualReviewAcknowledged} disabled={!canRequestFactualReview}/>I want one new review without changing the saved notes.</label>
        <button disabled={!canRequestFactualReview||!factualReviewAcknowledged} onclick={()=>void requestFactualReview()}>Review saved arrangement again</button>
      </section></details>
    {/if}
    </details>{/if}
    {#if savedScoreAvailable && latest.state.compositionSha256 && !pending}
      <button disabled={actionBusy} onclick={()=>void openSavedScore()}>Listen to the written draft</button>
      {#if heldScore}<button onclick={()=>heldScore=null}>Close saved draft</button><h4>Saved draft · not applied</h4><p>Listen to the retained complete score before deciding on corrections. This plays a score sketch, not rendered audio.</p><RationalComposition composition={heldScore.composition} revisionId={heldScore.baseRevisionId} readonly={true} {compact} initialAuditionTarget="full"/>{/if}
    {/if}
    {#if pendingSectionCorrection}<p>Keep or dismiss the saved section correction before continuing.</p>{/if}
    {#if correctionCandidate&&correctionCandidate.runId===latest.id}<FailedCompositionUnit candidate={correctionCandidate} proposal={correctionProposal} availableParts={latest.state.planDocument.musicalPlan.parts} availableMotifs={latest.state.planDocument.musicalPlan.motifs} occurrenceDurationBeats={latest.state.planDocument.musicalPlan.occurrences.find(item=>item.id===correctionCandidate?.source.occurrenceId)?.durationBeats} busy={actionBusy} onPropose={proposeSectionCorrection} onKeep={()=>decideSectionCorrection(true)} onDismiss={()=>decideSectionCorrection(false)}/>{/if}
  </section>{/if}
    {#if pending}
      {#if alternativeSet}<RationalAlternativeReview proposal={pending} {songId} currentRevisionId={plan.currentRevision.id} generationBlocked={hasUnsavedChanges||performerBlocked} {onUseCandidateTake} bind:generatedWorking={generatedPreviewWorking} busy={actionBusy} canApply={!planDirty&&!planDetailsDirty&&!compositionDirty} onApply={keepAlternative} onDismiss={dismiss}/>{:else}
      {#if alternativeEdit}<h3>Review this alternative’s written change</h3><p>{pending.summary}</p><div class="actions"><button aria-pressed={comparisonSource==='original'} onclick={()=>comparisonSource='original'}>Original</button><button aria-pressed={comparisonSource==='suggestion'} onclick={()=>comparisonSource='suggestion'}>Suggestion</button></div>{/if}
      {#if rationalEdit}<h3>Review the musical change</h3><p>{pending.summary}</p><div class="actions"><button aria-pressed={comparisonSource==='original'} onclick={()=>comparisonSource='original'}>Original</button><button aria-pressed={comparisonSource==='suggestion'} onclick={()=>comparisonSource='suggestion'}>Suggestion</button></div>{#if rationalEdit.type==='replace_rational_phrase'}<p>Replace {rationalEdit.eventIds.length} events with {rationalEdit.events.length} authored notes, rests and chords in the selected voice.</p>{:else}<ul>{#each rationalEdit.changes as change}<li>{describeMusicalChange(change)}</li>{/each}</ul>{/if}{/if}
      {@const comparedDocument=rationalEdit&&comparisonSource==='original'?pending.beforeDocument:pending.afterDocument}
      {#if alternativeEdit}
        {@const comparedAlternative=selectedReinterpretationDraft(comparisonSource==='original'?pending.beforeDocument:pending.afterDocument,comparisonSource==='original'?alternativeEdit.predecessorSelection:alternativeEdit.successorSelection)}
        {#if comparedAlternative}{#key `${pending.id}:${comparisonSource}`}<RationalComposition composition={comparedAlternative.composition} revisionId={pending.baseRevisionId} readonly={true} {compact} initialOccurrenceId={alternativeEdit.rationalSelection.occurrenceId} initialPartId={alternativeEdit.rationalSelection.partId}/>{/key}{:else}<p role="alert">The exact alternative for this review is unavailable. No other score has been substituted.</p>{/if}
      {:else if comparedDocument.composition?.schemaVersion===3}{#key `${pending.id}:${comparisonSource}`}<RationalComposition composition={comparedDocument.composition} revisionId={pending.baseRevisionId} readonly={true} {compact} initialOccurrenceId={rationalEdit?.occurrenceId||''} initialPartId={rationalEdit?.partId||''}/>{/key}{/if}
      <p>{pending.rationale}</p><p>{alternativeEdit?'Apply saves an edited sibling. The original alternative, active score and recordings stay in place.':rationalEdit?'Only the selected musical changes will be applied.':'Listen to the score sketch and decide whether to keep this arrangement.'}</p><div class="actions"><button disabled={actionBusy||planDirty||planDetailsDirty||compositionDirty||!!alternativeEdit&&!alternativeReviewReady} onclick={()=>void keep()}>{alternativeEdit?'Apply alternative edit':rationalEdit?'Apply musical suggestion':'Keep complete composition'}</button><button disabled={actionBusy} onclick={()=>void dismiss()}>Dismiss suggestion</button></div>
      {/if}
    {/if}
    {#if alternativeHistory.length}<details><summary>Saved musical alternatives ({alternativeHistory.length})</summary><label>Alternative set<select bind:value={archivedAlternativeId}><option value="">Choose saved alternatives</option>{#each alternativeHistory as item}<option value={item.id}>{item.summary} · {item.status}</option>{/each}</select></label>{#if archivedAlternative}<RationalAlternativeReview proposal={archivedAlternative} acceptedSlot={alternativeDecisions[archivedAlternative.id.toLowerCase()]||null} {songId} currentRevisionId={plan.currentRevision.id} generationBlocked={hasUnsavedChanges||performerBlocked} {onUseCandidateTake} bind:generatedWorking={archivedPreviewWorking}/>{/if}</details>{/if}
  {#if busy}<p role="status">{busy}…</p>{/if}{#if notice}<p role="status">{notice}</p>{/if}{#if error}<p role="alert">{error}</p>{/if}
<ReinterpretationDrafts {songId} {plan} {compact} bind:selection={alternativeSelection} chatTargetActive={alternativeChatActive} chatTargetLocked={alternativeChatLocked} onEditInChat={onEditAlternativeInChat} bind:dirty={alternativeDirty} bind:working={alternativeWorking}
  disabled={externalBusy||citationRepairWorking||!!busy||preparingInitialPlan||performerWorking||productionWorking||protectionWorking||listeningWorking||transcriptionWorking||transcriptionDirty||active||otherUnsavedChanges||!!pending||performerBlocked}
  generationDisabled={alternativeGenerationDisabled||composerPaused} onGenerate={onGenerateAlternative}
  onSaved={next=>{onSaved(next);onRefresh();}}/>
{#if plan.currentRevision.document.composition?.schemaVersion===3 && !pending}<details open={!compact||scoreFocused}><summary>Instruments &amp; protected parts</summary><SongProtections {songId} {plan} selectedOccurrenceId={selectedMusicalOccurrence} bind:working={protectionWorking} disabled={citationRepairWorking||!!busy||preparingInitialPlan||performerWorking||productionWorking||listeningWorking||transcriptionWorking||active||hasUnsavedChanges||performerBlocked} {onSaved} {onRefresh}/>{#key songId}<PartPerformances {songId} {plan} bind:working={performerWorking} disabled={actionBusy||active||hasUnsavedChanges||scoreUsesEarlierPlan||performerBlocked} onSave={savePerformers} onApplied={next=>{onSaved(next);onSourceCatalogChanged(next.songId);onRefresh();}}/>{/key}{#if scoreUsesEarlierPlan}<p class="notice">{#if plan.currentRevision.document.composition.provenance.snapshotOrigin === 'staged_plan_from_owner_request'}This written draft belongs to an earlier source Plan. Its original notes and source remain saved; choose the current scope when asking for the next change.{:else}This saved score belongs to the earlier reviewed plan. Review and approve the updated plan before continuing its composition.{/if}</p>{/if}<a href={`/control/v1/songs/${songId}/plan/midi?revisionId=${plan.currentRevision.id}`} download>Download saved composition as MIDI</a></details><RationalComposition compact={compact&&!scoreFocused} initialAuditionTarget="full" composition={plan.currentRevision.document.composition} revisionId={plan.currentRevision.id} readonly={alternativeDirty||alternativeWorking||citationRepairWorking||performerWorking||listeningWorking||productionWorking||protectionWorking||transcriptionWorking} readonlyReason="Saving the current source or production action. Score editing resumes when it finishes." bind:dirty={compositionDirty} bind:requestDirty={compositionRequestDirty} onSave={saveComposition} onUndo={undoComposition} canUndo={!!plan.undoTarget} requestedOccurrenceId={selectedMusicalOccurrence} onPropose={proposeComposition} constraints={plan.currentRevision.document.compositionConstraints||[]} onConstraintChange={saveCompositionProtection} onSelectionChange={onMusicalSelection} proposalDisabled={composerPaused||actionBusy||planDirty||active||!!pending||completedProposalMissing||scoreUsesEarlierPlan}/>{/if}
  {#if latest}
    <SupportDetails label="Support details · composition">
      <h4>Saved assessment diagnostics</h4>
      {#if latest.state.failure&&latest.status!=='completed'&&!active&&!historicalAssessmentFailure}
        <p role="alert">Saved execution failure: {latest.state.failure.code} · {latest.state.failure.message}</p>
        <p>Failure time: {latest.state.failure.at||'Not supplied by the server'}</p>
      {/if}
      {#if latestFailedAssessment&&latest.status!=='completed'&&!active}
        <p>Most recent failed assessment attempt: {latestFailedAssessment.stage} · saved status: {latestFailedAssessment.status}</p>
        <p>Saved provider cause: {latestFailedAssessment.diagnostic?.providerError?.message||'Not supplied in the available saved details. The execution error alone does not establish the provider cause.'}</p>
      {/if}

      <p>Run {latest.id} · saved status: {latest.status}</p>
      <p>Current saved score: {latest.state.compositionSha256||'Not supplied by the server'}</p>
      <p>{assessmentIsHistorical?'Earlier assessed score':'Assessed score'}: {latest.state.planConformance?.compositionSha256||'Not supplied by the server'}</p>
      <p>Saved state: {latest.stateSha256||'Not supplied by the server'}</p>
      {#if assessmentIsHistorical}<p>The retained assessment belongs to an earlier score. It does not assess the current saved notes.</p>{/if}
      {#if historicalAssessmentFailure&&latest.state.failure}
        <p>Historical assessment finding for the earlier score. This is not a new execution failure.</p>
        <p>{latest.state.failure.code} · {latest.state.failure.message}</p>
        <p>Saved finding time: {latest.state.failure.at||'Not supplied by the server'}</p>
      {:else if !latest.state.failure}
        <p>No execution failure was supplied with this saved run.</p>
      {/if}
      <p>These are saved records. Opening these details or reading saved provider details does not start or retry an assessment, change the score, or make a provider request.</p>
      <button disabled={diagnosticsLoading||!latest.stateSha256} onclick={()=>void openSavedProviderDetails()}>Read saved provider details</button>
      {#if diagnosticsLoading}<p role="status">Reading existing provider evidence…</p>{/if}
      {#if diagnosticsError}<p role="alert">{diagnosticsError}</p>{/if}
      {#if diagnosticsRun}<p role="status">Saved provider details were read for this exact run and state. Each attempt identifies its evidence source; unavailable receipt details stay labeled.</p>{/if}
      <h4>Saved attempts</h4>
      {#if !diagnosticAttempts.length}<p>No attempt records were supplied.</p>{/if}
      <ol>
        {#each diagnosticAttempts as attempt}
          <li>
            <p>{attemptScoreContext(attempt.stage,latest.state.compositionSha256)} · {attempt.stage} · {attempt.status}</p>
            <p>Attempt: {attempt.id||'Not supplied'} · Started: {attempt.startedAt||'Not supplied'} · Completed: {attempt.completedAt||'Not supplied'}</p>
            {#if attempt.validationFailed}<p>Saved response validation failed.</p>{/if}
            {#if attempt.error}<p>Saved execution error: {attempt.error.code||'Code not supplied'} · {attempt.error.message||'Message not supplied'} · Time: {attempt.error.at||'Not supplied'}</p>{/if}
            {#if attempt.diagnostic}
              {@const diagnostic=attempt.diagnostic}
              <p>Evidence source: {diagnostic.source==='immutable_receipt'?'Authenticated immutable receipt':'Saved evidence summary'}</p>
              {#if diagnostic.readError}<p>Receipt detail unavailable: {diagnostic.readError}</p>{/if}
              <p>Provider status: {diagnostic.status??'Not supplied'} · Outcome: {diagnostic.outcome??'Not supplied'} · HTTP status: {diagnostic.httpStatus??'Not supplied'}</p>
              <p>Provider error type: {diagnostic.providerError?.type??'Not supplied'} · Code: {diagnostic.providerError?.code??'Not supplied'} · Parameter: {diagnostic.providerError?.param??'Not supplied'}</p>
              <p>Provider error message: {diagnostic.providerError?.message??'Not supplied'}</p>
              {#if diagnostic.transportError}
                <p>Transport error: {diagnostic.transportError.name??'Name not supplied'} · {diagnostic.transportError.code??'Code not supplied'} · Cause name: {diagnostic.transportError.causeName??'Not supplied'} · Cause code: {diagnostic.transportError.causeCode??'Not supplied'}</p>
              {/if}
              <details>
                <summary>Saved provider identifiers and timing</summary>
                <p>Provider request ID: {diagnostic.providerRequestId??'Not supplied'} · Response ID: {diagnostic.responseId??'Not supplied'} · Correlation ID: {diagnostic.correlationId??'Not supplied'}</p>
                <p>Provider started: {diagnostic.startedAt??'Not supplied'} · Dispatched: {diagnostic.dispatchedAt??'Not supplied'} · Completed: {diagnostic.completedAt??'Not supplied'}</p>
                <p>Receipt event: {diagnostic.receiptEventType??'Not supplied'} · Receipt SHA-256: {diagnostic.receiptSha256??'Not supplied'}</p>
                <p>Terminal event: {diagnostic.terminalEventType??'Not supplied'} · Stream events: {diagnostic.streamEventCount??'Not supplied'} · Stream bytes: {diagnostic.streamByteCount??'Not supplied'}</p>
                <p>Partial stream truncated: {diagnostic.partialTruncated===undefined?'Not supplied':diagnostic.partialTruncated?'Yes':'No'} · Stream SHA-256: {diagnostic.streamSha256??'Not supplied'}</p>
              </details>
            {:else}
              <p>Saved provider details were not supplied for this attempt.</p>
            {/if}
          </li>
        {/each}
      </ol>
    </SupportDetails>
  {/if}
</section>

<style>
  .reviewed-plan.compact{margin:0;max-width:none;padding:18px;gap:14px}.compact h2{font-size:20px}.compact h3{font-size:16px}.song-options,.plan-options,.saved-work-options,.musical-feedback{border-top:1px solid var(--line,#363641);padding-top:10px}.song-options[open],.plan-options[open],.saved-work-options[open],.musical-feedback[open]{display:grid;gap:12px}.song-outline{font-weight:600;line-height:1.7}.song-parts{color:var(--text-subtle,#b8bbc5);font-size:13px}.compact summary{padding:7px 0}.compact .plan-review,.compact .composition-progress{border:0;padding:0;background:none}

  .reviewed-plan{background:var(--card-bg,#14151b);color:var(--text,#eee);border:1px solid var(--line,#363641);border-radius:16px;padding:20px;display:grid;gap:16px;margin:18px auto;max-width:1100px}header,.actions{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}h2,h3,h4,p{margin:0 0 8px}label{display:grid;gap:6px;font-size:13px}input,textarea,select,button{font:inherit;color:inherit;border:1px solid var(--line,#43434d);background:var(--control-bg,#22232b);border-radius:8px;padding:9px}button{cursor:pointer}button:disabled{opacity:.5;cursor:default}.brief-grid,.parts,.reference-entry{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(240px,1fr))}.check{display:flex;align-items:center}.check input{margin:0}.reference,.plan-review,.composition-progress,.planning-recovery{display:grid;gap:12px;padding:14px;border:1px solid var(--line,#363641);border-radius:10px}.reference{margin-top:10px}.reference pre,pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;margin:0;max-height:350px;overflow:auto}summary{cursor:pointer}a{color:var(--cyan,#82ddd5)}
</style>
