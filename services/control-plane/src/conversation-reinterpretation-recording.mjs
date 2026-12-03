import { semanticSourceRenderDirection } from './semantic-source-mapping.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson, validateGenerationInput } from './domain.mjs';
import { NATIVE_SONG_STYLE_POLICY } from './request-style-policy.mjs';
import { selectReinterpretationDraft } from './composition-reinterpretation-draft.mjs';
import { compileConversationAudioAction } from './conversation-audio-contract.mjs';
import { assertReinterpretationEditCoverage } from './reinterpretation-edit-coverage.mjs';
import { assertAudioPlanSourceUseAdmission, bindSourceUseDispatch, bindExplicitNotationAudition } from './source-use-obligations.mjs';

const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = message => { throw new HttpError(409,'reinterpretation_generation_changed',message); };
export function assertReinterpretationPerformanceDirection(message) {
 if(typeof message!=='string'||!message.trim()||message.length>4000)fail('Use bounded performance direction.');
 // Match the written object of an edit, not any musical noun appearing later
 // in a sonic request ("add distortion to the melody"). Each match is local:
 // a sonic clause cannot exempt a separate real note/form edit in the message.
 const modifiers='(?:(?:the|this|that|these|those|a|an|my|our|its|saved|written|selected|first|second|third|last|next|every|all|each|bass|guitar|piano|lead|vocal|drum|opening|closing|another|new|more|extra|one|two|three|four|\\d+)\\s+)*';
 const written='(?:notes?|melody|melodies|chords?|harmony|harmonies|rhythm|rhythms|timing|tempo|bpm|meter|time signature|key|form|sections?|verses?|chorus|bridge|bars?|lyrics?|words|duration|length|ending)';
 const sonicObject='(?:sound|tone|timbre|texture|volume|level|distortion|reverb|delay|panning|pan|ambience|brightness)';
 const directObject=`${modifiers}${written}\\b(?!\\s+${sonicObject}\\b)`;
 const directEdit=new RegExp(`\\b(?:change|edit|rewrite|replace|remove|delete|transpose|extend|shorten|double|halve|switch|set|add)\\s+${directObject}`,'i');
 const pitchEdit=new RegExp(`\\b(?:raise|lower|shift|move|pitch)\\s+${directObject}[^.!?\\n;]{0,45}\\b(?:up|down|higher|lower|octaves?|semitones?|steps?|pitch|to\\s+[A-G](?:[#b])?\\d?)\\b`,'i');
 const makeEdit=new RegExp(`\\bmake\\s+${directObject}\\s+(?:be\\s+)?(?:longer|shorter|higher|lower|faster|slower|double|half|twice|thrice|up|down|last\\s+\\d+|\\d+\\s*(?:bars?|measures?|beats?))\\b`,'i');
 const explicitPitch=/\b(?:up|down|raise|lower|transpose|shift)\b[^.!?\n;]{0,35}\b(?:an? |one |two |three |\d+\s*)?(?:octaves?|semitones?)\b/i;
 if(directEdit.test(message)||pitchEdit.test(message)||makeEdit.test(message)||explicitPitch.test(message)
  ||/\b(?:speed\s+up|slow\s+down)\s+(?:the\s+)?(?:tempo|song|phrase|melody|section|chorus|verse)\b/i.test(message)
  ||/\b\d+(?:\.\d+)?\s*(?:bpm|bars?|measures?)\b/i.test(message))
  throw new HttpError(409,'reinterpretation_edit_required','This direction changes the written music. Edit the selected alternative first; its current notes were not sent as though that edit had happened.');
}

/** A derived generation view is selected by exact saved ID/hash. It never
 * replaces the current Song or presents the original waveform as engine input. */
