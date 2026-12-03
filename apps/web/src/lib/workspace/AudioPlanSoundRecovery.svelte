<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { ControlApiError, getSongConversationAction, requestAudioPlanSourceCandidate, reevaluateAudioPlanSourceSound, chooseAudioPlanSourceSound, previewAudioPlanSourceSound, chooseAudioPlanSourceSoundPreview, preserveAudioPlanSourceSoundRelease, getAudioWorkbench, listTakes, listPartPerformances } from '$lib/control-api';
  import type { AudioPlanSourceSoundCandidateRequest, AudioPlanSourceSoundReevaluationRequest, AudioPlanSourceSoundChoice, AudioPlanSourceSoundPreviewRequest, AudioPlanSourceSoundPreviewChoice, AudioPlanSourceSoundPreviewSelection, AudioPlanSourceSoundTailRequest, AudioPlanSourceSoundReleaseTailOption, AudioPlanTimingSource, SongConversationAction } from '$lib/control-api';
  import { getAudioTransport, capturePlaybackMessage } from './audio-transport.js';
  import SupportDetails from './SupportDetails.svelte';
  import { savedAudioRegion, audioOutputSummary } from './audio-plan-presentation';
  import { createMediaPreviewController, waitForMediaMetadata } from './media-preview.js';

  export let action: SongConversationAction;
  export let currentRevisionId = '';
  export let busy = false;
  export let loading = false;
  export let onRefresh: () => void = () => {};
  export let onWorkingChange: (working: boolean) => void = () => {};
  export let onPendingChange: (pending: boolean) => void = () => {};
  type Pending = {version:1;songId:string;actionId:string} & (
    {kind:'generate';input:AudioPlanSourceSoundCandidateRequest} | {kind:'recheck';input:AudioPlanSourceSoundReevaluationRequest}
    | {kind:'select';input:AudioPlanSourceSoundChoice} | {kind:'preview';input:AudioPlanSourceSoundPreviewRequest}
    | {kind:'preview_choice';input:AudioPlanSourceSoundPreviewChoice}
    | {kind:'preserve_release';input:AudioPlanSourceSoundTailRequest});
  let mounted = false, epoch = 0, seenOwner = '';
  let pending: Pending | null = null;
  let working = false, storageBlocked = false, retryReady = false, error = '', notice = '';
  let player: HTMLAudioElement | undefined, previewPlayer: HTMLAudioElement | undefined;
  let playbackError = '', playbackKey = '', previewPlaybackKey = '', playingSourceRegion = false, playingPreviewRegion = false;
  let selectedPreviewId = '', balanceSourceLevel = true;
  let playbackMode: 'prepared'|'original' = 'prepared';
  $: playbackMode = balanceSourceLevel ? 'prepared' : 'original';
  type CatalogChoice = {key:string;label:string;source:AudioPlanTimingSource;selection:AudioPlanSourceSoundPreviewSelection};
  let catalogChoices:CatalogChoice[] = [], catalogSourceKey = '', catalogOpen = false, catalogLoading = false, catalogError = '';
  let catalogEpoch = 0;
  const sourceRangeTransport = createMediaPreviewController(`review-source-${globalThis.crypto.randomUUID()}`);
  const previewRangeTransport = createMediaPreviewController(`review-part-${globalThis.crypto.randomUUID()}`);
  const same = (a:string|null|undefined,b:string|null|undefined) => !!a && !!b && a.toLowerCase()===b.toLowerCase();
  const digest = (value:unknown) => typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
  const uuid = (value:unknown) => typeof value==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
  const keyFor = (songId:string,actionId:string) => `service-road:audio-plan-source-sound:${songId.toLowerCase()}:${actionId.toLowerCase()}:decision:v1`;
  const wakePendingNotice = 'Your request is saved, but its continuation is not yet confirmed. You can resend this same request without creating another.';
  const message = (cause:unknown) => cause instanceof Error ? cause.message : 'The sound request could not be confirmed. Check saved progress.';
  const sameScope = (a:string[],b:string[]) => Array.isArray(a) && Array.isArray(b) && a.length===b.length && a.every((id,index)=>id===b[index]);
  $: recovery = action.sourceSoundRecovery;
  $: review = action.sourceSoundReview;
  $: candidate = recovery?.candidate;
  $: previewHistory = review?.previews ?? [];
  $: catalogSource = catalogChoices.find(item=>item.key===catalogSourceKey) ?? null;
  $: currentSource = catalogSource?.source ?? review?.source;
  $: currentPreview = [...previewHistory].reverse().find(item=>sameSource(item.source,currentSource))
    ?? (review?.preview && sameSource(review.preview.source ?? review.source,currentSource) ? review.preview : null);
  $: if (selectedPreviewId && (!previewHistory.some(item=>item.id===selectedPreviewId) || selectedPreviewId===currentPreview?.id)) selectedPreviewId='';
  $: selectedPreview = selectedPreviewId ? previewHistory.find(item=>item.id===selectedPreviewId) : null;
  $: preview = selectedPreview ?? currentPreview;
  $: source = selectedPreview?.source ?? currentSource;
  $: previousPreviews = previewHistory.filter(item=>item.id!==currentPreview?.id);
  $: previewRegion = savedAudioRegion(preview?.output);
  $: releaseTailOption = validReleaseTailOption(preview?.releaseTailOption) ? preview!.releaseTailOption! : null;
  $: physicalBlocker = preview?.status==='blocked' ? (releaseTailOption ? 'The written part is saved. Its sound needs room to finish after the last note.' : physicalBlockMessage(preview.blockerCode)) : '';
  $: currentBase = same(action.keepBaseRevisionId ?? action.materialRevisionId ?? action.baseRevisionId,currentRevisionId);
  $: scope = review?.scopeSteps ?? recovery?.scopeSteps ?? [];
  $: validScope = scope.length>0 && new Set(scope.map(item=>item.id)).size===scope.length && scope.every(item=>action.steps?.some(step=>step.id===item.id));
  $: validRecovery = action.kind==='audio_plan' && recovery?.version===1 && digest(recovery.rejectionSha256)
    && recovery.failedStepId===action.activeStepId && validScope && currentBase;
  $: validReview = action.kind==='audio_plan' && !!review && digest(review.rejectionSha256) && uuid(review.source.assetId)
    && digest(review.source.sha256) && Number.isSafeInteger(review.source.startSample) && Number.isSafeInteger(review.source.endSample)
    && Number.isSafeInteger(review.source.sampleRateHz) && review.source.startSample>=0 && review.source.endSample>review.source.startSample
    && review.source.sampleRateHz>0 && (review.candidateId===null || uuid(review.candidateId))
    && review.failedStepId===action.activeStepId && validScope && currentBase;
  $: previewActive = !!review?.preview && ['prepared','running','outcome_unknown'].includes(review.preview.status)
    || previewHistory.some(item=>['prepared','running','outcome_unknown'].includes(item.status));
  $: idle = !pending && !storageBlocked && !working && !busy && !loading;
  $: sameSourceReady = previewHistory.some(item=>['ready','blocked'].includes(item.status) && (item.playbackMode??'original')===playbackMode && sameSource(item.source,currentSource));
  $: canPreview = validReview && review?.canPreview===true && (catalogSource || review.canPreviewCurrent===true)
    && !selectedPreviewId && !sameSourceReady && !previewActive && !physicalBlocker && idle;
  $: canChoosePreview = validReview && preview?.status==='ready' && preview.canSelect===true && preview.materialSaved===true && !!preview.output
    && uuid(preview.id) && digest(preview.output.sha256) && same(preview.baseRevisionId,currentRevisionId)
    && digest(preview.rejectionSha256) && !previewActive
    && (preview.source ? validSource(preview.source) && (preview.candidateId===null || uuid(preview.candidateId))
      : preview.rejectionSha256===review?.rejectionSha256) && idle;
  $: canPreserveRelease = validReview && preview?.status==='blocked' && preview.materialSaved===true
    && uuid(preview.id) && !!releaseTailOption && releaseTailOption.canAuthorize===true
    && same(releaseTailOption.baseRevisionId,currentRevisionId) && same(preview.baseRevisionId,currentRevisionId)
    && !previewActive && idle;
  $: canGenerate = validRecovery && recovery?.canGenerate===true && !previewActive && idle;
  $: canReevaluate = !review && validRecovery && candidate?.status==='unsupported' && candidate.canReevaluate===true && !!candidate.output
    && uuid(candidate.id) && digest(candidate.output.sha256) && candidate.rejectionSha256===recovery?.rejectionSha256 && idle;
  $: canSelect = !review && validRecovery && candidate?.status==='ready' && candidate.canSelect===true && !!candidate.output
    && digest(candidate.output.sha256) && candidate.rejectionSha256===recovery?.rejectionSha256 && idle;
  $: if (mounted && seenOwner!==`${action.songId}:${action.id}`) restorePending();
  $: if (mounted && pending) reconcilePending(action);
  $: if (mounted) onPendingChange(!!pending || storageBlocked);
  $: sourceAssetId = source?.assetId ?? candidate?.output?.assetId;
  $: sourceUrl = sourceAssetId ? `/control/v1/assets/${encodeURIComponent(sourceAssetId)}/content` : '';
  $: nextPlaybackKey = `${action.id}:${sourceAssetId ?? ''}:${source?.sha256 ?? candidate?.output?.sha256 ?? ''}:${source?.startSample ?? ''}:${source?.endSample ?? ''}:${source?.sampleRateHz ?? ''}`;
  $: if (playbackKey!==nextPlaybackKey) { playbackKey=nextPlaybackKey;sourceRangeTransport.stop();player?.pause();playbackError='';playingSourceRegion=false; }
  $: previewUrl = preview?.output ? `/control/v1/assets/${encodeURIComponent(preview.output.assetId)}/content` : '';
  $: nextPreviewPlaybackKey = `${action.id}:${preview?.id ?? ''}:${preview?.output?.sha256 ?? ''}:${previewUrl}:${previewRegion?.startSeconds ?? ''}:${previewRegion?.endSeconds ?? ''}`;
  $: if (previewPlaybackKey!==nextPreviewPlaybackKey) { previewPlaybackKey=nextPreviewPlaybackKey;previewRangeTransport.stop();previewPlayer?.pause();playbackError='';playingPreviewRegion=false; }

  function sameSource(a:AudioPlanTimingSource|null|undefined,b:AudioPlanTimingSource|null|undefined):boolean {
    return !!a && !!b && same(a.assetId,b.assetId) && a.sha256===b.sha256 && a.startSample===b.startSample && a.endSample===b.endSample && a.sampleRateHz===b.sampleRateHz;
  }
  function sameSourceSelection(a:AudioPlanSourceSoundPreviewSelection|undefined,b:AudioPlanSourceSoundPreviewSelection|undefined):boolean {
    if(!a||!b)return a===undefined&&b===undefined;
    return a.assetId===b.assetId && a.regionId===b.regionId && a.startSample===b.startSample && a.endSample===b.endSample
      && a.sampleRateHz===b.sampleRateHz && a.takeId===b.takeId && a.performanceJobId===b.performanceJobId;
  }
  function validSourceSelection(value:AudioPlanSourceSoundPreviewSelection|undefined):boolean {
    return !!value && uuid(value.assetId) && (value.regionId===null||uuid(value.regionId)) && (value.takeId===null||uuid(value.takeId))
      && (value.performanceJobId===null||uuid(value.performanceJobId)) && !(value.takeId&&value.performanceJobId)
      && Number.isSafeInteger(value.startSample) && value.startSample>=0 && Number.isSafeInteger(value.endSample)
      && value.endSample>value.startSample && Number.isSafeInteger(value.sampleRateHz) && value.sampleRateHz>=8000 && value.sampleRateHz<=96000;
  }
  async function loadSavedSounds() {
    if(catalogLoading)return;
    catalogOpen=true;catalogLoading=true;catalogError='';const owner=action.songId,seq=++catalogEpoch;
    try{
      const [workbench,takes,performances]=await Promise.all([getAudioWorkbench(owner),listTakes(owner),listPartPerformances(owner)]);
      if(!mounted||seq!==catalogEpoch||!same(owner,action.songId))return;
      const choices:CatalogChoice[]=[];
      for(const item of workbench.assets){
        if(!same(item.songId,owner))continue;
        const source={assetId:item.asset.id,sha256:item.asset.sha256,startSample:0,endSample:item.sampleCount,sampleRateHz:item.decodeSampleRateHz};
        if(!validSource(source)||choices.some(choice=>choice.key===`asset:${item.asset.id}`))continue;
        const take=item.role==='estimated_stem'?null:takes.takes.find(t=>same(t.audio.id,item.asset.id)&&t.audio.sha256===item.asset.sha256);
        const performance=item.role==='estimated_stem'||take?null:performances.performances.find(p=>same(p.songId,owner)&&p.status==='completed'&&same(p.audioAssetId,item.asset.id)&&p.audio?.sha256===item.asset.sha256);
        const selection={assetId:item.asset.id,regionId:null,startSample:0,endSample:item.sampleCount,sampleRateHz:item.decodeSampleRateHz,takeId:take?.id??null,performanceJobId:performance?.id??null};
        const label=`${take?.name??item.fileName}${item.role==='estimated_stem'?' · estimated stem':''}`;
        choices.push({key:`asset:${item.asset.id}`,label,source,selection});
        for(const region of workbench.regions){
          if(!same(region.songId,owner)||!same(region.sourceAssetId,item.asset.id)||region.sampleRateHz!==source.sampleRateHz||region.endSample>source.endSample)continue;
          const ranged={...source,startSample:region.startSample,endSample:region.endSample};if(!validSource(ranged))continue;
          choices.push({key:`region:${region.id}`,label:`${label} · ${region.label||'saved passage'} (${(region.startSample/region.sampleRateHz).toFixed(2)}–${(region.endSample/region.sampleRateHz).toFixed(2)} s)`,source:ranged,
            selection:{...selection,regionId:region.id,startSample:region.startSample,endSample:region.endSample}});
        }
      }
      catalogChoices=choices;
      if(catalogSourceKey&&!choices.some(item=>item.key===catalogSourceKey)){catalogSourceKey='';catalogError='That recording is no longer in the Song audio list. Choose the sound again.';}
    }catch(cause){if(mounted&&seq===catalogEpoch)catalogError=message(cause);}
    finally{if(mounted&&seq===catalogEpoch)catalogLoading=false;}
  }
  function chooseCatalogSource(key:string) {
    player?.pause();previewPlayer?.pause();selectedPreviewId='';catalogSourceKey=key;playingSourceRegion=false;playingPreviewRegion=false;playbackError='';
  }
  function validSource(value:{assetId:string;sha256:string;startSample:number;endSample:number;sampleRateHz:number}):boolean {
    return uuid(value.assetId) && digest(value.sha256) && Number.isSafeInteger(value.startSample) && value.startSample>=0
      && Number.isSafeInteger(value.endSample) && value.endSample>value.startSample && Number.isSafeInteger(value.sampleRateHz) && value.sampleRateHz>0;
  }
  function validReleaseTailOption(value:AudioPlanSourceSoundReleaseTailOption|undefined):boolean {
    return !!value && uuid(value.baseRevisionId) && value.endingPolicy==='preserve_source_release_v1'
      && digest(value.scopeSha256) && typeof value.canAuthorize==='boolean'
      && Number.isSafeInteger(value.sampleRateHz) && value.sampleRateHz>=8000 && value.sampleRateHz<=192000
      && Number.isSafeInteger(value.scoreEndFrame) && value.scoreEndFrame>0
      && Number.isSafeInteger(value.outputEndFrame) && value.outputEndFrame>value.scoreEndFrame
      && Number.isSafeInteger(value.tailFrames) && value.tailFrames===value.outputEndFrame-value.scoreEndFrame
      && (value.blockerCode===null||typeof value.blockerCode==='string') && (value.blocker===null||typeof value.blocker==='string');
  }
  function releaseMilliseconds(value:AudioPlanSourceSoundReleaseTailOption):string {
    return (value.tailFrames*1000/value.sampleRateHz).toFixed(3).replace(/\.?0+$/, '');
  }
  function physicalBlockMessage(code:string|null|undefined):string {
    if(code==='source_sample_gate_inaudible')return 'This sound is too quiet or its attack is too slow for these notes. Choose a stronger, faster-attack sound or a deliberate source region.';
    if(code==='audio_plan_musical_sound_duration')return 'This recording is too short for the written notes and their endings. Choose a longer sound.';
    if(code==='audio_plan_musical_sound_tail')return 'This sound runs past the end of the part. Choose another sound or revise the ending.';
    if(code==='audio_plan_musical_sound_range')return 'This sound cannot play all the written pitches or hits. Choose another sound.';
    if(code==='audio_plan_musical_sound_scope'||code==='performance_scope_changed')return 'The written notes and this part’s saved timing do not match. Review the part before making another preview.';
    return '';
  }
  function chooseSavedPreview(id:string) {
    player?.pause();previewPlayer?.pause();selectedPreviewId=id;catalogSourceKey='';playingSourceRegion=false;playingPreviewRegion=false;playbackError='';
  }
  function matchingReceipts(observed:SongConversationAction,saved:Pending):Array<{wakeConfirmed:boolean;handoffSettled?:boolean}> {
    if(!same(observed.songId,saved.songId)||!same(observed.id,saved.actionId))return [];
    if(saved.kind==='preserve_release'){
      const input=saved.input;
      return (observed.sourceSoundTailRequests??[]).filter(item=>same(item.requestId,input.requestId)
        && same(item.previewId,input.previewId) && same(item.baseRevisionId,input.baseRevisionId)
        && item.explicitPreserveRelease===true && digest(item.endingAuthorizationSha256));
    }
    if(saved.kind==='preview'){
      const input=saved.input;
      return (observed.sourceSoundPreviewRequests??[]).filter(item=>same(item.requestId,input.requestId)
        && uuid(item.previewId) && same(item.baseRevisionId,input.baseRevisionId) && item.rejectionSha256===input.rejectionSha256
        && (input.candidateId===null ? item.candidateId===null : same(item.candidateId,input.candidateId))
        && item.playbackMode===input.playbackMode && sameSourceSelection(item.sourceSelection,input.sourceSelection));
    }
    if(saved.kind==='preview_choice'){
      const input=saved.input;
      return (observed.sourceSoundPreviewChoices??[]).filter(item=>same(item.requestId,input.requestId)
        && same(item.previewId,input.previewId) && same(item.baseRevisionId,input.baseRevisionId)
        && sameScope(item.scopeStepIds,input.scopeStepIds) && digest(item.choiceSha256) && uuid(item.publishedRevisionId));
    }
    if(saved.kind==='generate'){
      const input=saved.input;
      return (observed.sourceSoundCandidateRequests??[]).filter(item=>same(item.requestId,input.requestId)
        && uuid(item.candidateId) && same(item.baseRevisionId,input.baseRevisionId)
        && item.rejectionSha256===input.rejectionSha256 && item.failedStepId===input.failedStepId);
    }
    if(saved.kind==='recheck'){
      const input=saved.input;
      return (observed.sourceSoundReevaluationRequests??[]).filter(item=>same(item.requestId,input.requestId)
        && same(item.candidateId,input.candidateId) && same(item.baseRevisionId,input.baseRevisionId)
        && item.rejectionSha256===input.rejectionSha256 && item.selectionPolicy==='pitched-gated-source-event-v2');
    }
    const input=saved.input;
    return (observed.sourceSoundChoices??[]).filter(item=>same(item.candidateId,input.candidateId)
      && same(item.baseRevisionId,input.baseRevisionId) && item.rejectionSha256===input.rejectionSha256
      && sameScope(item.scopeStepIds,input.scopeStepIds) && digest(item.choiceSha256) && uuid(item.publishedRevisionId));
  }
  // Admission alone is not an acknowledgment. Historical completion is a separate server proof.
  function matchesReceipt(observed:SongConversationAction,saved:Pending,requireAcknowledgment=true):boolean {
    return matchingReceipts(observed,saved).some(item=>!requireAcknowledgment || item.wakeConfirmed===true || item.handoffSettled===true);
  }
  function validPending(value:Pending):boolean {
    if(!value || value.version!==1 || !same(value.songId,action.songId) || !same(value.actionId,action.id)
      || !uuid(value.input?.baseRevisionId))return false;
    const validIds=(ids:unknown):ids is string[]=>Array.isArray(ids)&&ids.length>0&&ids.every(id=>typeof id==='string'&&!!id)&&new Set(ids).size===ids.length;
    if(value.kind==='preserve_release')return uuid(value.input.requestId)&&uuid(value.input.previewId)&&value.input.explicitPreserveRelease===true;
    if(value.kind==='preview_choice')return uuid(value.input.requestId)&&uuid(value.input.previewId)&&value.input.explicitChoice===true&&validIds(value.input.scopeStepIds);
    if(!('rejectionSha256' in value.input)||!digest(value.input.rejectionSha256))return false;
    if(value.kind==='preview')return uuid(value.input.requestId)&&typeof value.input.failedStepId==='string'&&!!value.input.failedStepId
      &&(value.input.candidateId===null||uuid(value.input.candidateId))&&value.input.explicitPreview===true
      &&(value.input.playbackMode===undefined||['prepared','original'].includes(value.input.playbackMode))
      &&(!('sourceSelection' in value.input)||value.input.candidateId===null&&validSourceSelection(value.input.sourceSelection));
    if(value.kind==='generate')return uuid(value.input.requestId)&&typeof value.input.failedStepId==='string'&&value.input.explicitNewCandidate===true;
    if(value.kind==='recheck')return uuid(value.input.requestId)&&uuid(value.input.candidateId)&&value.input.explicitReevaluation===true;
    return value.kind==='select'&&uuid(value.input.candidateId)&&value.input.explicitChoice===true&&validIds(value.input.scopeStepIds);
  }
  function readPending():Pending|null {
    const raw=localStorage.getItem(keyFor(action.songId,action.id));if(!raw)return null;
    const value=JSON.parse(raw) as Pending;
    if(!validPending(value))throw new Error('A saved sound request needs recovery. Its original details have not been replaced.');
    return value;
  }
  function clearPending(saved:Pending) {
    const key=keyFor(saved.songId,saved.actionId),raw=localStorage.getItem(key);
    if(raw && JSON.stringify(JSON.parse(raw))===JSON.stringify(saved))localStorage.removeItem(key);
    if(pending && JSON.stringify(pending)===JSON.stringify(saved))pending=null;
    retryReady=false;
  }
  function reconcilePending(observed:SongConversationAction) {
    const saved=pending;if(!saved)return;
    if(!matchesReceipt(observed,saved)){
      if(matchesReceipt(observed,saved,false)){retryReady=true;notice=wakePendingNotice;}
      return;
    }
    try{clearPending(saved);notice=savedNotice(saved,observed);}
    catch(cause){storageBlocked=true;error=message(cause);}
  }
  function savedNotice(saved:Pending,observed:SongConversationAction):string {
    const receipts=matchingReceipts(observed,saved);
    if(receipts.some(item=>item.handoffSettled===true) && !receipts.some(item=>item.wakeConfirmed===true))
      return 'This saved request is already resolved. Current progress is shown above.';
    if(saved.kind==='preserve_release')return 'Release room is authorized for this preview. The written notes, source sound and earlier result stay saved. This does not choose or Keep the sound.';
    if(saved.kind==='preview')return '';
    if(saved.kind==='preview_choice')return 'Sound selected for these parts.';
    if(saved.kind==='generate')return '';
    if(saved.kind==='recheck')return '';
    return 'Sound selected for these parts.';
  }
  function restorePending() {
    balanceSourceLevel=true;
    seenOwner=`${action.songId}:${action.id}`;epoch++;error='';notice='';retryReady=false;storageBlocked=false;selectedPreviewId=action.sourceSoundReview?.preview?.id??'';catalogEpoch++;catalogChoices=[];catalogSourceKey='';catalogOpen=false;catalogLoading=false;catalogError='';
    try{pending=readPending();if(pending?.kind==='preview_choice'||pending?.kind==='preserve_release')selectedPreviewId=pending.input.previewId;reconcilePending(action);}catch(cause){pending=null;storageBlocked=true;error=message(cause);}
  }
  async function hearInPart() {
    if(!canPreview||!review)return;
    await submit({version:1,songId:action.songId,actionId:action.id,kind:'preview',input:{baseRevisionId:currentRevisionId,
      failedStepId:review.failedStepId,candidateId:catalogSource?null:review.candidateId,rejectionSha256:review.rejectionSha256,requestId:crypto.randomUUID(),explicitPreview:true,playbackMode,...(catalogSource?{sourceSelection:catalogSource.selection}:{})}},false);
  }
  async function preserveRelease() {
    if(!canPreserveRelease||!preview||!releaseTailOption)return;
    await submit({version:1,songId:action.songId,actionId:action.id,kind:'preserve_release',input:{
      baseRevisionId:releaseTailOption.baseRevisionId,previewId:preview.id,requestId:crypto.randomUUID(),explicitPreserveRelease:true}},false);
  }
  async function choosePreview() {
    if(!canChoosePreview||!preview||!review)return;
    await submit({version:1,songId:action.songId,actionId:action.id,kind:'preview_choice',input:{baseRevisionId:currentRevisionId,
      previewId:preview.id,scopeStepIds:scope.map(item=>item.id),requestId:crypto.randomUUID(),explicitChoice:true}},false);
  }
  async function generate() {
    if(!canGenerate||!recovery)return;
    chooseSavedPreview('');
    await submit({version:1,songId:action.songId,actionId:action.id,kind:'generate',input:{baseRevisionId:currentRevisionId,
      failedStepId:recovery.failedStepId,rejectionSha256:recovery.rejectionSha256,requestId:crypto.randomUUID(),explicitNewCandidate:true}},false);
  }
  async function selectCandidate() {
    if(!canSelect||!candidate||!recovery)return;
    await submit({version:1,songId:action.songId,actionId:action.id,kind:'select',input:{baseRevisionId:currentRevisionId,
      candidateId:candidate.id,rejectionSha256:recovery.rejectionSha256,scopeStepIds:scope.map(item=>item.id),explicitChoice:true}},false);
  }
  async function recheckCandidate() {
    if(!canReevaluate||!candidate||!recovery)return;
    await submit({version:1,songId:action.songId,actionId:action.id,kind:'recheck',input:{baseRevisionId:currentRevisionId,
      candidateId:candidate.id,rejectionSha256:recovery.rejectionSha256,requestId:crypto.randomUUID(),explicitReevaluation:true}},false);
  }
  async function submit(saved:Pending,retry:boolean) {
    if(working||busy||loading||storageBlocked||!same(saved.songId,action.songId)||!same(saved.actionId,action.id))return;
    const readEpoch=epoch;working=true;onWorkingChange(true);retryReady=false;error='';notice='';let sent=false;
    try{
      const key=keyFor(saved.songId,saved.actionId);
      if(retry){const retained=readPending();if(!retained||JSON.stringify(retained)!==JSON.stringify(saved))throw new Error('The saved sound request changed. Check its status again.');}
      else{if(localStorage.getItem(key)){pending=readPending();throw new Error('Another sound request needs confirmation first.');}localStorage.setItem(key,JSON.stringify(saved));}
      pending=saved;sent=true;
      const result=saved.kind==='preserve_release' ? await preserveAudioPlanSourceSoundRelease(saved.songId,saved.actionId,saved.input)
        : saved.kind==='preview' ? await previewAudioPlanSourceSound(saved.songId,saved.actionId,saved.input)
        : saved.kind==='preview_choice' ? await chooseAudioPlanSourceSoundPreview(saved.songId,saved.actionId,saved.input)
        : saved.kind==='generate' ? await requestAudioPlanSourceCandidate(saved.songId,saved.actionId,saved.input)
        : saved.kind==='recheck' ? await reevaluateAudioPlanSourceSound(saved.songId,saved.actionId,saved.input)
        : await chooseAudioPlanSourceSound(saved.songId,saved.actionId,saved.input);
      if(!matchesReceipt(result.action,saved)){
        if(matchesReceipt(result.action,saved,false)){
          if(mounted&&readEpoch===epoch){retryReady=true;notice=wakePendingNotice;}
          return;
        }
        throw new Error('The reply did not confirm this exact sound request. Check saved progress.');
      }
      clearPending(saved);
      if(mounted&&readEpoch===epoch)notice=savedNotice(saved,result.action);
    }catch(cause){
      // Only explicit pre-admission receipts allow a saved envelope to be cleared.
      const codes=saved.kind==='preserve_release'?['audio_plan_source_preview_tail_invalid','audio_plan_source_preview_tail_stale']
        :saved.kind==='preview'?['audio_plan_source_preview_invalid','audio_plan_source_preview_stale']
        :saved.kind==='preview_choice'?['audio_plan_source_preview_choice_invalid','audio_plan_source_preview_choice_stale']
        :saved.kind==='generate'?['audio_plan_sound_candidate_invalid','audio_plan_sound_candidate_stale']
        :saved.kind==='recheck'?['audio_plan_sound_recheck_invalid','audio_plan_sound_recheck_stale']:['audio_plan_sound_choice_invalid','audio_plan_sound_choice_stale'];
      const notAdmitted=cause instanceof ControlApiError && codes.includes(cause.code??'') && cause.details?.notAdmitted===true;
      if(sent){
        try{
          const observed=(await getSongConversationAction(saved.songId,saved.actionId)).action;
          if(matchesReceipt(observed,saved)){clearPending(saved);if(mounted&&readEpoch===epoch)notice=savedNotice(saved,observed);return;}
          if(!same(observed.songId,saved.songId)||!same(observed.id,saved.actionId))throw new Error('Saved progress belongs to another request.');
          // A later rejection cannot erase an already retained admission awaiting its wake.
          if(matchesReceipt(observed,saved,false)){
            if(mounted&&readEpoch===epoch){retryReady=true;notice=wakePendingNotice;error=message(cause);}
            return;
          }
          if(notAdmitted){clearPending(saved);if(mounted&&readEpoch===epoch)notice='That request was not saved. Refresh the Song before trying again.';}
          else if(mounted&&readEpoch===epoch)retryReady=true;
        }catch{/* Unknown outcomes retain the identical request and its identity. */}
      }
      if(mounted&&readEpoch===epoch){error=message(cause);if(sent&&!notAdmitted)notice='The reply is unconfirmed. This exact request is retained. Check saved progress before trying again.';}
    }finally{if(mounted&&readEpoch===epoch){working=false;onWorkingChange(false);onRefresh();}}
  }
  async function checkSaved() {
    if(!pending||working||busy||loading)return;
    const saved=pending,readEpoch=epoch;working=true;onWorkingChange(true);retryReady=false;error='';notice='';
    try{
      const observed=(await getSongConversationAction(saved.songId,saved.actionId)).action;
      if(!mounted||readEpoch!==epoch)return;
      if(!same(observed.songId,saved.songId)||!same(observed.id,saved.actionId))throw new Error('Saved progress belongs to another request.');
      if(matchesReceipt(observed,saved)){clearPending(saved);notice=savedNotice(saved,observed);}
      else{retryReady=true;notice=matchesReceipt(observed,saved,false) ? wakePendingNotice
        : 'No matching receipt was found. You can resend this same request without starting an additional one.';}
    }catch(cause){if(mounted&&readEpoch===epoch)error=message(cause);}
    finally{if(mounted&&readEpoch===epoch){working=false;onWorkingChange(false);onRefresh();}}
  }
  function startPlayback(event:Event) {
    if(getAudioTransport().current?.kind==='capture'){(event.currentTarget as HTMLAudioElement)?.pause();playbackError=capturePlaybackMessage;}else playbackError='';
  }
  async function hearSourceRegion() {
    if(!player||!source)return;
    if(getAudioTransport().current?.kind==='capture'){playbackError=capturePlaybackMessage;return;}
    const auditionPlayer=player,key=playbackKey,startSeconds=source.startSample/source.sampleRateHz;
    try{await sourceRangeTransport.play(auditionPlayer,async signal=>{auditionPlayer.preload='metadata';if(auditionPlayer.readyState<1)auditionPlayer.load();await waitForMediaMetadata(auditionPlayer,signal);auditionPlayer.currentTime=startSeconds;playingSourceRegion=true;},()=>mounted&&key===playbackKey);}
    catch{if(key===playbackKey){playingSourceRegion=false;playbackError='The selected sound could not be played. Try the recording controls.';}}
  }
  function limitSourceRegion() {
    if(playingSourceRegion&&player&&source&&player.currentTime>=source.endSample/source.sampleRateHz){player.pause();playingSourceRegion=false;}
  }
  async function hearPreviewRegion() {
    if(!previewPlayer||!previewRegion)return;
    if(getAudioTransport().current?.kind==='capture'){playbackError=capturePlaybackMessage;return;}
    const auditionPlayer=previewPlayer,key=previewPlaybackKey,startSeconds=previewRegion.startSeconds;
    try{await previewRangeTransport.play(auditionPlayer,async signal=>{auditionPlayer.preload='metadata';if(auditionPlayer.readyState<1)auditionPlayer.load();await waitForMediaMetadata(auditionPlayer,signal);auditionPlayer.currentTime=startSeconds;playingPreviewRegion=true;},()=>mounted&&key===previewPlaybackKey);}
    catch{if(key===previewPlaybackKey){playingPreviewRegion=false;playbackError='This part preview could not be played. Try the recording controls.';}}
  }
  function limitPreviewRegion() {
    if(playingPreviewRegion&&previewPlayer&&previewRegion&&previewPlayer.currentTime>=previewRegion.endSeconds){previewPlayer.pause();playingPreviewRegion=false;}
  }
  function candidateStatus(status:string,blocker:string|null,evaluationKind?:'pitched_gate_recheck'):string {
    if(evaluationKind==='pitched_gate_recheck'){
      if(status==='prepared')return blocker ? 'The saved-sound check cannot start yet. Your recording and earlier assessment are retained.' : 'Your saved recording is waiting to be checked.';
      if(status==='running')return 'Checking the saved recording. No new recording is being made.';
      if(status==='outcome_unknown')return 'The saved-sound check is not yet confirmed. Check saved progress.';
      if(status==='ready')return 'The check is saved. Listen before choosing this sound for the parts.';
      if(status==='unsupported')return 'This sound could not be prepared for the part. You can still listen to it.';
      return 'The check could not finish. Your recording and Plan are still saved.';
    }
    if(status==='prepared')return blocker ? 'Your sound request is saved but cannot start yet.' : 'Your sound request is saved and waiting to start.';
    if(status==='running')return 'Making another sound. Your Plan and original recording are saved.';
    if(status==='outcome_unknown')return 'The new sound is not yet confirmed. Check saved progress before requesting another.';
    if(status==='ready')return 'This candidate is saved. Listen before choosing it for the parts.';
    if(status==='unsupported')return 'This candidate could not be prepared for the part. You can still listen to it.';
    return 'This sound request could not finish. Earlier recordings and your Plan are still saved.';
  }
  function previewStatus(status:string):string {
    if(status==='prepared')return 'Part preview queued.';
    if(status==='running')return 'Making your part preview…';
    if(status==='ready')return 'Ready to hear.';
    if(status==='outcome_unknown')return 'The preview is not yet confirmed. Refresh checks the same saved work.';
    return 'The part preview could not finish. See the details below.';
  }
  onMount(()=>{mounted=true;getAudioTransport();});
  onDestroy(()=>{mounted=false;epoch++;catalogEpoch++;sourceRangeTransport.stop();previewRangeTransport.stop();player?.pause();previewPlayer?.pause();onWorkingChange(false);onPendingChange(false);});
