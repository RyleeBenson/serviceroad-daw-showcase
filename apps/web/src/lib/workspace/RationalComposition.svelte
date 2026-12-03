<script lang="ts">
  import {getAudioTransport,capturePlaybackMessage,type AudioTransportLease} from './audio-transport.js';
  import { onDestroy, onMount } from 'svelte';
  import {
    applyCompositionV3Edits,
    compositionSourcePlanV3,
    addRationalBeatsV3,
    formatRationalBeat,
    parseRationalBeat,
    rationalBeatsEqualV3,
    scaleRationalBeatV3,
    sha256HexV3,
    stableJsonV3,
    startCompositionV3Audition,
    type CompositionV3,
    type CompositionV3Audition,
    type CompositionV3AuditionScope,
    type CompositionV3Event,
    type CompositionV3Edit,
    type RationalBeat
  } from '$lib/composition-v3';

  type PhraseSelection = Pick<import('$lib/control-api').RationalSelection,'voiceId'|'startBeat'|'endBeat'>;
  type EventPatch = Partial<Pick<CompositionV3Event, 'partId' | 'voiceId' | 'startBeat' | 'durationBeats' | 'kind' | 'midi' | 'pitchesMidi' | 'hitName' | 'hitMidi' | 'velocity' | 'motifId' | 'tieGroupId' | 'tuplet'>>;

  export let composition: CompositionV3;
  export let revisionId: string;
  export let readonly = false;
  export let compact = false;
  export let planNote = 'The approved brief, parts, tempo, meter, and lyrics are fixed here. Change and review those decisions in Plan Details.';
  export let readonlyReason = 'Plan review preview · audition is available; editing is locked until the plan is accepted.';
  export let initialOccurrenceId='';
  export let initialPartId='';
  export let requestedOccurrenceId='';
  let receivedOccurrenceRequest='';
  $: if(requestedOccurrenceId&&requestedOccurrenceId!==receivedOccurrenceRequest&&draft.occurrences.some(item=>item.id===requestedOccurrenceId)){receivedOccurrenceRequest=requestedOccurrenceId;stopAudition();selectedOccurrenceId=requestedOccurrenceId;}
  export let initialAuditionTarget:'full'|'occurrence'|'part'='part';
  export let onSelectionChange:((selection:PhraseSelection&{revisionId:string;occurrenceId:string;partId:string;allowedChanges:string[];alternatives?:boolean})=>void)|null=null;
  export let dirty = false;
  $: dirty = !readonly && isDirty;
  export let canUndo = true;
  export let onSave: (request: { expectedRevisionId: string; baseCompositionSha256: string; composition: CompositionV3 }) => Promise<void> = async () => {};
  export let onUndo: (request: { expectedRevisionId: string }) => Promise<void> = async () => {};
  export let onAudition: ((request: {
    revisionId: string;
    compositionSha256: string;
    scope: CompositionV3AuditionScope;
    composition: CompositionV3;
  }) => Promise<CompositionV3Audition | void> | CompositionV3Audition | void) | null = null;

  export let onPropose: ((request:PhraseSelection&{expectedRevisionId:string;occurrenceId:string;partId:string;allowedChanges:string[];alternatives?:boolean;message:string})=>Promise<void>) | null = null;
  export let proposalDisabled=false;
  export let constraints:import('$lib/control-api').CompositionConstraint[]=[];
  export let onConstraintChange:((request:{expectedRevisionId:string;constraint:import('$lib/control-api').CompositionConstraint})=>Promise<void>)|null=null;
  let protectionState:'hard_lock'|'soft_lock'|'open'='open';
  let protectionKey='';
  let protectionTimingBasis:'beat_relative'|'rendered_time'='beat_relative';
  $: selectedConstraint=constraints.find(item=>item.occurrenceId===selectedOccurrenceId&&item.partId===selectedPartId);
  $: if(protectionKey!==`${revisionId}:${selectedOccurrenceId}:${selectedPartId}`){protectionKey=`${revisionId}:${selectedOccurrenceId}:${selectedPartId}`;protectionState=selectedConstraint?.state||'open';protectionTimingBasis=selectedConstraint?.timingBasis||'beat_relative';}
  $: hardLocked=selectedConstraint?.state==='hard_lock';
  $: if(selectedConstraint?.state==='soft_lock'&&!selectedConstraint.allowedChanges.includes(variationAxis))variationAxis=selectedConstraint.allowedChanges[0]||'pitch';
  async function saveProtection(){
    if(!onConstraintChange||readonly||savePending||proposalPending||isDirty)return;
    savePending=true;error='';stopAudition();
    try{await onConstraintChange({expectedRevisionId:revisionId,constraint:{occurrenceId:selectedOccurrenceId,partId:selectedPartId,state:protectionState,timingBasis:protectionTimingBasis,allowedChanges:protectionState==='soft_lock'?[variationAxis]:[]}});}
    catch(cause){error=cause instanceof Error?cause.message:String(cause);}
    finally{savePending=false;}
  }
  let musicalRequest='';
  let replacePhrase=false,phraseStart='',phraseEnd='',phraseScopeKey='';
  $: if(occurrence&&phraseScopeKey!==`${revisionId}:${selectedOccurrenceId}:${selectedPartId}:${selectedVoiceId}`){
    phraseScopeKey=`${revisionId}:${selectedOccurrenceId}:${selectedPartId}:${selectedVoiceId}`;
    phraseStart=formatRationalBeat(occurrence.startBeat);
    phraseEnd=formatRationalBeat(addRationalBeatsV3(occurrence.startBeat,occurrence.durationBeats));
  }
  function phraseSelection():PhraseSelection {
    if(!replacePhrase)return {};
    if(!selectedVoiceId)throw new Error('Choose a voice for the replacement phrase.');
    const startBeat=parseRationalBeat(phraseStart,{nonNegative:true}),endBeat=parseRationalBeat(phraseEnd,{positive:true});
    if(BigInt(startBeat.n)*BigInt(endBeat.d)>=BigInt(endBeat.n)*BigInt(startBeat.d))throw new Error('Phrase end must follow phrase start.');
    return {voiceId:selectedVoiceId,startBeat,endBeat};
  }
  $: phraseLocked=replacePhrase&&selectedConstraint?.state==='soft_lock';

  let variationAxis='pitch';
  let suggestionMode:'single'|'alternatives'='single';
  export let requestDirty=false;
  $: requestDirty=!!musicalRequest.trim()||protectionState!==(selectedConstraint?.state||'open');
  let proposalPending=false;
  async function proposeSelectedMusic(){
    if(!onPropose||readonly||hardLocked||proposalDisabled||phraseLocked||proposalPending||isDirty||!musicalRequest.trim())return;
    const message=musicalRequest,expectedRevisionId=revisionId,occurrenceId=selectedOccurrenceId,partId=selectedPartId;
    stopAudition();proposalPending=true;error='';
    try{await onPropose({expectedRevisionId,occurrenceId,partId,allowedChanges:replacePhrase?['pitch','timing','dynamics']:[variationAxis],...phraseSelection(),alternatives:suggestionMode==='alternatives',message});if(!disposed&&revisionId===expectedRevisionId&&musicalRequest===message)musicalRequest='';}
    catch(cause){if(!disposed)error=cause instanceof Error?cause.message:String(cause);}
    finally{proposalPending=false;}
  }
  let draft = structuredClone(composition);
  let receivedRevisionId = revisionId;
  let isDirty = false;
  let selectedOccurrenceId = initialOccurrenceId || composition.occurrences[0]?.id || '';
  let selectedPartId = initialPartId || composition.parts.find(part => part.required)?.id || composition.parts[0]?.id || '';
  let selectedVoiceId = '';
  let newEventKind: CompositionV3Event['kind'] = 'note';
  let allowedEventKinds: CompositionV3Event['kind'][] = [];
  let auditionTarget: 'full' | 'occurrence' | 'part' = initialAuditionTarget;
  let savePending = false;
  let auditionPending = false;
  let error = '';
  let status = '';
  let playing: CompositionV3Audition | null = null;
  let auditionGeneration = 0;
  let transportLease:AudioTransportLease|null=null;
  let disposed = false;
  const playbackId=`rational-composition-${globalThis.crypto.randomUUID()}`;
  onMount(()=>{
    const pausePeer=(event:Event)=>{if((event as CustomEvent).detail?.source!==playbackId)stopAudition();};
    window.addEventListener('service-road:pause-audio',pausePeer);
    return ()=>window.removeEventListener('service-road:pause-audio',pausePeer);
  });

  $: if (revisionId !== receivedRevisionId) {
    stopAudition();
    receivedRevisionId = revisionId;
    draft = structuredClone(composition);
    isDirty = false;
    error = '';
    status = '';
    if (!draft.occurrences.some(item => item.id === selectedOccurrenceId)) selectedOccurrenceId = draft.occurrences[0]?.id ?? '';
    if (!draft.parts.some(item => item.id === selectedPartId)) selectedPartId = draft.parts.find(part => part.required)?.id ?? draft.parts[0]?.id ?? '';
  }
  let selectionNotificationKey='';
  $: if(onSelectionChange&&selectedOccurrenceId&&selectedPartId){
    const key=`${revisionId}:${selectedOccurrenceId}:${selectedPartId}:${hardLocked?'locked':variationAxis}:${suggestionMode}:${replacePhrase}:${selectedVoiceId}:${phraseStart}:${phraseEnd}`;
    if(key!==selectionNotificationKey){selectionNotificationKey=key;try{onSelectionChange({revisionId,occurrenceId:selectedOccurrenceId,partId:selectedPartId,allowedChanges:hardLocked||phraseLocked?[]:replacePhrase?['pitch','timing','dynamics']:[variationAxis],...phraseSelection(),alternatives:suggestionMode==='alternatives'});}catch{onSelectionChange({revisionId,occurrenceId:selectedOccurrenceId,partId:selectedPartId,allowedChanges:[],alternatives:suggestionMode==='alternatives'});}}
  }
  $: occurrence = draft.occurrences.find(item => item.id === selectedOccurrenceId) ?? draft.occurrences[0] ?? null;
  $: part = draft.parts.find(item => item.id === selectedPartId) ?? draft.parts[0] ?? null;
  $: allowedEventKinds = part?.kind === 'percussion' ? ['percussion', 'rest'] : ['note', 'chord', 'rest'];
  $: if (!allowedEventKinds.includes(newEventKind)) newEventKind = allowedEventKinds[0] ?? 'note';
  $: occurrenceVoices = draft.voices.filter(voice => voice.occurrenceId === occurrence?.id);
  $: partVoices = occurrenceVoices.filter(voice => voice.partId === selectedPartId);
  $: if (!partVoices.some(voice => voice.id === selectedVoiceId)) selectedVoiceId = partVoices[0]?.id ?? '';
  $: visibleEvents = draft.events
    .filter(event => event.occurrenceId === occurrence?.id && event.partId === selectedPartId && (!selectedVoiceId || event.voiceId === selectedVoiceId))
    .sort((left, right) => left.startBeat.n / left.startBeat.d - right.startBeat.n / right.startBeat.d || left.id.localeCompare(right.id));
  $: occurrenceEvents = draft.events.filter(event => event.occurrenceId === occurrence?.id);
  $: visibleLyrics = draft.lyrics.flatMap(lyric => lyric.placements
    .filter(placement => placement.occurrenceId === occurrence?.id && placement.partId === selectedPartId)
    .map(placement => ({ lyric, placement })));
  $: currentMeter = draft.meterMap.filter(item => item.atBeat.n / item.atBeat.d <= (occurrence?.startBeat.n ?? 0) / (occurrence?.startBeat.d ?? 1)).at(-1) ?? draft.meterMap[0];
  $: currentTempo = draft.tempoMap.filter(item => item.atBeat.n / item.atBeat.d <= (occurrence?.startBeat.n ?? 0) / (occurrence?.startBeat.d ?? 1)).at(-1) ?? draft.tempoMap[0];
  $: visibleHarmony = draft.harmony.filter(item => item.occurrenceId === occurrence?.id);
  $: visibleGroove = draft.grooveMap.filter(item => item.occurrenceId === occurrence?.id);
  $: visibleMotifs = draft.motifPlacements.filter(item => item.occurrenceId === occurrence?.id);
  $: planMotifs = (((compositionSourcePlanV3(draft) as { musicalPlan?: { motifs?: Array<{ id: string; description?: string }> } } | null)?.musicalPlan?.motifs) ?? []);

  function stopAudition() {
    transportLease?.release();transportLease=null;
    auditionGeneration += 1;
    playing?.stop();
    playing = null;
    auditionPending = false;
  }

  onDestroy(() => {
    disposed = true;
    requestDirty = false;
    stopAudition();
  });

  function setDraft(next: CompositionV3) {
    if(proposalPending||hardLocked)return;
    draft = next;
    isDirty = stableJsonV3(next) !== stableJsonV3(composition);
  }

  function updateEvent(eventId: string, patch: EventPatch) {
    try {
      setDraft(applyCompositionV3Edits(draft, [{ type: 'update', eventId, patch }]));
      error = '';
      status = 'Preview changed. Save creates a new immutable Plan revision.';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  function updateBeat(eventId: string, key: 'startBeat' | 'durationBeats', rawValue: string) {
    try {
      const value = parseRationalBeat(rawValue, key === 'startBeat' ? { nonNegative: true } : { positive: true });
      if (key === 'startBeat') updateEvent(eventId, { startBeat: value });
      else updateEvent(eventId, { durationBeats: value });
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  function updateMidi(eventId: string, rawValue: string) {
    const midi = Number(rawValue);
    if (!Number.isInteger(midi) || midi < 0 || midi > 127) {
      error = 'MIDI pitch must be an integer from 0 to 127.';
      return;
    }
    updateEvent(eventId, { midi });
  }

  function updateChord(eventId: string, rawValue: string) {
    const pitchesMidi = rawValue.split(',').map(value => Number(value.trim()));
    if (pitchesMidi.length < 2 || pitchesMidi.some(value => !Number.isInteger(value) || value < 0 || value > 127)) {
      error = 'Enter two or more MIDI pitches from 0 to 127, separated by commas.';
      return;
    }
    updateEvent(eventId, { pitchesMidi: [...new Set(pitchesMidi)].sort((a, b) => a - b) });
  }

  function updateHitName(eventId: string, rawValue: string) {
    const event = draft.events.find(item => item.id === eventId);
    const hitName = rawValue.trim();
    if (hitName.length > 80 || /[\u0000-\u001f\u007f]/.test(hitName)) {
      error = 'Hit name must be 80 characters or fewer and contain no control characters.';
      return;
    }
    if (!hitName && event?.hitMidi == null) {
      error = 'Keep a hit name or enter a General MIDI hit number.';
      return;
    }
    updateEvent(eventId, { hitName: hitName || undefined });
  }

  function updateHitMidi(eventId: string, rawValue: string) {
    const event = draft.events.find(item => item.id === eventId);
    if (!rawValue.trim()) {
      if (!event?.hitName?.trim()) {
        error = 'Keep a hit name or enter a General MIDI hit number.';
        return;
      }
      updateEvent(eventId, { hitMidi: undefined });
      return;
    }
    const hitMidi = Number(rawValue);
    if (!Number.isInteger(hitMidi) || hitMidi < 0 || hitMidi > 127) {
      error = 'General MIDI hit number must be an integer from 0 to 127.';
      return;
    }
    updateEvent(eventId, { hitMidi });
  }

  function defaultEventVelocity(event: CompositionV3Event) {
    return event.kind === 'chord' ? 82 : 96;
  }

  function updateVelocity(eventId: string, rawValue: string) {
    if (!rawValue.trim()) {
      updateEvent(eventId, { velocity: undefined });
      return;
    }
    const velocity = Number(rawValue);
    if (!Number.isInteger(velocity) || velocity < 1 || velocity > 127) {
      error = 'Intensity must be a MIDI velocity from 1 to 127.';
      return;
    }
    updateEvent(eventId, { velocity });
  }

  function updateKind(eventId: string, rawValue: string) {
    const event = draft.events.find(item => item.id === eventId);
    const eventPart = draft.parts.find(item => item.id === event?.partId);
    if (!event || !eventPart) return;
    const allowed = eventPart.kind === 'percussion' ? ['percussion', 'rest'] : ['note', 'chord', 'rest'];
    if (!allowed.includes(rawValue)) {
      error = 'Choose an event type supported by this part.';
      return;
    }
    if (rawValue === event.kind) return;
    const patch: EventPatch = { kind: rawValue as CompositionV3Event['kind'] };
    if (rawValue === 'rest') {
      patch.midi = undefined;
      patch.pitchesMidi = undefined;
      patch.hitName = undefined;
      patch.hitMidi = undefined;
      patch.velocity = undefined;
    } else if (rawValue === 'note') {
      patch.midi = event.kind === 'chord' ? event.pitchesMidi?.[0] ?? 60 : event.hitMidi ?? event.midi ?? 60;
      patch.pitchesMidi = undefined;
      patch.hitName = undefined;
      patch.hitMidi = undefined;
    } else if (rawValue === 'chord') {
      const base = event.kind === 'note' ? event.midi ?? 60 : event.pitchesMidi?.[0] ?? 60;
      patch.pitchesMidi = base < 127 ? [base, Math.min(127, base + 7)] : [base - 7, base];
      patch.midi = undefined;
      patch.hitName = undefined;
      patch.hitMidi = undefined;
    } else {
      patch.hitName = event.hitName ?? 'snare';
      patch.hitMidi = event.hitMidi ?? 38;
      patch.midi = undefined;
      patch.pitchesMidi = undefined;
    }
    updateEvent(eventId, patch);
  }

  function applyMetadataEdit(edit: CompositionV3Edit) {
    try {
      setDraft(applyCompositionV3Edits(draft, [edit]));
      error = '';
      status = 'Preview changed. Save creates a new immutable Plan revision.';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  function updateEventMotif(eventId: string, motifId: string) {
    updateEvent(eventId, { motifId: motifId || undefined });
  }

  function updateTieGroup(eventId: string, rawValue: string) {
    const event = draft.events.find(item => item.id === eventId);
    if (!event || !['note', 'chord'].includes(event.kind)) return;
    const tieGroupId = rawValue.trim();
    if (tieGroupId && (!tieGroupId.startsWith(`${event.occurrenceId}:`) || !/^[A-Za-z0-9][A-Za-z0-9:_-]{0,191}$/.test(tieGroupId))) {
      error = `Tie group IDs must be valid and begin with ${event.occurrenceId}:.`;
      return;
    }
    applyMetadataEdit({ type: 'update_tie_group', eventId, ...(tieGroupId ? { tieGroupId } : {}) });
  }

  function updateTupletGroupId(eventId: string, rawValue: string) {
    const event = draft.events.find(item => item.id === eventId);
    const groupId = rawValue.trim();
    if (!event?.tuplet) return;
    if (!groupId.startsWith(`${event.occurrenceId}:`) || !/^[A-Za-z0-9][A-Za-z0-9:_-]{0,191}$/.test(groupId)) {
      error = `Tuplet group IDs must be valid and begin with ${event.occurrenceId}:.`;
      return;
    }
    applyMetadataEdit({ type: 'update_tuplet_group', eventId, patch: { groupId } });
  }

  function tupletMembers(event: CompositionV3Event) {
    return draft.events.filter(item => item.occurrenceId === event.occurrenceId && item.tuplet?.groupId === event.tuplet?.groupId)
      .sort((left, right) => left.tuplet!.index - right.tuplet!.index);
  }

  function applyTupletRatio(event: CompositionV3Event, patch: Partial<NonNullable<CompositionV3Event['tuplet']>>) {
    if (!event.tuplet) return;
    const members = tupletMembers(event);
    const actual = patch.actual ?? event.tuplet.actual;
    const normal = patch.normal ?? event.tuplet.normal;
    const unitBeats = patch.unitBeats ?? event.tuplet.unitBeats;
    if (actual !== members.length) {
      error = 'Actual count must match the number of events in this tuplet group.';
      return;
    }
    const durationBeats = scaleRationalBeatV3(unitBeats, { n: normal, d: actual });
    try {
      setDraft(applyCompositionV3Edits(draft, members.map(member => ({
        type: 'update',
        eventId: member.id,
        patch: {
          durationBeats,
          tuplet: { ...member.tuplet!, ...patch }
        }
      }))));
      error = '';
      status = 'Tuplet timing updated in the local preview.';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  function resizeTupletGroup(event: CompositionV3Event, actual: number) {
    if (!event.tuplet) return;
    const group = tupletMembers(event);
    const lane = draft.events.filter(item => item.occurrenceId === event.occurrenceId && item.voiceId === event.voiceId)
      .sort((left, right) => {
        const a = BigInt(left.startBeat.n) * BigInt(right.startBeat.d);
        const b = BigInt(right.startBeat.n) * BigInt(left.startBeat.d);
        return a < b ? -1 : a > b ? 1 : left.id.localeCompare(right.id);
      });
    const firstIndex = lane.findIndex(item => item.id === group[0]?.id);
    const members = lane.slice(firstIndex, firstIndex + actual);
    if (firstIndex < 0 || members.length !== actual || members.some(item => !['note', 'chord'].includes(item.kind)
      || (item.tuplet && item.tuplet.groupId !== event.tuplet!.groupId))) {
      error = 'The tuplet size must include contiguous pitched events in the same voice.';
      return;
    }
    if (members.some((item, index) => index > 0 && !rationalBeatsEqualV3(addRationalBeatsV3(members[index - 1].startBeat, members[index - 1].durationBeats), item.startBeat))) {
      error = 'The resized tuplet needs adjacent events with no gaps.';
      return;
    }
    const nextIds = new Set(members.map(item => item.id));
    const unitBeats = event.tuplet.unitBeats;
    const normal = event.tuplet.normal;
    const durationBeats = scaleRationalBeatV3(unitBeats, { n: normal, d: actual });
    const anchorBeat = group[0].startBeat;
    const edits: CompositionV3Edit[] = [
      ...group.filter(item => !nextIds.has(item.id)).map(item => ({ type: 'update' as const, eventId: item.id, patch: { tuplet: undefined } })),
      ...members.map((item, index) => ({
        type: 'update' as const,
        eventId: item.id,
        patch: {
          startBeat: addRationalBeatsV3(anchorBeat, scaleRationalBeatV3(durationBeats, { n: index, d: 1 })),
          durationBeats,
          tuplet: { ...event.tuplet!, actual, index }
        }
      }))
    ];
    try {
      setDraft(applyCompositionV3Edits(draft, edits));
      error = '';
      status = `Tuplet group now contains ${actual} events.`;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  function updateTupletRatio(eventId: string, key: 'actual' | 'normal', rawValue: string) {
    const event = draft.events.find(item => item.id === eventId);
    if (!event?.tuplet) return;
    const value = Number(rawValue);
    const min = key === 'actual' ? 2 : 1;
    if (!Number.isInteger(value) || value < min || value > 32) {
      error = key === 'actual' ? 'Actual tuplet count must be an integer from 2 to 32.' : 'Normal tuplet count must be an integer from 1 to 32.';
      return;
    }
    if (key === 'actual') resizeTupletGroup(event, value);
    else applyTupletRatio(event, { normal: value });
  }

  function updateTupletIndex(eventId: string, rawValue: string) {
    const event = draft.events.find(item => item.id === eventId);
    if (!event?.tuplet) return;
    const index = Number(rawValue);
    if (!Number.isInteger(index) || index < 0 || index >= event.tuplet.actual) {
      error = `Tuplet index must be from 0 to ${event.tuplet.actual - 1}.`;
      return;
    }
    updateEvent(eventId, { tuplet: { ...event.tuplet, index } });
  }

  function updateTupletUnitBeats(eventId: string, rawValue: string) {
    const event = draft.events.find(item => item.id === eventId);
    if (!event?.tuplet) return;
    try {
      const unitBeats = parseRationalBeat(rawValue, { positive: true });
      applyTupletRatio(event, { unitBeats });
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  function addTripletGroup(eventId: string) {
    const event = draft.events.find(item => item.id === eventId);
    if (!event || !['note', 'chord'].includes(event.kind)) return;
    const lane = draft.events.filter(item => item.occurrenceId === event.occurrenceId && item.voiceId === event.voiceId)
      .sort((left, right) => {
        const a = BigInt(left.startBeat.n) * BigInt(right.startBeat.d);
        const b = BigInt(right.startBeat.n) * BigInt(left.startBeat.d);
        return a < b ? -1 : a > b ? 1 : left.id.localeCompare(right.id);
      });
    const startIndex = lane.findIndex(item => item.id === eventId);
    const members = lane.slice(startIndex, startIndex + 3);
    if (members.length !== 3 || members.some(item => !['note', 'chord'].includes(item.kind) || item.tuplet)) {
      error = 'A 3:2 group needs the selected note and the next two ungrouped pitched events in the same voice.';
      return;
    }
    const firstDuration = members[0].durationBeats;
    if (members.some(item => !rationalBeatsEqualV3(item.durationBeats, firstDuration))) {
      error = 'The three tuplet events must have equal durations before grouping.';
      return;
    }
    for (let index = 1; index < members.length; index += 1) {
      if (!rationalBeatsEqualV3(addRationalBeatsV3(members[index - 1].startBeat, members[index - 1].durationBeats), members[index].startBeat)) {
        error = 'The three tuplet events must be consecutive with no gap.';
        return;
      }
    }
    const groupId = `${event.occurrenceId}:edit:tuplet-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`;
    const unitBeats = scaleRationalBeatV3(firstDuration, { n: 3, d: 2 });
    try {
      setDraft(applyCompositionV3Edits(draft, members.map((member, index) => ({
        type: 'update', eventId: member.id,
        patch: { tuplet: { groupId, actual: 3, normal: 2, index, unitBeats } }
      }))));
      error = '';
      status = 'Three adjacent events are grouped as a 3:2 tuplet.';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  function removeTupletGroup(eventId: string) {
    const event = draft.events.find(item => item.id === eventId);
    if (!event?.tuplet) return;
    const groupId = event.tuplet.groupId;
    const edits: CompositionV3Edit[] = draft.events
      .filter(item => item.occurrenceId === event.occurrenceId && item.tuplet?.groupId === groupId)
      .map(item => ({ type: 'update', eventId: item.id, patch: { tuplet: undefined } }));
    try {
      setDraft(applyCompositionV3Edits(draft, edits));
      error = '';
      status = 'Tuplet grouping removed from the preview.';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  function updateHarmonyText(harmonyId: string, key: 'symbol' | 'role', value: string) {
    applyMetadataEdit({ type: 'update_harmony', harmonyId, patch: { [key]: value } });
  }

  function updateHarmonyMidi(harmonyId: string, key: 'bassMidi', rawValue: string) {
    if (!rawValue.trim()) {
      applyMetadataEdit({ type: 'update_harmony', harmonyId, patch: { [key]: undefined } });
      return;
    }
    const midi = Number(rawValue);
    if (!Number.isInteger(midi) || midi < 0 || midi > 127) {
      error = 'Harmony MIDI pitch must be an integer from 0 to 127.';
      return;
    }
    applyMetadataEdit({ type: 'update_harmony', harmonyId, patch: { [key]: midi } });
  }

  function updateHarmonyVoicing(harmonyId: string, rawValue: string) {
    if (!rawValue.trim()) {
      applyMetadataEdit({ type: 'update_harmony', harmonyId, patch: { voicingMidi: undefined } });
      return;
    }
    const voicingMidi = rawValue.split(',').map(value => Number(value.trim()));
    if (voicingMidi.length < 2 || voicingMidi.length > 32 || voicingMidi.some(value => !Number.isInteger(value) || value < 0 || value > 127)
      || voicingMidi.some((value, index) => index > 0 && value <= voicingMidi[index - 1])) {
      error = 'Enter 2–32 strictly ascending MIDI pitches from 0 to 127.';
      return;
    }
    applyMetadataEdit({ type: 'update_harmony', harmonyId, patch: { voicingMidi } });
  }

  function updateGroove(occurrenceId: string, atBeat: RationalBeat, key: 'subdivisionBeats' | 'longShortRatio', rawValue: string) {
    try {
      const value = parseRationalBeat(rawValue, { positive: true });
      applyMetadataEdit({ type: 'update_groove', occurrenceId, atBeat, patch: { [key]: value } });
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  function updateMotifRelation(motifId: string, occurrenceId: string, startBeat: RationalBeat, relation: string) {
    if (!['introduce', 'repeat', 'return', 'variation', 'development'].includes(relation)) {
      error = 'Choose a valid relationship to the motif.';
      return;
    }
    applyMetadataEdit({ type: 'update_motif_placement', motifId, occurrenceId, startBeat, patch: { relation: relation as 'introduce' | 'repeat' | 'return' | 'variation' | 'development' } });
  }

  function updateMotifEventIds(motifId: string, occurrenceId: string, startBeat: RationalBeat, rawValue: string) {
    const eventIds = rawValue.split(',').map(value => value.trim()).filter(Boolean);
    applyMetadataEdit({ type: 'update_motif_placement', motifId, occurrenceId, startBeat, patch: { eventIds } });
  }

  function updatePart(eventId: string, partId: string) {
    const targetEvent = draft.events.find(event => event.id === eventId);
    const targetPart = draft.parts.find(item => item.id === partId);
    if (targetEvent && targetEvent.kind !== 'rest' && targetPart
      && ((targetEvent.kind === 'percussion') !== (targetPart.kind === 'percussion'))) {
      error = 'A pitched event must stay on a pitched or vocal part; percussion hits must stay on a percussion part.';
      return;
    }
    const nextVoice = occurrenceVoices.find(voice => voice.partId === partId);
    if (!nextVoice) {
      error = 'That part has no voice in this occurrence.';
      return;
    }
    updateEvent(eventId, { partId, voiceId: nextVoice.id });
  }

  function updateVoice(eventId: string, voiceId: string) {
    const nextVoice = occurrenceVoices.find(voice => voice.id === voiceId);
    if (!nextVoice) return;
    const targetEvent = draft.events.find(event => event.id === eventId);
    if (targetEvent && targetEvent.kind !== 'rest'
      && ((targetEvent.kind === 'percussion') !== (nextVoice.kind === 'percussion'))) {
      error = 'Choose a voice that supports this event type.';
      return;
    }
    updateEvent(eventId, { voiceId: nextVoice.id, partId: nextVoice.partId });
  }

  function removeEvent(eventId: string) {
    try {
      setDraft(applyCompositionV3Edits(draft, [{ type: 'remove', eventId }]));
      error = '';
      status = 'Event removed from the local preview. Save validates the complete arrangement.';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  function newEventId() {
    const unique = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return `${selectedOccurrenceId}:edit:${unique}`;
  }

  function addEvent() {
    if (!occurrence || !part || !selectedVoiceId || readonly) return;
    const id = newEventId();
    const durationBeats = occurrence.durationBeats.n / occurrence.durationBeats.d < 0.25
      ? structuredClone(occurrence.durationBeats)
      : { n: 1, d: 4 };
    const common = { id, occurrenceId: occurrence.id, partId: part.id, voiceId: selectedVoiceId, startBeat: structuredClone(occurrence.startBeat), durationBeats };
    const event: CompositionV3Event = newEventKind === 'percussion'
      ? { ...common, kind: 'percussion', hitName: 'kick', hitMidi: 36 }
      : newEventKind === 'chord'
        ? { ...common, kind: 'chord', pitchesMidi: [60, 64, 67] }
        : newEventKind === 'rest'
          ? { ...common, kind: 'rest' }
          : { ...common, kind: 'note', midi: 60 };
    try {
      setDraft(applyCompositionV3Edits(draft, [{ type: 'add', event }]));
      error = '';
      status = 'New event added to the local preview. Set its timing and save to validate.';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  async function saveDraft() {
    if (readonly || proposalPending || savePending || !isDirty) return;
    savePending = true;
    error = '';
    status = '';
    try {
      const baseCompositionSha256 = await sha256HexV3(composition);
      await onSave({ expectedRevisionId: revisionId, baseCompositionSha256, composition: structuredClone(draft) });
      status = 'Saved as a new Plan revision.';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      savePending = false;
    }
  }

  async function undoSavedRevision() {
    if (readonly || proposalPending || savePending || !canUndo) return;
    savePending = true;
    error = '';
    status = '';
    try {
      await onUndo({ expectedRevisionId: revisionId });
      status = 'The previous immutable Plan revision is now current.';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      savePending = false;
    }
  }

  function auditionScope(): CompositionV3AuditionScope {
    if (auditionTarget === 'part') return { kind: 'part', partId: selectedPartId, occurrenceId: selectedOccurrenceId };
    if (auditionTarget === 'occurrence') return { kind: 'occurrence', occurrenceId: selectedOccurrenceId };
    return { kind: 'full' };
  }

  async function audition() {
    if (auditionPending) return;
    if (playing) {
      stopAudition();
      status = 'Symbolic local audition stopped.';
      return;
    }
    const lease=getAudioTransport().claim(playbackId,{stop:stopAudition});
    if(!lease?.isCurrent()){error=capturePlaybackMessage;return;}
    transportLease=lease;
    auditionPending = true;
    const generation = ++auditionGeneration;
    error = '';
    const scope = auditionScope();
    try {
      const compositionSha256 = await sha256HexV3(draft);
      if (disposed || generation !== auditionGeneration) return;
      let controller: CompositionV3Audition;
      if (onAudition) {
        const suppliedController = await onAudition({ revisionId, compositionSha256, scope, composition: structuredClone(draft) });
        controller = suppliedController ?? { stop() {} };
      } else {
        controller = await startCompositionV3Audition(draft, scope, () => !disposed && generation === auditionGeneration && lease.isCurrent());
      }
      if (disposed || generation !== auditionGeneration) {
        controller.stop();
        return;
      }
      playing = controller;
      status = 'Symbolic local audition is playing.';
      void controller.finished?.then(() => {
        if (playing !== controller) return;
        playing = null;
        lease.release();if(transportLease===lease)transportLease=null;
        status = 'Symbolic local audition finished.';
      });
    } catch (cause) {
      if (!disposed && generation === auditionGeneration) error = cause instanceof Error ? cause.message : String(cause);
      lease.release();if(transportLease===lease)transportLease=null;
    } finally {
      if (generation === auditionGeneration) auditionPending = false;
    }
  }
</script>

<section class="rational-composition" class:compact aria-label="Editable composition">
  <header class="composition-header">
    <div>
      <p class="eyebrow">COMPOSITION</p>
      <h2>{compact ? 'Written music' : 'Your composition'}</h2>
      <p class="summary">{draft.parts.length} parts · {formatRationalBeat(draft.durationBeats)} beats</p>
      <p class="summary">Synthesized score sketch. This is not a rendered recording.</p>
    </div>
    <div class="actions">
      <button class="secondary" on:click={audition} disabled={auditionPending}>
        {auditionPending ? 'Preparing…' : playing ? 'Stop sketch' : 'Play score sketch'}
      </button>

    </div>
  </header>

  {#if readonly}
    <p class="review-note">{readonlyReason}</p>
  {/if}

  <details class="score-editing" open={!compact}><summary>Notes &amp; detailed editing</summary>
    <div class="actions">      <button class="secondary" on:click={undoSavedRevision} disabled={readonly || proposalPending || savePending || !canUndo}>Undo saved edit</button>
      <button class="primary" on:click={saveDraft} disabled={readonly || proposalPending || savePending || !isDirty}>{savePending ? 'Saving…' : 'Save revision'}</button>
    </div>
  {#if onConstraintChange && !readonly}
    <div class="musical-protection">
      <label>Protect {part?.name} in {occurrence?.name}
        <select bind:value={protectionState} disabled={savePending||proposalPending||isDirty}><option value="open">Open to changes</option><option value="soft_lock">Soft lock: vary only the selected quality</option><option value="hard_lock">Hard lock: keep this score exact</option></select>
      </label>
      <label>Timing protection
        <select bind:value={protectionTimingBasis} disabled={savePending||proposalPending||isDirty}><option value="beat_relative">Musical beats and local tempo</option><option value="rendered_time">Playback time, including earlier tempo changes</option></select>
      </label>
      <p>These rules protect written notes and timing. Instrument choices and recorded-audio locks are separate.</p>
      <p>Saved protection without a timing choice keeps its musical beat positions and local tempo. Playback-time protection also holds its absolute start and end on the shared performance timeline.</p>
      <button on:click={saveProtection} disabled={savePending||proposalPending||isDirty||(protectionState===(selectedConstraint?.state||'open')&&protectionTimingBasis===(selectedConstraint?.timingBasis||'beat_relative'))}>Save protection</button>
      <p>{hardLocked?'Unlock and save the protection change before editing this part.':selectedConstraint?.state==='soft_lock'?`Only ${selectedConstraint.allowedChanges.join(', ')} may change. Other musical details are protected.`:'This part is open. Suggestions still obey the selected variation scope.'}</p>
    </div>
  {/if}

  {#if onPropose && !readonly}
    <div class="musical-request">
      {#if replacePhrase}<p>Phrase replacement may change notes, rhythm and dynamics within the fixed range.</p>{:else}<label>What may change?<select bind:value={variationAxis} disabled={proposalPending || proposalDisabled}><option value="pitch">Notes and chord pitches</option><option value="timing">Rhythm and note lengths</option><option value="dynamics">Dynamics</option></select></label>{/if}
      <label>Suggestions<select bind:value={suggestionMode} disabled={proposalPending||proposalDisabled}><option value="single">One musical suggestion</option><option value="alternatives">A/B/C score alternatives</option></select></label>
      <label>Discuss this part in this section
        <textarea bind:value={musicalRequest} maxlength="4000" placeholder="Keep the rhythm, but make this melody fall at the end." disabled={proposalPending || proposalDisabled}></textarea>
      </label>
      <p>{occurrence?.name} · {part?.name}. Review and audition the suggestion before applying it. Other parts and sections stay unchanged.</p>
      {#if isDirty}<p>Save or undo your note edits before requesting a suggestion.</p>{/if}
      <button on:click={proposeSelectedMusic} disabled={hardLocked || phraseLocked || proposalPending || proposalDisabled || isDirty || !musicalRequest.trim()}>{proposalPending ? 'Preparing musical suggestion…' : suggestionMode==='alternatives'?'Suggest A/B/C':'Suggest a change'}</button>
    </div>
  {/if}

  <p class="plan-note">{planNote}</p>

  <div class="selectors">
    <label>Occurrence
      <select bind:value={selectedOccurrenceId}>
        {#each draft.occurrences as item (item.id)}
          <option value={item.id}>{item.name}</option>
        {/each}
      </select>
    </label>
    <label>Part
      <select bind:value={selectedPartId}>
        {#each draft.parts as item (item.id)}
          <option value={item.id}>{item.name} · {item.role}</option>
        {/each}
      </select>
    </label>
    <label>Voice
      <select bind:value={selectedVoiceId}>
        {#each partVoices as item (item.id)}
          <option value={item.id}>{item.name}</option>
        {/each}
      </select>
    </label>
    <label>Audition scope
      <select bind:value={auditionTarget}>
        <option value="part">Selected part</option>
        <option value="occurrence">Selected occurrence</option>
        <option value="full">Full arrangement</option>
      </select>
    </label>
    <label>New event
      <select bind:value={newEventKind} disabled={readonly || hardLocked || proposalPending}>
        {#each allowedEventKinds as kind (kind)}
          <option value={kind}>{kind === 'percussion' ? 'Percussion hit' : kind === 'chord' ? 'Chord' : kind === 'rest' ? 'Rest' : 'Note'}</option>
        {/each}
      </select>
    </label>
    <button class="secondary add" on:click={addEvent} disabled={readonly || !selectedVoiceId}>Add event</button>
  </div>

  {#if occurrence && part}
    <div class="timing-strip">
      <span><strong>{occurrence.name}</strong></span>
      <span>Start {formatRationalBeat(occurrence.startBeat)}</span>
      <span>Length {formatRationalBeat(occurrence.durationBeats)} beats</span>
      <span>{currentMeter?.numerator}/{currentMeter?.denominator}</span>
      <span>{currentTempo?.bpm} BPM</span>
    </div>
  {/if}

  {#if onPropose && !readonly}
    <section class="selectors" aria-label="Phrase authoring selection">
      <label><span>Compose new notes, rests and chords</span><input type="checkbox" bind:checked={replacePhrase} disabled={proposalPending || isDirty || hardLocked || part?.kind==='percussion'} /></label>
      {#if replacePhrase}
        <label>Phrase start (absolute beat)<input aria-label="Phrase start beat" bind:value={phraseStart} disabled={proposalPending}/></label>
        <label>Phrase end (absolute beat)<input aria-label="Phrase end beat" bind:value={phraseEnd} disabled={proposalPending}/></label>
        <p class="summary">The selected voice and beat range will be replaced together. Describe the new phrase above, then request one suggestion or A/B/C alternatives. Review before applying; Undo restores the previous revision.</p>
        {#if phraseLocked}<p role="alert">Save an explicit unlock before replacing this protected phrase.</p>{/if}
      {/if}
    </section>
  {/if}

  <section class="composition-metadata" aria-label="Authored musical detail">
    {#if visibleHarmony.length}
      <div class="metadata-card">
        <h3>Harmony · {occurrence?.name}</h3>
        {#each visibleHarmony as item (item.id)}
          <div class="metadata-row">
            <div class="fixed-timing">Beat {formatRationalBeat(item.startBeat)} · {formatRationalBeat(item.durationBeats)} beats</div>
            <div class="metadata-fields">
              <label>Symbol <input aria-label="Harmony symbol" value={item.symbol} disabled={readonly || hardLocked || proposalPending} maxlength="120" on:input={(event) => updateHarmonyText(item.id, 'symbol', event.currentTarget.value)} /></label>
              <label>Role <input aria-label="Harmony role" value={item.role} disabled={readonly || hardLocked || proposalPending} maxlength="160" on:input={(event) => updateHarmonyText(item.id, 'role', event.currentTarget.value)} /></label>
              <label>Bass MIDI <input aria-label="Harmony bass MIDI" type="number" min="0" max="127" value={item.bassMidi ?? ''} disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateHarmonyMidi(item.id, 'bassMidi', event.currentTarget.value)} /></label>
              <label>Voicing MIDI <input aria-label="Harmony voicing MIDI pitches" value={(item.voicingMidi ?? []).join(', ')} disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateHarmonyVoicing(item.id, event.currentTarget.value)} /></label>
            </div>
          </div>
        {/each}
      </div>
    {/if}

    {#if visibleGroove.length}
      <div class="metadata-card">
        <h3>Groove · {occurrence?.name}</h3>
        {#each visibleGroove as item, index (`${item.atBeat.n}/${item.atBeat.d}-${index}`)}
          <div class="metadata-row">
            <div class="fixed-timing">Starts at beat {formatRationalBeat(item.atBeat)}</div>
            <div class="metadata-fields">
              <label>Subdivision in beats <input aria-label="Groove subdivision beats" value={formatRationalBeat(item.subdivisionBeats)} disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateGroove(item.occurrenceId, item.atBeat, 'subdivisionBeats', event.currentTarget.value)} /></label>
              <label>Long:short ratio <input aria-label="Groove long short ratio" value={formatRationalBeat(item.longShortRatio)} disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateGroove(item.occurrenceId, item.atBeat, 'longShortRatio', event.currentTarget.value)} /></label>
            </div>
          </div>
        {/each}
      </div>
    {/if}

    {#if visibleMotifs.length}
      <div class="metadata-card">
        <h3>Motif placement · {occurrence?.name}</h3>
        {#each visibleMotifs as item (JSON.stringify([item.motifId,item.occurrenceId,item.startBeat.n,item.startBeat.d]))}
          <div class="metadata-row">
            <div class="fixed-timing">{planMotifs.find(motif => motif.id === item.motifId)?.description ?? item.motifId} · beat {formatRationalBeat(item.startBeat)} · {formatRationalBeat(item.durationBeats)} beats</div>
            <div class="metadata-fields">
              <label>Relationship
                <select aria-label="Motif relationship" value={item.relation} disabled={readonly || hardLocked || proposalPending} on:change={(event) => updateMotifRelation(item.motifId, item.occurrenceId, item.startBeat, event.currentTarget.value)}>
                  <option value="introduce">Introduce</option><option value="repeat">Repeat</option><option value="return">Return</option><option value="variation">Variation</option><option value="development">Development</option>
                </select>
              </label>
              <label>Event IDs in this occurrence <input aria-label="Motif event IDs" value={item.eventIds.join(', ')} disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateMotifEventIds(item.motifId, item.occurrenceId, item.startBeat, event.currentTarget.value)} /></label>
            </div>
            {#if occurrenceEvents.length}
              <small class="event-id-hint">Available: {occurrenceEvents.map(event => `${event.id} (${draft.parts.find(candidate => candidate.id === event.partId)?.name ?? event.partId})`).join(' · ')}</small>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  </section>

  <div class="event-list" role="table" aria-label="Composition events">
    <div class="event-row event-heading" role="row">
      <span>Part / voice</span><span>Start beat</span><span>Duration</span><span>Event / sound</span><span></span>
    </div>
    {#each visibleEvents as item (item.id)}
      <div class="event-row" role="row">
        <div class="lane-selectors">
          <select aria-label="Event part" value={item.partId} disabled={readonly || hardLocked || proposalPending} on:change={(event) => updatePart(item.id, event.currentTarget.value)}>
            {#each draft.parts.filter(candidate => item.kind === 'rest' || ((item.kind === 'percussion') === (candidate.kind === 'percussion'))) as available (available.id)}
              <option value={available.id}>{available.name}</option>
            {/each}
          </select>
          <select aria-label="Event voice" value={item.voiceId} disabled={readonly || hardLocked || proposalPending} on:change={(event) => updateVoice(item.id, event.currentTarget.value)}>
            {#each occurrenceVoices.filter(voice => voice.partId === item.partId && (item.kind === 'rest' || ((item.kind === 'percussion') === (voice.kind === 'percussion')))) as available (available.id)}
              <option value={available.id}>{available.name}</option>
            {/each}
          </select>
        </div>
        <input aria-label="Event start beat" value={formatRationalBeat(item.startBeat)} disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateBeat(item.id, 'startBeat', event.currentTarget.value)} />
        <input aria-label="Event duration beats" value={formatRationalBeat(item.durationBeats)} disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateBeat(item.id, 'durationBeats', event.currentTarget.value)} />
        <div class="sound-controls">
          <label class="sound-field">Type
            <select aria-label="Event type" value={item.kind} disabled={readonly || hardLocked || proposalPending} on:change={(event) => updateKind(item.id, event.currentTarget.value)}>
              {#if draft.parts.find(candidate => candidate.id === item.partId)?.kind === 'percussion'}
                <option value="percussion">Percussion hit</option><option value="rest">Rest</option>
              {:else}
                <option value="note">Note</option><option value="chord">Chord</option><option value="rest">Rest</option>
              {/if}
            </select>
          </label>
          {#if item.kind === 'note'}
            <label class="sound-field">MIDI pitch <input aria-label="MIDI pitch" type="number" min="0" max="127" value={item.midi} disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateMidi(item.id, event.currentTarget.value)} /></label>
          {:else if item.kind === 'chord'}
            <label class="sound-field">Chord pitches <input aria-label="Chord MIDI pitches" value={(item.pitchesMidi ?? []).join(', ')} disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateChord(item.id, event.currentTarget.value)} /></label>
          {:else if item.kind === 'percussion'}
            <label class="sound-field">Hit name <input aria-label="Percussion hit name" value={item.hitName ?? ''} maxlength="80" disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateHitName(item.id, event.currentTarget.value)} /></label>
            <label class="sound-field">GM hit <input aria-label="General MIDI percussion note" type="number" min="0" max="127" value={item.hitMidi ?? ''} disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateHitMidi(item.id, event.currentTarget.value)} /></label>
          {:else}
            <span class="sound-label rest">Rest</span>
          {/if}
          {#if item.kind !== 'rest'}
            <label class="sound-field intensity-field">Intensity
              <input aria-label="Event intensity MIDI velocity" type="number" min="1" max="127" step="1" value={item.velocity ?? defaultEventVelocity(item)} disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateVelocity(item.id, event.currentTarget.value)} />
              <small>MIDI velocity 1–127 · default {defaultEventVelocity(item)}</small>
            </label>
          {/if}
          <details class="event-metadata">
            <summary>Structure</summary>
            <div class="metadata-fields">
              <label>Motif
                <select aria-label="Event motif" value={item.motifId ?? ''} disabled={readonly || hardLocked || proposalPending} on:change={(event) => updateEventMotif(item.id, event.currentTarget.value)}>
                  <option value="">No motif</option>
                  {#each planMotifs as motif (motif.id)}
                    <option value={motif.id}>{motif.description ?? motif.id}</option>
                  {/each}
                </select>
              </label>
              {#if item.kind === 'note' || item.kind === 'chord'}
                <label>Tie group ID <input aria-label="Tie group ID" value={item.tieGroupId ?? ''} disabled={readonly || hardLocked || proposalPending} maxlength="192" on:input={(event) => updateTieGroup(item.id, event.currentTarget.value)} /></label>
              {/if}
              {#if item.tuplet}
                <label>Tuplet group ID <input aria-label="Tuplet group ID" value={item.tuplet.groupId} disabled={readonly || hardLocked || proposalPending} maxlength="192" on:input={(event) => updateTupletGroupId(item.id, event.currentTarget.value)} /></label>
                <label>Actual count <input aria-label="Tuplet actual count" type="number" min="2" max="32" value={item.tuplet.actual} disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateTupletRatio(item.id, 'actual', event.currentTarget.value)} /></label>
                <label>Normal count <input aria-label="Tuplet normal count" type="number" min="1" max="32" value={item.tuplet.normal} disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateTupletRatio(item.id, 'normal', event.currentTarget.value)} /></label>
                <label>Member index <input aria-label="Tuplet member index" type="number" min="0" max={item.tuplet.actual - 1} value={item.tuplet.index} disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateTupletIndex(item.id, event.currentTarget.value)} /></label>
                <label>Unit beats <input aria-label="Tuplet unit beats" value={formatRationalBeat(item.tuplet.unitBeats)} disabled={readonly || hardLocked || proposalPending} on:input={(event) => updateTupletUnitBeats(item.id, event.currentTarget.value)} /></label>
                <button class="secondary compact" disabled={readonly || hardLocked || proposalPending} on:click={() => removeTupletGroup(item.id)}>Remove tuplet group</button>
              {:else if item.kind === 'note' || item.kind === 'chord'}
                <button class="secondary compact" disabled={readonly || hardLocked || proposalPending} on:click={() => addTripletGroup(item.id)}>Group next 3 as 3:2</button>
              {/if}
            </div>
          </details>
        </div>
        <button class="remove" aria-label={`Remove event ${item.id}`} disabled={readonly || hardLocked || proposalPending} on:click={() => removeEvent(item.id)}>×</button>
      </div>
    {:else}
      <p class="empty">No events in this selection.</p>
    {/each}
  </div>

  {#if visibleLyrics.length}
    <section class="lyrics" aria-label="Reviewed lyric placements">
      <h3>Reviewed lyrics</h3>
      {#each visibleLyrics as item (`${item.lyric.referenceId}-${item.placement.textStart}`)}
        <p>{item.lyric.text.slice(item.placement.textStart, item.placement.textEnd)}</p>
      {/each}
      <small>Lyrics stay verbatim. Change their source or placement in the source Plan.</small>
    </section>
  {/if}

  </details>
  {#if error}<p class="message error" role="alert">{error}</p>{/if}
  {#if status}<p class="message" role="status">{status}</p>{/if}
</section>

<style>
  .score-editing{min-width:0;border-top:1px solid var(--line,#363641);padding-top:10px}.score-editing>summary{cursor:pointer;padding:7px 0}.score-editing[open]{display:grid;gap:16px}.compact .composition-header h2{font-size:18px}.compact .composition-header .eyebrow{display:none}

  .rational-composition { --text-primary: var(--text); --text-muted: var(--text-subtle); --border: var(--line); --panel-subtle: var(--panel-2); display: grid; gap: 16px; color: var(--text-primary, #f3f0ea); }
  .composition-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; }
  .eyebrow { margin: 0 0 5px; color: var(--text-muted, #9d9b96); font-size: 10px; font-weight: 700; letter-spacing: .14em; }
  h2 { margin: 0; font-size: 20px; font-weight: 650; }
  .summary, .review-note { margin: 6px 0 0; color: var(--text-muted, #a6a39e); font-size: 12px; }
  .review-note { padding: 9px 11px; border-left: 2px solid #cbb88d; background: rgb(203 184 141 / 8%); }
  .plan-note { margin: 0; color: var(--text-muted, #a6a39e); font-size: 12px; }
  .actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 7px; }
  button, select, input { font: inherit; }
  button { min-height: 34px; border: 1px solid var(--border, #36383b); border-radius: 7px; padding: 0 11px; color: inherit; background: var(--panel, #1d1f21); cursor: pointer; }
  button:disabled, select:disabled, input:disabled { opacity: .52; cursor: default; }
  button.primary { border-color: #b99c65; color: #171615; background: #d0b47d; font-weight: 700; }
  button.secondary:hover:not(:disabled) { border-color: #787b7f; }
  .selectors { display: flex; align-items: end; flex-wrap: wrap; gap: 10px; padding: 12px; border: 1px solid var(--border, #36383b); border-radius: 9px; background: var(--panel-subtle, #191b1d); }
  .selectors label { display: grid; gap: 5px; color: var(--text-muted, #aaa7a1); font-size: 11px; }
  select, input { min-width: 92px; height: 32px; border: 1px solid var(--border, #36383b); border-radius: 6px; padding: 0 8px; color: var(--text-primary, #f3f0ea); background: var(--panel, #1d1f21); }
  .selectors select { min-width: 170px; }
  .selectors .add { margin-left: auto; }
  .timing-strip { display: flex; flex-wrap: wrap; gap: 8px 16px; color: var(--text-muted, #aaa7a1); font-size: 11px; }
  .timing-strip strong { color: var(--text-primary, #f3f0ea); }
  .composition-metadata { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 360px), 1fr)); gap: 10px; }
  .metadata-card { display: grid; gap: 9px; padding: 12px; border: 1px solid var(--border, #36383b); border-radius: 9px; background: var(--panel-subtle, #191b1d); }
  .metadata-card h3 { margin: 0; font-size: 12px; }
  .metadata-row { display: grid; gap: 8px; padding-top: 8px; border-top: 1px solid var(--border, #303235); }
  .metadata-row:first-of-type { padding-top: 0; border-top: 0; }
  .fixed-timing, .event-id-hint { color: var(--text-muted, #96938d); font-size: 11px; }
  .metadata-fields { display: flex; flex-wrap: wrap; align-items: end; gap: 8px; }
  .metadata-fields label { display: grid; flex: 1 1 130px; gap: 4px; min-width: 110px; color: var(--text-muted, #aaa7a1); font-size: 10px; }
  .metadata-fields input, .metadata-fields select { width: 100%; min-width: 90px; }
  .event-id-hint { line-height: 1.5; }
  .event-list { overflow-x: auto; border: 1px solid var(--border, #36383b); border-radius: 9px; }
  .event-row { min-width: 800px; display: grid; grid-template-columns: minmax(150px, 1.1fr) 105px 105px minmax(310px, 1.6fr) 34px; gap: 8px; align-items: center; padding: 8px 10px; border-top: 1px solid var(--border, #303235); }
  .event-row:first-child { border-top: 0; }
  .event-heading { color: var(--text-muted, #aaa7a1); font-size: 10px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; }
  .lane-selectors { display: grid; gap: 4px; }
  .lane-selectors select { width: 100%; min-width: 120px; height: 28px; font-size: 11px; }
  .event-row > input { width: 100%; min-width: 70px; }
  .sound-controls { display: flex; align-items: end; flex-wrap: wrap; gap: 6px 9px; }
  .sound-field { display: grid; gap: 4px; min-width: 78px; color: var(--text-muted, #aaa7a1); font-size: 10px; }
  .sound-field input, .sound-field select { min-width: 75px; width: 100%; }
  .sound-field select { min-width: 108px; }
  .intensity-field small { color: var(--text-muted, #96938d); font-size: 9px; line-height: 1.3; }
  .sound-label { color: var(--text-primary, #f3f0ea); font-size: 12px; }
  .sound-label.rest { color: var(--text-muted, #888a8e); font-style: italic; }
  .event-metadata { flex: 1 0 100%; padding-top: 4px; color: var(--text-muted, #aaa7a1); font-size: 10px; }
  .event-metadata summary { width: fit-content; cursor: pointer; }
  .event-metadata .metadata-fields { padding: 8px 2px 2px; }
  .compact { min-height: 30px; font-size: 10px; }
  .remove { width: 30px; min-height: 28px; padding: 0; color: var(--danger); font-size: 20px; }
  .empty { padding: 8px 12px; color: var(--text-muted, #999); font-size: 12px; }
  .lyrics { padding: 12px; border-radius: 9px; background: var(--panel-subtle, #191b1d); }
  .lyrics h3 { margin: 0 0 8px; font-size: 12px; }
  .lyrics p { margin: 0; white-space: pre-wrap; }
  .lyrics small { display: block; margin-top: 7px; color: var(--text-muted, #96938d); }
  .message { margin: 0; color: var(--text-muted, #b4b0a8); font-size: 12px; }
  .message.error { color: var(--danger); }
  @media (max-width: 760px) { .composition-header { flex-direction: column; } .actions { justify-content: flex-start; } }
</style>