export function compileReinterpretationRecording({raw,song,revision,request,requestMessageId,selection}) {
 const selected = selectReinterpretationDraft(revision.document, selection);
 const state=revision.document.audioPlan,sourceStep=selected.draft.sourceStep;
 const sourceRecord={immutable:{admission:{authority:state?.authority,sourceSelection:state?.sourceUseSelection}},plan:state?.plan,planSha256:state?.planSha256,sourceUseResolution:state?.sourceUseResolution};
 if(!request.alternativeSelection)assertAudioPlanSourceUseAdmission({record:sourceRecord,step:sourceStep});
 if (!same(selected.draftAuthority.songId,song.id) || !same(request.baseRevisionId,revision.id)) fail('The selected alternative belongs to another Song or revision.');
 const { musicalScope, semanticSourceUses, ...operation } = raw;
 const plan = selected.document.musicalPlan;
 const performanceDirection=request.alternativeSelection?request.message:null;
 if(performanceDirection)assertReinterpretationPerformanceDirection(performanceDirection);
 const direction=[plan.style,
  `Original owner musical direction (whole-request context; source-preservation instructions apply to the retained original, while this recording realizes only the selected step and written alternative):\n${selected.draftAuthority.timingIntent.ownerText}`,
  `Selected step scope (controls which part of the whole request this recording realizes):\n${sourceStep.label}\n${sourceStep.purpose}\n${sourceStep.operation.plan.join('\n')}\n${sourceStep.operation.style}`];
 if(plan.semanticSourceMapping)direction.push(semanticSourceRenderDirection(plan));
 if(performanceDirection)direction.push(`Latest owner performance direction (takes precedence over conflicting earlier sonic descriptions, while the selected written notes and form remain the supplied conditioning):\n${performanceDirection}`);
 const style=direction.join('\n');
 const effective = {...operation,kind:'generate_score_recording',requestedRole:'song',style,
  sourceAssetId:null,sourceRegionId:null,contextReferenceId:null,targetAbc:null,
  targetTempoBpm:null,pitchSemitones:null,timelineStartSeconds:null,
  tempoBpm:plan.tempoMap[0].bpm,durationSeconds:null};
 const child = compileConversationAudioAction({raw:effective,song,revision:{...revision,document:selected.document},
  request:{...request,context:{kind:'song',id:song.id}},requestMessageId,
  audioContext:{songId:song.id,selectedContext:{kind:'song',id:song.id},sources:[],regions:[],arrangement:null},
  references:selected.sourceReferences,
  scoreRealizationContext:{reinterpretation:{songId:song.id,parentRevisionId:revision.id,parentDocument:clone(revision.document),selection:clone(selection)}}});
 // A blocked renderer has no generation input. Preserve its precise musical
 // limitation instead of masking it with a null-input property error.
 if(child.kind==='blocked')throw new HttpError(409,'conversation_score_projection_unavailable',child.blocker);
 assertReinterpretationEditCoverage({selected,parentDocument:revision.document,coverage:child.input.scoreRealizationCoverage});
 child.sourceDocumentSha256 = hash(revision.document);
 child.compiledDocumentSha256 = hash(selected.document);
 child.reinterpretation = {version:'source-derived-generation-v1',draftId:selected.draftId,materialSha256:selected.materialSha256,
  source:clone(selected.sourceTranscription.source),referenceId:selected.sourceTranscription.referenceId,
  sourceTranscriptionSha256:hash(selected.sourceTranscription),currentAbcSha256:selected.sourceTranscription.currentAbcSha256,
  sourceRevisionId:selected.sourceBinding.sourceRevisionId,sourceDocumentSha256:selected.sourceBinding.sourceDocumentSha256,
  generationViewSha256:hash(selected.document),compositionSha256:hash(selected.document.composition),
  generationAbcSha256:child.input.compositionProjection.candidateAbcSha256,
  generationRequestSha256:child.input.requestSha256,generationId:child.input.generationId,waveformConsumed:false,sourceConsumedBy:'transcription',
  sourceTiming:'estimated_symbolic_evidence',exactPerformanceEnforced:false,
  maximumDurationSeconds:selected.draftAuthority.timingIntent.maximumDurationSeconds,
  ...(plan.semanticSourceMapping?{semanticSourceMapping:{version:plan.semanticSourceMapping.version,contentHash:plan.semanticSourceMapping.contentHash,sourceObservationSets:plan.semanticSourceMapping.binding.references.map(item=>({referenceId:item.referenceId,referenceContentHash:item.contentHash,observationSetHash:item.observationSetHash})),sourceAudioUsedForListening:true,sourceAudioUsedForWaveformConditioning:false,exactAudioAlignmentEnforced:false}}:{})};
 child.maximumDurationSeconds=selected.draftAuthority.timingIntent.maximumDurationSeconds;
 child.input.reinterpretationSelection = {parentDocument:clone(revision.document),selection:clone(selection),parentDocumentSha256:hash(revision.document)};
 child.input.reinterpretationPerformanceDirection=performanceDirection;
 child.realizationContext = {...child.realizationContext,sourceDerivation:clone(child.reinterpretation)};
 if(plan.semanticSourceMapping)child.limitations.unshift('The source progression was interpreted from native listening and mapped into ordered musical sections. Rendering receives the written music and mapped direction, not the source waveform. Actual audio correspondence is checked separately and remains subject to listening and artist judgment.');
 child.limitations.unshift('This develops the selected recording through its retained source interpretation and editable alternative score. The generator receives the new notation, full musical direction and lyrics; the original audio remains separate. Source transcription is an estimate, not an exact timing or performance lock.');
 delete child.contentSha256; child.contentSha256=hash(child);
 if(request.alternativeSelection)bindExplicitNotationAudition(child,request);
 else bindSourceUseDispatch({record:sourceRecord,step:sourceStep,action:child});
 return child;
}