</script>

{#if review || recovery || pending || storageBlocked || notice || error}
  <section class="sound-recovery" aria-label="Hear and choose a sound for the planned parts">
    <h4>A sound for your parts</h4>
    {#if review || recovery}
      <p>{review ? 'Hear this saved sound in the written part before choosing.' : 'The earlier sound could not be prepared for the part.'}</p>
      {#if review && previousPreviews.length}
        <label class="preview-picker">Compare saved previews
          <select value={selectedPreviewId} onchange={event=>chooseSavedPreview(event.currentTarget.value)} disabled={working}>
            <option value="">Current sound{currentPreview ? ` · ${currentPreview.label ?? 'part preview'}` : ' · not previewed yet'}</option>
            {#each previousPreviews as item (item.id)}<option value={item.id}>{item.label} · {item.playbackMode==='prepared'?'balanced source level':'original source level'} · {previewStatus(item.status)}</option>{/each}
          </select>
        </label>
        <p class="quiet">Switching opens a saved preview. It does not make another recording.</p>
      {/if}
      {#if selectedPreview}<p>{selectedPreview.label}</p>{/if}
      {#if review}
        <button onclick={loadSavedSounds} disabled={working||catalogLoading}>{catalogLoading?'Reading saved sounds…':catalogOpen?'Refresh saved sounds':'Choose another saved sound'}</button>
        {#if catalogOpen}
          <label class="preview-picker">Sound from this Song
            <select value={catalogSourceKey} onchange={event=>chooseCatalogSource(event.currentTarget.value)} disabled={working||catalogLoading}>
              <option value="">Original or latest generated sound</option>
              {#each catalogChoices as item (item.key)}<option value={item.key}>{item.label}</option>{/each}
            </select>
          </label>
          {#if !catalogLoading && !catalogError && !catalogChoices.length}<p class="quiet">No saved sounds are available in this Song’s audio list yet.</p>{/if}
        {/if}
        {#if catalogSource}<p>{catalogSource.label}</p><p class="quiet">Hear this sound on the same written notes before choosing it for the parts.</p>{/if}
        {#if catalogError}<p role="alert">{catalogError}</p>{/if}
      {/if}
      {#if scope.length}<p>The sound you choose will be used for:</p><ul>{#each scope as step}<li>{step.label}</li>{/each}</ul>{/if}
      {#if candidate && !review}<p role="status">{candidateStatus(candidate.status,candidate.blocker,candidate.evaluationKind)}</p>{/if}
      {#if sourceUrl}
        <h5>Hear the saved sound</h5>
        <audio bind:this={player} src={sourceUrl} controls preload="none" onplay={startPlayback} ontimeupdate={limitSourceRegion}
          onerror={()=>playbackError='This saved sound could not be played. Check your connection and refresh progress.'} aria-label="Saved source sound"></audio>
        {#if review}<button onclick={hearSourceRegion}>Hear selected sound</button>{/if}
        <a href={sourceUrl} download>Download this source sound</a>
      {/if}
      {#if review}
        <p class="quiet">Listen for the pitch, tone and note endings.</p>
        {#if !selectedPreviewId}<label><input type="checkbox" bind:checked={balanceSourceLevel} disabled={!idle || previewActive} /> Balance source level for a new preview</label><p class="quiet">This setting applies only when you request a new preview. The saved preview below keeps its recorded playback choice.</p>{/if}
        {#if review.previewAdmissionBlocker}<p class="quiet">{review.previewAdmissionBlocker}</p>{/if}
        {#if !catalogSource && !selectedPreviewId && !preview && review.canPreviewCurrent!==true}<p class="quiet">This sound cannot currently be prepared for the written part. Choose another saved sound.</p>{/if}
        {#if !selectedPreviewId && !sameSourceReady && (!preview || preview.status==='blocked' && !physicalBlocker || preview.status==='ready' && (preview.playbackMode??'original')!==playbackMode)}<button class="primary" onclick={hearInPart} disabled={!canPreview}>{working&&pending?.kind==='preview'?'Saving preview…':preview?.status==='ready'?'Make a new part preview':'Hear it in the part'}</button>{/if}
        {#if preview}
          <p role="status">{physicalBlocker || previewStatus(preview.status)}</p>
          <p class="quiet">{preview.playbackMode==='prepared' ? 'Source level preparation chosen for this preview.' : 'Original source level used for this preview.'}</p>
          {#if preview.preparationMessages?.length}<SupportDetails label="About this source playback">{#each preview.preparationMessages as detail}<p>{detail}</p>{/each}</SupportDetails>{/if}
          {#if preview.status==='blocked' && releaseTailOption}
            <div class="release-ending">
              <p>The recording would end at {(releaseTailOption.outputEndFrame/releaseTailOption.sampleRateHz).toFixed(6)} seconds instead of {(releaseTailOption.scoreEndFrame/releaseTailOption.sampleRateHz).toFixed(6)} seconds, adding {releaseMilliseconds(releaseTailOption)} ms for the sound’s release.</p>
              <p class="quiet">The written notes and musical grid stay unchanged. This prepares the same part preview; choosing the sound and Keep remain separate decisions.</p>
              <p class="quiet">Where the saved timing and recording history allow, only this bounded release may ring over the next passage. The written passages stay separate; their notes and grid are not shifted or replayed.</p>
              {#if releaseTailOption.canAuthorize}
                <button class="primary" onclick={preserveRelease} disabled={!canPreserveRelease}>{working&&pending?.kind==='preserve_release'?'Saving release choice…':'Include the sound’s release'}</button>
              {:else}
                <p role="status">{releaseTailOption.blocker || 'This saved request does not permit a longer recording.'}</p>
                {#if releaseTailOption.blockerCode==='source_preview_tail_duration_limit'}<p class="quiet">This request has a fixed duration. Changing that ending requires a separate, deliberate note-length or rest edit that preserves the requested recording length.</p>{/if}
              {/if}
            </div>
          {/if}
          {#if preview.output}
            <h5>Hear the part preview</h5>
            <p class="quiet">Preview only. Choose below to use this sound.</p>
            <p class="quiet">{audioOutputSummary(preview.output)}</p>
            {#if previewRegion && preview.output.audioExtent}<p class="quiet">Choosing this sound applies the release-ending policy to the listed parts. Each part gets its own source and timing bounds check. Only its bounded release may ring over a separate following passage; written notes and grid stay unchanged.</p>{/if}
            {#if previewRegion}<button class="primary" onclick={hearPreviewRegion}>Hear this part preview</button><p class="quiet">Plays {previewRegion.startSeconds.toFixed(2)}–{previewRegion.endSeconds.toFixed(2)} seconds. Full recording controls are below.</p>{/if}
            <audio bind:this={previewPlayer} src={previewUrl} controls preload="none" onplay={startPlayback} ontimeupdate={limitPreviewRegion}
              onerror={()=>playbackError='This part preview could not be played. Its recording is saved; refresh progress and try again.'} aria-label="Part preview using the saved source sound"></audio>
            <a href={previewUrl} download>Download part preview</a>
          {/if}
          {#if preview.status==='ready'}<button class="primary" onclick={choosePreview} disabled={!canChoosePreview}>Use this sound for these parts</button>{/if}
          {#if previewActive && !selectedPreviewId}<button onclick={onRefresh} disabled={working||busy||loading}>Check preview progress</button>{/if}
        {/if}
      {:else if candidate}
        {#if candidate.status==='ready'}<button class="primary" onclick={selectCandidate} disabled={!canSelect}>Use this sound for these parts</button>{/if}
        {#if candidate.canReevaluate}
          <p class="quiet">You can check the same saved recording again. This does not create a new sound.</p>
          <button onclick={recheckCandidate} disabled={!canReevaluate}>{working&&pending?.kind==='recheck'?'Saving check…':'Check this sound again'}</button>
        {/if}
      {/if}
      {#if recovery?.canGenerate}<button onclick={generate} disabled={!canGenerate}>{working&&pending?.kind==='generate'?'Saving request…':'Generate another sound'}</button>{/if}
      {#if !currentBase}<p class="quiet">The Song changed. Refresh progress before previewing or choosing a sound.</p>{/if}
      <SupportDetails>
        {#if review}
          <p>Source: {source?.assetId} · {source?.sha256}</p>
          {#if preview}<p>Preview: {preview.id} · {preview.status}</p>{/if}
          {#if preview?.rootHypothesis}<p>Pitch hypothesis: MIDI {preview.rootHypothesis.midiNearest}, {preview.rootHypothesis.cents} cents · {preview.rootHypothesis.method}. Unconfirmed estimate.</p>{/if}
          {#if releaseTailOption}<p>Written end: {releaseTailOption.scoreEndFrame} frames. Proposed audio end: {releaseTailOption.outputEndFrame} frames. Release room: {releaseTailOption.tailFrames} frames at {releaseTailOption.sampleRateHz} Hz. Scope: {releaseTailOption.scopeSha256}.</p>{/if}
          {#if preview?.priorEndingBlockerMessage}<p>Earlier preview limitation retained: {preview.priorEndingBlockerCode ? `${preview.priorEndingBlockerCode}: ` : ''}{preview.priorEndingBlockerMessage}</p>{/if}
          {#if preview?.blocker}<p>{preview.blockerCode ? `${preview.blockerCode}: ` : ''}{preview.blocker}</p>{/if}
        {/if}
        {#if recovery}
          <p>Earlier automated checks can disagree. These retained assessment messages are not a listening verdict.</p>
          <p>Source preparation: {recovery.reason}</p>
          <p>Original source: {recovery.originalSource.assetId} · {recovery.originalSource.sha256}</p>
          {#if recovery.evidenceAssetId}<p>Evidence: {recovery.evidenceAssetId} · {recovery.evidenceSha256}</p>{/if}
          {#if candidate}<p>Candidate: {candidate.id} · {candidate.status}</p>{/if}
          {#if candidate?.blocker}<p>{candidate.blocker}</p>{/if}
        {/if}
      </SupportDetails>
    {/if}
    {#if pending && !working}
      <p role="status">This exact {pending.kind==='preserve_release'?'release-ending request':pending.kind==='preview'?'part-preview request':pending.kind==='preview_choice'||pending.kind==='select'?'sound choice':pending.kind==='recheck'?'saved-sound check':'sound request'} is retained.{retryReady ? ' Resend only this same request if needed.' : ' Check saved progress before resending it.'}</p>
      <button onclick={checkSaved} disabled={working||busy||loading}>Check saved progress</button>
      {#if retryReady}<button onclick={()=>pending&&submit(pending,true)} disabled={working||busy||loading||storageBlocked}>Resend this same request</button>{/if}
    {/if}
    {#if notice}<p role="status">{notice}</p>{/if}
    {#if playbackError}<p role="alert">{playbackError}</p>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
  </section>
{/if}

<style>
  .sound-recovery{display:grid;gap:12px;min-width:0;padding:16px;border:1px solid var(--line);border-radius:10px;background:var(--card-bg);color:var(--text)}
  h4,h5,p,ul{margin:0}h4,h5{color:var(--text-strong)}h4{font-size:15px}h5{font-size:13px}p,li{font-size:13px;line-height:1.5;overflow-wrap:anywhere}.quiet{font-size:12px;color:var(--text-subtle)}ul{padding-left:20px}audio{width:100%;min-width:0}a{font-size:12px;color:var(--cyan);justify-self:start}
  .release-ending{display:grid;gap:10px;padding:12px;border:1px solid var(--line);border-radius:8px}
  .preview-picker{display:grid;gap:6px;font-size:13px}.preview-picker select{min-width:0;width:100%;min-height:44px;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--button-bg);color:var(--text-strong);font:inherit}.preview-picker select:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}
  button{justify-self:start;min-height:44px;max-width:100%;white-space:normal;padding:10px 12px;border:1px solid var(--line);border-radius:9px;font:inherit;font-size:12px;color:var(--text-strong);background:var(--button-bg)}button:disabled{opacity:.5}.primary{font-weight:600;background:var(--active-bg);border-color:var(--active-border)}button:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}@media(max-width:480px){.sound-recovery{padding:12px}}
</style>
