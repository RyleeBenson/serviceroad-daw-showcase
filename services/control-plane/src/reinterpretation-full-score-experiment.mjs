/** Isolated private transmission experiment. All written events are serialized,
 * but no acoustic adherence, native voice semantics or exact performance is qualified. */
import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid, validateGenerationInput } from './domain.mjs';
import { NATIVE_SONG_STYLE_POLICY, stylePolicyLimit } from './request-style-policy.mjs';
import { selectReinterpretationDraft } from './composition-reinterpretation-draft.mjs';
import { renderFullScoreAbc } from './composition-full-score-abc.mjs';
import { createScoreRealizationSnapshot } from './score-realization-snapshot.mjs';
import { assertReinterpretationGeneration, assertReinterpretationPerformanceDirection } from './conversation-reinterpretation-recording.mjs';

export const FULL_SCORE_EXPERIMENT_MODE = 'complete_score_experiment';
export const FULL_SCORE_EXPERIMENT_PROJECTION = 'full-score-reinterpretation-experiment-v1';
export const FULL_SCORE_EXPERIMENT_COVERAGE = 'full-score-experiment-coverage-v1';
const hash = value => sha256Hex(stableJson(value)), clone = value => structuredClone(value);
const same = (a,b) => stableJson(a ?? null) === stableJson(b ?? null);
const sameId = (a,b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = message => { throw new HttpError(409,'full_score_experiment_unavailable',message); };
const bounded = (value,max,label) => {
 if(typeof value !== 'string' || !value.trim() || value.length>max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) fail(`Use bounded ${label}; nothing was truncated.`);
 return value;
};
const beat = b => `${b.n}/${b.d}`;
const compareBeat = (a,b) => { const d=BigInt(a.n)*BigInt(b.d)-BigInt(b.n)*BigInt(a.d); return d<0n?-1:d>0n?1:0; };

function originalDraft(selected,parentDocument) {
 let original=selected.draft; const seen=new Set();
 while(original.editSource){
  if(seen.has(original.id)) fail('The saved alternative edit ancestry is cyclic.');
  seen.add(original.id);
  original=selectReinterpretationDraft(parentDocument,{draftId:original.editSource.draftId,materialSha256:original.editSource.materialSha256}).draft;
 }
 return original;
}
function unsupportedChanges(original,selected) {
 const before=original.composition, after=selected.document.composition;
 const reject = detail => { throw new HttpError(409,'reinterpretation_edit_not_transmitted',`${detail} changed, but this experiment has no exact transmission for that control. The edit remains saved; no recording was requested as though it performed the edit.`); };
 const eventFields=new Set(['id','partId','voiceId','occurrenceId','kind','midi','pitchesMidi','hitMidi','hitName','startBeat','durationBeats','tieGroupId']);
 const old=new Map(before.events.map(e=>[e.id,e]));
 for(const e of after.events){const prior=old.get(e.id);
  for(const field of Object.keys(e)) if(!eventFields.has(field)&&!same(prior?.[field],e[field])) {
   // Inserted notes may retain the editor's ordinary default velocity; it is
   // disclosed as unencoded, not an independent changed-dynamics promise.
   if(!prior&&field==='velocity')continue;
   reject(`The ${field} control on ${e.id}`);
  }
  if(prior) for(const field of Object.keys(prior)) if(!eventFields.has(field)&&!same(prior[field],e[field])) reject(`The ${field} control on ${e.id}`);
 }
 const harmonyFields=new Set(['id','occurrenceId','symbol','startBeat','durationBeats']);
 const oldHarmony=new Map(before.harmony.map(e=>[e.id,e])),newHarmony=new Map(after.harmony.map(e=>[e.id,e]));
 for(const id of new Set([...oldHarmony.keys(),...newHarmony.keys()])){
  const a=oldHarmony.get(id),b=newHarmony.get(id);
  // Removing a symbol removes its annotation, not an otherwise enforced voicing.
  if(!b)continue;
  for(const field of new Set([...Object.keys(a??{}),...Object.keys(b)])) if(!harmonyFields.has(field)&&!same(a?.[field],b[field])) {
   if(!a&&field==='role'&&b[field]==='')continue;
   reject(`The harmony ${field} control`);
  }
 }
 for(const field of ['grooveMap','motifPlacements']) if(!same(before[field],after[field])) reject(`The ${field} control`);
 // Boundary evidence may retarget newly added/deleted notes; those notes all
 // reach ABC. Changing the unencoded boundary contract itself remains blocked.
 const withoutEventIds=({eventIds,...value})=>value;
 if(!same(before.transitions.map(withoutEventIds),after.transitions.map(withoutEventIds)))reject('The transition metadata');
 if(!same(withoutEventIds(before.ending),withoutEventIds(after.ending))) reject('The ending metadata');
}
function lossReceipt(composition) {
 return {
  version:'full-score-unencoded-controls-v1',
  eventControls:composition.events.filter(e=>e.velocity!==undefined||e.motifId!==undefined||e.tuplet!==undefined).map(e=>({eventId:e.id,
   ...(e.velocity!==undefined?{velocity:e.velocity}:{}),...(e.motifId!==undefined?{motifId:e.motifId}:{}),
   ...(e.tuplet!==undefined?{tuplet:clone(e.tuplet),timing:'exact_rational_event_timing_serialized_but_group_label_not_encoded'}:{})})),
  harmonyControls:composition.harmony.filter(h=>h.role||h.bassMidi!==undefined||h.voicingMidi!==undefined).map(h=>({harmonyId:h.id,
   ...(h.role?{role:h.role}:{}),...(h.bassMidi!==undefined?{bassMidi:h.bassMidi}:{}),...(h.voicingMidi!==undefined?{voicingMidi:clone(h.voicingMidi)}:{})})),
  grooveMap:clone(composition.grooveMap),motifPlacements:clone(composition.motifPlacements??[]),transitions:clone(composition.transitions??[]),ending:clone(composition.ending),
  limitations:['Velocity and detailed articulation are not encoded or enforced.','Groove maps do not shift the serialized rational event timing.',
   'Separate harmony voicing/bass controls are not inferred as additional notes. Only harmony symbols are annotated.',
   'Motif, transition and ending metadata are not an executable acoustic performance contract.',
   'Named voices, bracket chords, kit mappings, ties and lyrics reach generation as text; learned acoustic adherence is unqualified.']
 };
}
function requestBinding(request,selection,revision,song){
 if(request.alternativeAuditionMode!==FULL_SCORE_EXPERIMENT_MODE||request.mode!=='conversation'||request.executeAudio!==true||request.audioIntent!=='audition'
  ||!same(request.alternativeSelection,selection)||!sameId(request.baseRevisionId,revision.id)||request.planOccurrenceId!==undefined
  ||request.context?.kind!=='song'||!sameId(request.context.id,song.id)) fail('Choose an explicit private complete-score audition of the exact saved alternative in this Song.');
 assertReinterpretationPerformanceDirection(request.message);
 if(/\b(?:set|edit|change|increase|decrease|raise|lower)\b[^.!?\n]{0,60}\b(?:velocity|velocities|groove map|written articulation|articulation marks?|microtiming)\b/i.test(request.message)
  || /\b(?:velocity|velocities|swing|shuffle|microtiming)\b[^.!?\n]{0,30}\d/i.test(request.message)
  || /\b(?:exact|precisely|guarantee|enforce)\b[^.!?\n]{0,50}\b(?:articulation|velocity|swing|groove)\b/i.test(request.message))
  fail('This experiment cannot promise velocity, groove or articulation edits. Save supported pitch/timing changes separately; these controls remain unqualified.');
 return {mode:request.mode,executeAudio:true,audioIntent:'audition',alternativeAuditionMode:FULL_SCORE_EXPERIMENT_MODE,
  alternativeSelection:clone(selection),baseRevisionId:revision.id,context:{kind:'song',id:song.id},message:request.message,
  requestKey:bounded(request.requestKey,160,'request identity'),...(request.materials?{materials:clone(request.materials)}:{})};
}

export function compileFullScoreReinterpretationExperiment({raw,song,revision,request,requestMessageId,selection}) {
 const boundRequest=requestBinding(request,selection,revision,song),selected=selectReinterpretationDraft(revision.document,selection);
 if(!sameId(selected.draftAuthority.songId,song.id))fail('The alternative belongs to another Song.');
 // This compiler has no waveform, transform, replacement or mix side route.
 if(raw && (raw.targetAbc!=null||raw.targetTempoBpm!=null||(raw.pitchSemitones??0)!==0||raw.passageReplacement!=null||raw.mixEdits?.length||raw.sourceAssetId!=null||raw.sourceRegionId!=null||raw.contextReferenceId!=null||raw.timelineStartSeconds!=null)) fail('Use only the exact saved alternative for this private score experiment.');
 const composition=selected.document.composition,original=originalDraft(selected,revision.document);
 unsupportedChanges(original,selected);
 const snapshot=createScoreRealizationSnapshot(selected.document),serialized=renderFullScoreAbc(composition,{harmonySymbols:true});
 const durationSeconds=composition.durationSeconds.n/composition.durationSeconds.d,maximumDurationSeconds=selected.draftAuthority.timingIntent.maximumDurationSeconds??(original.composition.durationSeconds.n/original.composition.durationSeconds.d);
 if(!Number.isFinite(durationSeconds)||durationSeconds<4||durationSeconds>300||!Number.isFinite(maximumDurationSeconds)||maximumDurationSeconds<4||maximumDurationSeconds>300||durationSeconds>maximumDurationSeconds)fail('The saved score and original maximum must fit the existing 4–300 second generation budget.');
 const instrumental=!composition.parts.some(p=>p.kind==='vocal');
 if(raw?.instrumental!==undefined&&raw.instrumental!==instrumental)fail('The requested vocal mode differs from the saved complete score.');
 const spans=composition.lyrics.flatMap(ref=>ref.placements.map(p=>({referenceId:ref.referenceId,sha256:ref.sha256,...clone(p),text:ref.text.slice(p.textStart,p.textEnd)})))
  .sort((a,b)=>compareBeat(a.startBeat,b.startBeat)||a.referenceId.localeCompare(b.referenceId)||a.textStart-b.textStart);
 const scoreLyrics=spans.map(p=>p.text).join('\n'),supplied=request.materials?.lyrics??'';
 if(supplied&&supplied!==scoreLyrics)fail('The supplied lyrics differ from the saved complete score. Save the lyric change first.');
 const lyrics=instrumental?'[Instrumental]':bounded(scoreLyrics,40000,'saved lyric slices');
 const lyricEvidence={source:instrumental?'instrumental':'canonical_lyric_slices',sha256:sha256Hex(lyrics),spans,joinPolicy:'exact_selected_lyric_slices_in_timeline_order_joined_by_newline',exactAcousticDeliveryVerified:false};
 const plan=selected.document.musicalPlan,step=selected.draft.sourceStep;
 const style=bounded([plan.style,
  `Original owner musical direction (whole-request context; retained original recordings remain separate):\n${selected.draftAuthority.timingIntent.ownerText}`,
  `Selected step scope:\n${step.label}\n${step.purpose}\n${step.operation.plan.join('\n')}\n${step.operation.style}`,
  `Latest owner performance direction (takes precedence over earlier sonic descriptions; all saved written events remain supplied as experimental conditioning):\n${boundRequest.message}`,
  `Complete roster: ${composition.parts.map(p=>`${p.name} (${p.id}; ${p.kind}; ${p.role})${p.behavior?`: ${p.behavior}`:''}`).join('; ')}.`,
  `Written voices: ${composition.voices.map(v=>`${v.id}: ${v.name}; part ${v.partId}`).join('; ')}.`,
  `Form: ${composition.occurrences.map(o=>`${o.name} at beat ${beat(o.startBeat)} for ${beat(o.durationBeats)}${o.purpose?`: ${o.purpose}`:''}${o.transitionIntent?`; transition: ${o.transitionIntent}`:''}`).join('; ')}.`,
  `Ending direction: ${composition.ending.intent}.`,
  instrumental?'Instrumental, no vocals.':'Perform the supplied saved lyric text.'
 ].join('\n'),stylePolicyLimit(NATIVE_SONG_STYLE_POLICY),'complete musical direction');
 const id=stableUuid(`conversation-audio-action:${requireUuid(requestMessageId,'requestMessageId')}`),generationId=stableUuid(`conversation-audio-generation:${id}`),idempotencyKey=`conversation-audio:${id}`;
 const seedFamily={songId:song.id,originalDraftId:original.id,authorityActionId:original.draftAuthority.actionId};
 // UUID aliases denote the same family. Canonicalize only the seed input;
 // retain the source document, selection and proof identity bytes verbatim.
 const seedIdentity=Object.fromEntries(Object.entries(seedFamily).map(([key,value])=>[key,requireUuid(value,`seedFamily.${key}`).toLowerCase()]));
 const seed=Number.parseInt(hash({version:'full-score-experiment-fixed-seed-v1',...seedIdentity}).slice(0,8),16);
 const body={projectId:requireUuid(song.projectId,'projectId'),songId:requireUuid(song.id,'songId'),clientGenerationId:generationId,request:{lyrics,seed,options:{style,cot:'full',guidance_scale:1.5,num_inference_steps:32,abc:serialized.text,
  semantic_min_tokens:Math.max(0,Math.floor(maximumDurationSeconds*25)-25),semantic_max_tokens:Math.max(1,Math.floor(maximumDurationSeconds*25))}}};
 const normalized=validateGenerationInput(body,idempotencyKey,{stylePolicy:NATIVE_SONG_STYLE_POLICY}),losses=lossReceipt(composition);
 const coverageBody={version:FULL_SCORE_EXPERIMENT_COVERAGE,mode:FULL_SCORE_EXPERIMENT_MODE,qualification:'unqualified_private_experiment',
  sourceCompositionSha256:hash(composition),snapshotSha256:snapshot.snapshotSha256,selectedPartIds:composition.parts.map(p=>p.id),
  parts:composition.parts.map(p=>({partId:p.id,name:p.name,role:p.role,delivery:'experimental_complete_notation',transmittedEventIds:composition.events.filter(e=>e.partId===p.id).map(e=>e.id),omittedEventIds:[],sourceVoiceIds:composition.voices.filter(v=>v.partId===p.id).map(v=>v.id)})),
  sourceEventIds:composition.events.map(e=>e.id),sourceVoiceIds:composition.voices.map(v=>v.id),sourceHarmonyIds:composition.harmony.map(h=>h.id),
  eventLineageSha256:hash(serialized.lineage),harmonyLineageSha256:hash(serialized.harmonyLineage),tracksSha256:hash(serialized.tracks),unsupportedControlsSha256:hash(losses),completeEventTransmission:true,acousticAdherenceVerified:false};
 const coverage={...coverageBody,coverageSha256:hash(coverageBody)};
 const publicCoverage={version:coverage.version,mode:coverage.mode,qualification:coverage.qualification,sourceSchemaVersion:3,
  nativeParts:composition.parts.map(p=>({id:p.id,name:p.name,role:p.role})),otherParts:[],harmonySymbolCount:composition.harmony.length,nativeEventCount:composition.events.length,otherWrittenEventCount:0,
  fullScorePerformed:false,exactPerformanceEnforced:false,coherentSingleMix:true,waveformConsumed:false,independentStems:false,lyricSource:lyricEvidence.source,musicalAdherence:'unreviewed',
  completeEventTransmission:true,acousticAdherenceVerified:false,unsupportedWrittenControls:losses.limitations};
 const projection={version:FULL_SCORE_EXPERIMENT_PROJECTION,mode:FULL_SCORE_EXPERIMENT_MODE,status:'ready',includedInRendererRequest:true,qualification:'unqualified_private_experiment',
  candidateAbcSha256:sha256Hex(serialized.text),sourceCompositionSha256:hash(composition),selectedPartIds:coverage.selectedPartIds,selectedParts:publicCoverage.nativeParts,
  eventLineage:serialized.lineage,harmonyLineage:serialized.harmonyLineage,harmonyPolicy:serialized.harmonyPolicy,tracks:serialized.tracks,percussionMappings:serialized.percussionMappings,
  coverageSha256:coverage.coverageSha256,unsupportedControls:losses,nativeCompatibility:{transmission:'supplied_abc_text',musicalParserValidation:'not_claimed',acousticAdherence:'unqualified'}};
 const reinterpretation={version:'source-derived-generation-v1',draftId:selected.draftId,materialSha256:selected.materialSha256,source:clone(selected.sourceTranscription.source),referenceId:selected.sourceTranscription.referenceId,
  sourceTranscriptionSha256:hash(selected.sourceTranscription),currentAbcSha256:selected.sourceTranscription.currentAbcSha256,sourceRevisionId:selected.sourceBinding.sourceRevisionId,sourceDocumentSha256:selected.sourceBinding.sourceDocumentSha256,
  generationViewSha256:hash(selected.document),compositionSha256:hash(composition),generationAbcSha256:projection.candidateAbcSha256,generationRequestSha256:normalized.requestHash,generationId,
  waveformConsumed:false,sourceConsumedBy:'transcription',sourceTiming:'estimated_symbolic_evidence',exactPerformanceEnforced:false,maximumDurationSeconds:selected.draftAuthority.timingIntent.maximumDurationSeconds};
 const experimentBody={version:FULL_SCORE_EXPERIMENT_PROJECTION,mode:FULL_SCORE_EXPERIMENT_MODE,request:boundRequest,seedFamily,seed,
  fixedSettings:{cot:'full',guidance_scale:1.5,num_inference_steps:32,semantic_min_tokens:body.request.options.semantic_min_tokens,semantic_max_tokens:body.request.options.semantic_max_tokens},
  qualification:'unqualified_private_experiment',sourceSelectionSha256:hash(selection),coverageSha256:coverage.coverageSha256,projectionSha256:hash(projection)};
 const action={schemaVersion:1,id,songId:song.id,requestMessageId,idempotencyKey:boundRequest.requestKey,baseRevisionId:requireUuid(revision.id,'baseRevisionId'),sourceDocumentSha256:hash(revision.document),compiledDocumentSha256:hash(selected.document),
  kind:'generate_score_recording',label:bounded(selected.draft.title,160,'alternative title'),plan:['Private audition of every saved written event as unqualified complete-score conditioning.'],requestedRole:'song',tempoBpm:composition.tempoMap[0].bpm,timelineStartSeconds:0,
  durationSeconds,maximumDurationSeconds:selected.draftAuthority.timingIntent.maximumDurationSeconds,instrumental,lyrics:instrumental?null:lyrics,status:'prepared',accepted:false,providerUsage:null,providerDeployment:null,createdAt:new Date().toISOString(),
  scoreCoverage:publicCoverage,reinterpretation,
  input:{type:'generation',body,idempotencyKey,generationId,requestStylePolicy:NATIVE_SONG_STYLE_POLICY,requestSha256:normalized.requestHash,compositionProjection:projection,compiledCompositionSha256:hash(composition),scoreRealizationSnapshot:snapshot,scoreRealizationCoverage:coverage,lyricEvidence,
   reinterpretationSelection:{parentDocument:clone(revision.document),selection:clone(selection),parentDocumentSha256:hash(revision.document)},reinterpretationPerformanceDirection:request.message,
   fullScoreExperiment:{...experimentBody,proofSha256:hash(experimentBody)}},
  realizationContext:{consumes:'experimental_complete_score_abc_text',sourceCompositionSha256:hash(composition),snapshotSha256:snapshot.snapshotSha256,coverageSha256:coverage.coverageSha256,selectedPartIds:coverage.selectedPartIds,nativeUnencodedPartIds:[],abcSha256:projection.candidateAbcSha256,waveformConsumed:false,exactScoreEnforced:false,sourceDerivation:clone(reinterpretation)},
  limitations:['Private unqualified complete-score experiment: every saved event and harmony symbol is transmitted as notation. This does not establish that the generated audio follows those notes, voices, instruments, timing or harmony.',
   'The original recording remains separate. Its retained transcription is estimated symbolic source evidence, not waveform conditioning.',
   'Seed and decoder settings are fixed across this original alternative family so supported written edits can be compared.',...losses.limitations]};
 action.contentSha256=hash(action);return action;
}

/** Recompile exact request, source, notation, losses and fixed settings before
 * dispatch/receipt/Keep. Merely updating hashes cannot approve a changed input. */
export function assertFullScoreReinterpretationExperiment(action) {
 const input=action?.input,marked=input?.fullScoreExperiment||input?.compositionProjection?.version===FULL_SCORE_EXPERIMENT_PROJECTION
  ||action?.scoreCoverage?.version===FULL_SCORE_EXPERIMENT_COVERAGE||input?.scoreRealizationCoverage?.version===FULL_SCORE_EXPERIMENT_COVERAGE
  ||input?.compositionProjection?.mode===FULL_SCORE_EXPERIMENT_MODE||action?.scoreCoverage?.mode===FULL_SCORE_EXPERIMENT_MODE||input?.scoreRealizationCoverage?.mode===FULL_SCORE_EXPERIMENT_MODE
  ||action?.realizationContext?.consumes==='experimental_complete_score_abc_text';
 if(!marked)return false;
 if(!input?.fullScoreExperiment||!input.reinterpretationSelection||action.kind!=='generate_score_recording')fail('The experimental audition lost its immutable proof.');
 assertReinterpretationGeneration(action);
 const proof=input.fullScoreExperiment,binding=input.reinterpretationSelection;
 const {proofSha256,...unsigned}=proof;
 if(proofSha256!==hash(unsigned))fail('The experimental audition proof changed.');
 const rebuilt=compileFullScoreReinterpretationExperiment({song:{id:action.songId,projectId:input.body.projectId},revision:{id:action.baseRevisionId,document:binding.parentDocument},request:proof.request,requestMessageId:action.requestMessageId,selection:binding.selection});
 for(const field of ['id','songId','requestMessageId','idempotencyKey','baseRevisionId','sourceDocumentSha256','compiledDocumentSha256','kind','label','plan','requestedRole','timelineStartSeconds','durationSeconds','maximumDurationSeconds','instrumental','tempoBpm','lyrics','scoreCoverage','reinterpretation','input','realizationContext','limitations'])
  if(!same(action[field],rebuilt[field]))fail(`The experimental audition ${field} differs from its saved complete-score request.`);
 return true;
}