export function assertReinterpretationGeneration(action) {
 if (!action.reinterpretation && !action.input?.reinterpretationSelection) return;
 const binding=action.input?.reinterpretationSelection, proof=action.reinterpretation;
 if (!binding || !proof || proof.version!=='source-derived-generation-v1' || hash(binding.parentDocument)!==binding.parentDocumentSha256
  || binding.parentDocumentSha256!==action.sourceDocumentSha256) fail('The original Song binding changed.');
 const selected=selectReinterpretationDraft(binding.parentDocument,binding.selection);
 const normalized=validateGenerationInput(action.input.body,action.input.idempotencyKey,{stylePolicy:NATIVE_SONG_STYLE_POLICY});
 const mapping=selected.document.musicalPlan.semanticSourceMapping;
 const expectedMapping=mapping?{version:mapping.version,contentHash:mapping.contentHash,sourceObservationSets:mapping.binding.references.map(item=>({referenceId:item.referenceId,referenceContentHash:item.contentHash,observationSetHash:item.observationSetHash})),sourceAudioUsedForListening:true,sourceAudioUsedForWaveformConditioning:false,exactAudioAlignmentEnforced:false}:null;
 if(hash(proof.semanticSourceMapping??null)!==hash(expectedMapping))fail('The source-stage musical mapping changed before generation.');
 requireUuid(proof.draftId,'draftId');
 if (!same(selected.draftAuthority.songId,action.songId) || !same(selected.draftId,proof.draftId)
  || selected.materialSha256!==proof.materialSha256 || hash(selected.document)!==action.compiledDocumentSha256
  || hash(selected.document)!==proof.generationViewSha256 || hash(selected.document.composition)!==proof.compositionSha256
  || hash(selected.sourceTranscription)!==proof.sourceTranscriptionSha256 || hash(selected.sourceTranscription.source)!==hash(proof.source)
  || !same(proof.referenceId,selected.sourceTranscription.referenceId)||!same(proof.sourceRevisionId,selected.sourceBinding.sourceRevisionId)
  || proof.sourceDocumentSha256!==selected.sourceBinding.sourceDocumentSha256||normalized.requestHash!==action.input.requestSha256
  || proof.currentAbcSha256!==selected.sourceTranscription.currentAbcSha256
  || proof.generationAbcSha256!==sha256Hex(action.input.body.request.options.abc)
  || proof.generationRequestSha256!==action.input.requestSha256 || !same(proof.generationId,action.input.generationId) || proof.waveformConsumed!==false
  || proof.maximumDurationSeconds!==selected.draftAuthority.timingIntent.maximumDurationSeconds
  || proof.sourceConsumedBy!=='transcription' || proof.sourceTiming!=='estimated_symbolic_evidence' || proof.exactPerformanceEnforced!==false) fail('The exact saved derivative, source or submitted native input changed.');
}
