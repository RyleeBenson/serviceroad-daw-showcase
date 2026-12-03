import { renderArrangementDurably } from './arrangement-render-api.ts';
import { readAllSongConversationActions } from './conversation-audio-history.ts';
import type { MusicalPlan } from './phase-a-api';
import type { CompositionV3, CompositionV3Event, RationalBeat } from './composition-v3';

export type ControlProject = {
  id: string;
  name: string;
  externalKey?: string | null;
  description?: string | null;
  createdAt: string;
  songs?: ControlProjectSong[];
};

export type ControlProjectSong = {
  id: string;
  name: string;
  externalKey?: string | null;
  createdAt: string;
};

export type ControlSong = {
  engineeringFixture?: boolean;
  id: string;
  projectId: string;
  name: string;
  externalKey?: string | null;
  createdAt: string;
};

export type SongPlanState = 'approved' | 'unresolved' | 'open';
export type SongPlanLyricsState = SongPlanState | 'intentionally_instrumental';
export type SongPlanPreserveState = 'open' | 'soft_lock' | 'hard_lock';
export type SongPlanAbcState = 'none' | 'draft' | 'approved' | 'reference';
export type SongPlanRevisionOrigin = 'user_edit' | 'restore' | 'future_ai_proposal' | 'import';

export type SongPlanSectionDefinition = {
  id: string;
  name: string;
  kind: string;
  status: SongPlanState;
  lyricsState: SongPlanLyricsState;
  musicalNotes: string;
  preserveState: SongPlanPreserveState;
  abc: { state: SongPlanAbcState; assetId?: string };
  lyricsText?: string | null;
  style?: string | null;
  tempoBpm?: number | null;
  feltPulse?: string | null;
};

export type SongPlanSectionInstance = {
  id: string;
  sectionDefinitionId: string;
  order: number;
  occurrence: number;
  treatment: string;
  preserveMelody?: true;
  lyricsText?: string | null;
  style?: string | null;
  tempoBpm?: number | null;
  feltPulse?: string | null;
};

export type SongPlanCompositionSection = {
  sectionInstanceId: string;
  name: string;
  firstBar: number;
  barCount: number;
  purpose?: string;
  roles?: string[];
  motifIds?: string[];
  partIds?: string[];
  phraseIds?: string[];
  sectionDefinitionId?: string;
  order?: number;
  occurrence?: number;
  harmonyNote?: string;
};

export type SongPlanCompositionPlacement = {
  sectionInstanceId: string;
  firstBar: number;
  motifId?: string;
  phraseId?: string;
  repetitions?: number;
  exactReturn?: boolean;
  variation?: string;
  barCount?: number;
  transposeSemitones?: number;
  sourcePlacementIndex?: number;
  repetitionIndex?: number;
  eventIds?: string[];
};

export type SongPlanCompositionTrack = {
  id: string;
  declaration?: string;
  bars?: string[];
  name?: string;
  role?: string;
  partId?: string;
};

export type LegacySongPlanComposition = SongPlanCompositionV1 | ConnectedSongCompositionV2;
export type SongPlanComposition = LegacySongPlanComposition | CompositionV3;

export type SongPlanCompositionV1 = {
  schemaVersion: 1;
  reviewState: 'draft' | 'review_required';
  sourcePlanRevisionId: string;
  sourceIntegrity: { planRevisionId: string; canonicalDocumentSha256: string };
  key: string;
  meter: { numerator: number; denominator: number; unit: 'quarter-note' };
  barCount: number;
  durationSeconds: { numerator: number; denominator: number };
  semanticFramesAt25Fps: { numerator: number; denominator: number };
  tempoMap: { bar: number; bpm: number; unit: 'quarter-note'; feltPulse: string; source: string }[];
  sections: (SongPlanCompositionSection & { purpose: string; roles: string[]; motifIds: string[] })[];
  motifs: { id: string; name: string; lengthBars: number; role: string; sourceStatus: 'source_detail' | 'draft_choice'; events: { barOffset: number; start16th: number; duration16ths: number; kind: 'note' | 'rest'; midi?: number; role: string; articulation: string; phraseEnd?: boolean; sourceStatus?: 'source_detail' | 'draft_choice' }[]; ending: string }[];
  placements: (SongPlanCompositionPlacement & { motifId: string; repetitions: number; exactReturn: boolean })[];
  harmony: { firstBar: number; barCount: number; start16th?: number; duration16ths?: number; symbol: string; bassMidi?: number; voicingMidi?: number[]; role: string; sourceStatus?: 'source_detail' | 'draft_choice' }[];
  roles: { name: string; behavior: string; state: 'composed' | 'advisory' | 'deferred' }[];
  rehearsal: { format: 'abcjs-composition-sketch'; abc: string; sha256: string; sectionTunes: { sectionInstanceId: string; abc: string; sha256: string }[]; transitions: { id: string; label: string; firstBar: number; barCount: number; abc: string; sha256: string }[]; barCount: number; ticksPerBar: number; label: string };
  score?: {
    format: string;
    title?: string;
    headerLines?: string[];
    sourceRehearsalSha256: string;
    tracks: (SongPlanCompositionTrack & { declaration: string; bars: string[] })[];
    editProvenance: {
      requestMessageId: string;
      basePlanRevisionId: string;
      baseCompositionSha256: string;
      sectionInstanceId: string;
      firstBar: number;
      barCount: number;
      eventIds: string[];
      authorship: 'model_assisted';
      applicationState: 'proposal' | 'applied';
      proposalId: string | null;
      appliedPlanRevisionId: string | null;
    }[];
  };
  rendererExport: { status: 'blocked'; dialect: string; abc: string | null; adaptedStyle: string; adaptedLyrics: string; limitations: string[]; stylePolicy: string; frameBudget: { exactFramesNumerator: number; exactFramesDenominator: number; roundedFrames: number; currentUiDefaultFrames: number; currentUiDefaultSeconds: number; controlPlaneMaxFrames: number; controlPlaneMaxSeconds: number; upstreamV081DefaultFrames: number; upstreamV081DefaultSeconds: number } };
  provenance: { kind: string; source: string; observation: string; musicalRole: string; confidence: 'high' | 'medium' | 'low' | 'unverified'; relevance: string }[];
};

export type ConnectedSongCompositionEvent = {
  eventId: string;
  voiceId: string;
  bar: number;
  start16th: number;
  duration16ths: number;
  kind: 'note' | 'rest' | 'drum_hit' | 'chord';
  midi: number | null;
  drumName: string | null;
  symbol: string | null;
  voicingMidi: number[] | null;
  sourceKind: string;
  sourceSequenceId: string;
  sourcePhraseKey: string | null;
  sourceEventIndex: number | null;
  sectionInstanceId: string;
  partId: string;
  phraseId: string | null;
  placementId: string | null;
  transitionId: string | null;
  preservedPassageId: string | null;
  sourceEventId: string;
  sourcePassageId?: string;
  sourceHarmonyIndex?: number;
};

export type ConnectedSongCompositionV2 = {
  schemaVersion: 2;
  id: string;
  title: string;
  reviewState: 'draft' | 'review_required';
  userAccepted: false;
  sourcePlanRevisionId: string;
  sourceIntegrity: { planRevisionId: string; canonicalDocumentSha256: string };
  key: string;
  meter: { numerator: number; denominator: number; unit: 'quarter-note' };
  barCount: number;
  durationSeconds: { numerator: number; denominator: number };
  semanticFramesAt25Fps: { numerator: number; denominator: number };
  tempoMap: { bar: number; bpm: number; unit: 'quarter-note'; feltPulse: string; source: string }[];
  sections: SongPlanCompositionSection[];
  parts: { id: string; trackId: string; name: string; role: string; sourceTrackKey: string; sourcePassageId: string | null }[];
  phrases: { id: string; sourcePhraseKey: string; name: string; partId: string; role: string; lengthBars: number; relation: string; relatedPhraseId: string | null; sourceEventIds: string[] }[];
  placements: (SongPlanCompositionPlacement & { phraseId: string; barCount: number; transposeSemitones: number; sourcePlacementIndex: number; repetitionIndex: number; eventIds: string[] })[];
  transitions: { id: string; phraseId: string; fromSectionInstanceId: string; toSectionInstanceId: string; firstBar: number; barCount: number; fromBars: number; toBars: number; eventIds: string[] }[];
  preservedPassages: { id: string; sectionInstanceId: string; sourcePassageId: string; sourceContentSha256: string; firstBar: number; barCount: number; partIds: string[]; eventIds: string[] }[];
  score: { format: 'service-road-event-grid-v2'; barCount: number; ticksPerBar: number; tracks: (SongPlanCompositionTrack & { name: string; role: string; partId: string })[]; events: ConnectedSongCompositionEvent[]; editProvenance: (ConnectedSongCompositionEditReceipt | ConnectedSongCompositionRhythmEditReceipt)[] };
  rehearsal: { format: 'abcjs-composition-sketch'; abc: string; sha256: string; sectionTunes: { sectionInstanceId: string; abc: string; sha256: string }[]; transitions: { id: string; label: string; firstBar: number; barCount: number; abc: string; sha256: string }[]; barCount: number; ticksPerBar: number; label: string };
  rendererExport: SongPlanCompositionV1['rendererExport'];
  importSource: { kind: 'validated_connected_song_recipe'; artifactId: string; artifactSha256: string; recipeSha256: string; recipe: Record<string, unknown>; draftSha256: string };
  provenance: SongPlanCompositionV1['provenance'];
  importReceipt: { basePlanRevisionId: string; baseDocumentSha256: string; sourceArtifactId: string; sourceArtifactSha256: string; compilerVersion: string; identityMapSha256: string; sourceScoreSha256: string; scoreSha256: string; eventCount: number; disposition: 'unaccepted_working_draft' };
};

export type ConnectedSongCompositionEditReceipt = {
  type: 'edit_connected_song_pitches';
  basePlanRevisionId: string;
  baseCompositionSha256: string;
  sectionInstanceId: string;
  partId: string;
  firstBar: number;
  barCount: number;
  changes: { eventId: string; beforeMidi: number; afterMidi: number }[];
  eventIds: string[];
  requestMessageId: string;
  explanation: string;
  authorship: 'model_assisted';
  applicationState: 'proposal' | 'applied';
  proposalId: string | null;
  appliedPlanRevisionId: string | null;
};

export type ConnectedSongCompositionRhythmEditReceipt = {
  type: 'edit_connected_song_rhythm';
  basePlanRevisionId: string;
  baseCompositionSha256: string;
  sectionInstanceId: string;
  partId: string;
  firstBar: number;
  barCount: number;
  changes: { eventId: string; beforeStart16th: number; beforeDuration16ths: number; afterStart16th: number; afterDuration16ths: number }[];
  eventIds: string[];
  requestMessageId: string;
  explanation: string;
  authorship: 'model_assisted';
  applicationState: 'proposal' | 'applied';
  proposalId: string | null;
  appliedPlanRevisionId: string | null;
};

export type CompositionConstraint = {occurrenceId:string;partId:string;state:'hard_lock'|'soft_lock'|'open';allowedChanges:string[];timingBasis?:'beat_relative'|'rendered_time'};
export type SongPlanDocument = {
  production?: import('./phase-a-api').ProductionDecision;
  performance?: {schemaVersion:1;sampleRateHz:number;partBindings:Array<{partId:string;profileId:string;profileSha256:string;sampleManifestSha256:string;engineId:string;engineVersion:string;parameters:Record<string,unknown>}>};
  compositionConstraints?:CompositionConstraint[];
  schemaVersion: 1 | 2;
  notes: string;
  sectionDefinitions: SongPlanSectionDefinition[];
  sectionInstances: SongPlanSectionInstance[];
  previewDirections?: SongPlanPreviewDirection[];
  inspirations?: SongPlanInspiration[];
  composition?: SongPlanComposition;
  compositionDraftMaterial?: {schemaVersion: 1 | 2; entries: CompositionDraftMaterialEntry[]; alternatives?: SourceDerivedAlternative[]};
  conversationDraft?: ConversationDraft;
  arrangement?: ArrangementDocument;
  musicalPlan?: MusicalPlan;
  audioPlan?: SongAudioPlanDocument;
  planAudio?: {schemaVersion:1|2;materialBindings?:SongPlanAudioMaterialBinding[];bindings:Array<{actionId:string;occurrenceId:string;scopeSha256:string;clipId:string;assetId:string;sha256:string;createdFromRevisionId:string}>;checkpoint:Omit<NonNullable<SongPlanAuditions['checkpoint']>,'status'>|null};
};

export type ArrangementSource = {
  assetId: string;
  sha256: string;
  sampleRateHz: number;
  startSample: number;
  endSample: number;
  takeId?: string;
  audioRegionId?: string;
  flipCandidateId?: string;
  previewCandidateId?: string;
  performanceJobId?: string;
};
export type ArrangementTrackKind = 'mix' | 'native_track' | 'estimated_stem' | 'sample';
export type ArrangementTrack = {
  id: string;
  name: string;
  kind: ArrangementTrackKind;
  role: string | null;
  muted: boolean;
  solo: boolean;
  gainDb: number;
  pan: number;
  locks: string[];
};
export type ArrangementClip = {
  recordingProtection?: 'exact_master_pcm';
  id: string;
  trackId: string;
  source: ArrangementSource;
  timelineStartFrame: number;
  sectionInstanceId?: string;
  musicalAnchor?: { tick: number; basis: 'planned' };
  muted: boolean;
  gainDb: number;
  pan: number;
  fadeInFrames: number;
  fadeOutFrames: number;
  playbackRate: 1;
  locks: string[];
};
export type ArrangementDocument = {
  schemaVersion: 1;
  id: string;
  renderSampleRateHz: number;
  grid: {
    sourceCompositionRevisionId: string | null;
    ticksPerQuarter: number;
    tempoMap: { tick: number; bpm: number }[];
    meterMap: { tick: number; numerator: number; denominator: number }[];
    alignmentState: 'planned';
  };
  tracks: ArrangementTrack[];
  clips: ArrangementClip[];
};
export type ArrangementRecordingProtectionCapability = {
  schemaVersion: 1;
  mode: 'exact_master_pcm';
  sourceCodecs: string[];
  sourceChannels: number;
  outputCodec: string;
  sampleRatePolicy: string;
  maxSampleRateHz: number;
  requiresNeutralProcessing: boolean;
  permitsAudibleOverlap: boolean;
  comparisonFormat: string;
  originalAssetsModified: boolean;
  limitation: string;
};
export type ArrangementRecordingProtectionProof = {
  schemaVersion: 1;
  mode: 'exact_master_pcm';
  status: 'verified';
  arrangementSha256: string;
  outputSha256: string;
  sampleRateHz: number;
  channels: 2;
  comparisonFormat: 'interleaved_pcm_f64le';
  regions: Array<{
    clipId: string; assetId: string; sourceSha256: string;
    sourceStartFrame: number; sourceEndFrame: number;
    timelineStartFrame: number; timelineEndFrame: number;
    frameCount: number; sourcePcmSha256: string; renderedPcmSha256: string;
    takeId?: string; audioRegionId?: string;
  }>;
};
export type ArrangementRenderReceipt = {
  headroom?: {version:'attenuate_only_peak_headroom_v1'; inputPeak:number; outputPeak:number; appliedGainDb:number; targetPeakDbfs:-1; preserveExactPcm:boolean; sharedGain:boolean; clippedBeforeEncoding:false; sourceAssetsModified:false; relativeBalancePreserved:true; musicalAcceptance:'unreviewed'; arrangementSha256:string; outputSha256:string; sampleRateHz:number; sampleCount:number};
  productionDisposition?: {schemaVersion:1;status:'stale_unaccepted'|'unaccepted_registration_failed';originalCompilationHash:string;originalPlanRevisionId:string;currentRevisionIdAtCompletion:string;reasonCode:string;automaticallyAccepted:false};
  productionCompilation?: {contentHash:string;status:string};
  candidateReceiptHash?:string;
  recordingProtection?: ArrangementRecordingProtectionProof;
  id?: string;
  arrangementId: string;
  planRevisionId: string;
  activeClipCount: number;
  timelineFrames: number;
  durationMs: number;
  decodedSampleCount: number;
  sampleRateHz: number;
  channels: number;
  decoder: string;
  decoderVersion: string;
  asset: ControlAssetReference & {
    durationMs: number;
    sampleRateHz: number;
    channels: number;
    decodedSampleCount: number;
  };
};
export type ArrangementRenderRecord = Omit<ArrangementRenderReceipt, 'asset'> & {
  id: string;
  sourceAssetIds: string[];
  createdAt: string;
  asset: ControlAssetReference & {
    durationMs: number | null;
    sampleRateHz: number | null;
    channels: number | null;
    decodedSampleCount: number;
  };
};

export type ConversationPassage = {
  schemaVersion: 1; id: string; sequenceId: string; title: string; key: string; tempoBpm: number;
  meter: { numerator: number; denominator: number }; barCount: number;
  tracks: { id: string; name: string; role: string; events: { eventId: string; barOffset: number; start16th: number; duration16ths: number; kind: 'note' | 'rest'; midi?: number | null }[] }[];
  harmony: { eventId: string; barOffset: number; start16th: number; duration16ths: number; symbol: string; voicingMidi: number[] }[];
  abc: { format: string; text: string; sha256: string }; contentSha256: string;
};
export type ConnectedSongDraft = {
  schemaVersion: 1; id: string; title: string; reviewState: 'draft'; userAccepted: false;
  sharedBrief: { key: string; meter: { numerator: number; denominator: number }; baseTempoBpm: number; arc: string; feltPulse: string; hookPhraseKey: string; openingSequenceId: string; pickedSequenceId: string; fastSequenceId: string; returnSequenceId: string };
  barCount: number; durationSeconds: number; tempoMap: { bar: number; bpm: number }[];
  source: Record<string, unknown>;
  score: { format: string; barCount: number; ticksPerBar: number; tracks: { id: string; name: string; role: string }[]; events: Omit<ConnectedSongCompositionEvent, 'sectionInstanceId' | 'partId' | 'phraseId' | 'placementId' | 'transitionId' | 'preservedPassageId' | 'sourceEventId' | 'sourcePassageId' | 'sourceHarmonyIndex'>[] };
  sections: { sequenceId: string; title: string; firstBar: number; barCount: number; tempoBpm: number; status: 'composed'; abc: { format: string; text: string; sha256: string } }[];
  transitions: { fromSequenceId: string; toSequenceId: string; firstBar: number; barCount: number; abc: { format: string; text: string; sha256: string } }[];
  abc: { format: string; text: string; sha256: string }; contentSha256: string;
};
export type ConversationDraft = {
  schemaVersion: 1; style: string; tempoBpm: number | null; feltPulse: string | null;
  pinnedRequirements: string[]; unresolvedChoices: string[]; proposedChoices?: string[];
  sectionIdentities: { id: string; name: string; role: string; lyricsState: 'unresolved' | 'intentionally_instrumental'; recurringIdeas: string[] }[];
  sequence: { id: string; sectionId: string; order: number; approximateBars: { min: number; max: number } | null; treatment: string }[];
  materials: { lyrics: string; referenceNotes: string }; passages: ConversationPassage[]; connectedSong?: ConnectedSongDraft;
};

export type PreviewTrait = 'groove' | 'melody' | 'harmony' | 'riff_character' | 'lyrics_phrasing' | 'drums' | 'bass_movement' | 'texture' | 'dynamics' | 'transition';
export type SongPlanPreviewDirection = {
  previewSetId: string;
  sourcePlanRevisionId: string;
  sourceSongId?: string;
  sourceSectionDefinitionId?: string;
  sectionDefinitionId: string;
  sectionInstanceId: string | null;
  candidateId: string;
  keepTraits: PreviewTrait[];
  changeTraits: PreviewTrait[];
  note: string | null;
  status: 'direction_only';
};
export type SongPlanInspiration = { audioRegionId: string; role: AudioInspirationRole; mode: 'reference_only' };

export type SongPlanRevision = {
  id: string;
  songPlanId: string;
  parentRevisionId: string | null;
  revisionNumber: number;
  origin: SongPlanRevisionOrigin;
  summary: string | null;
  schemaVersion: 1 | 2;
  document: SongPlanDocument;
  createdAt: string;
};

export type OwnerInputVerification = {planRevisionId:string;ownerInputHash:string|null;verified:boolean;unavailable?:boolean};
export type SongPlanRead = {
  ownerInputVerification?: OwnerInputVerification;
  songPlanId: string;
  songId: string;
  currentRevision: SongPlanRevision;
  undoTarget: { id: string; revisionNumber: number; document: SongPlanDocument } | null;
};

export type CoproducerContextKind =
  | 'song'
  | 'plan_revision'
  | 'section_definition'
  | 'section_instance'
  | 'take'
  | 'preview_set'
  | 'preview_candidate'
  | 'audio_asset'
  | 'audio_region'
  | 'inspiration'
  | 'flip_candidate';
export type CoproducerCompositionSelection = {
  targetKind: 'section' | 'phrase' | 'part';
  sectionInstanceId: string;
  occurrence: number;
  firstBar: number;
  barCount: number;
  partId: string | null;
  role: string | null;
  eventIds: string[];
  phraseIds: string[];
};
export type CoproducerContext = {
  kind: CoproducerContextKind;
  id: string;
  evaluationId?: string;
  compositionSelection?: CoproducerCompositionSelection;
  rationalSelection?: RationalSelection;
};
export type CoproducerThread = {
  id: string;
  songId: string;
  createdAt: string;
  updatedAt: string;
};
export type CoproducerMessage = {
  id: string;
  role: 'user' | 'assistant';
  kind: string;
  content: string;
  context: (CoproducerContext & { requestKey?: string; materials?: { lyrics: string; referenceNotes: string }; conversationMode?: boolean; recoveryContext?: { kind: 'saved_outline_recovery'; failureMessageId: string; requestMessageId: string; baseRevisionId: string; normalization: { kind: 'outline_sequence_zero_based_to_one_based'; path: 'operations[0].outline.sequence'; originalOrders: number[]; canonicalOrders: number[]; rawProposalSha256: string; normalizedProposalSha256: string } };alternativeDecision?:{slot:'A'|'B'|'C';sourcePlanRevisionId:string;sourceCompositionSha256:string;chosenCompositionSha256:string} }) | null;
  proposalId: string | null;
  createdAt: string;
};
export type RationalSelection={occurrenceId:string;partId:string;allowedChanges?:string[];alternatives?:boolean;voiceId?:string;startBeat?:RationalBeat;endBeat?:RationalBeat};
export type RationalPhraseEvent={kind:'note'|'rest'|'chord';startBeat:RationalBeat;durationBeats:RationalBeat;midi?:number|null;pitchesMidi?:number[]|null;velocity?:number|null};
export type RationalPhraseReplacement={type:'replace_rational_phrase';occurrenceId:string;partId:string;voiceId:string;startBeat:RationalBeat;endBeat:RationalBeat;eventIds:string[];events:RationalPhraseEvent[];baseCompositionSha256:string;basePhraseSha256:string};
export type RationalCompositionChange={eventId:string;midi?:number|null;pitchesMidi?:number[]|null;startBeat?:{n:number;d:number}|null;durationBeats?:{n:number;d:number}|null;velocity?:number|null};
export type CoproducerOperation =
  | {type:"edit_reinterpretation_alternative";version:1;baseRevisionId:string;baseDocumentSha256:string;predecessorSelection:ReinterpretationDraftSelection;rationalSelection:RationalSelection;edits:(RationalPhraseReplacement|{type:"edit_rational_composition";occurrenceId:string;partId:string;allowedChanges?:string[];baseCompositionSha256:string;changes:RationalCompositionChange[]})[];successorSelection:ReinterpretationDraftSelection}
  | {type:"assign_part_performer";partId:string;profileId:string;profileSha256:string;explanation:string;binding:NonNullable<SongPlanDocument["performance"]>["partBindings"][number];sampleRateHz:number;baseRevisionId:string}
  | {type:"rational_composition_alternatives";occurrenceId:string;partId:string;baseRevisionId:string;baseCompositionSha256:string;allowedChanges:string[];voiceId?:string;startBeat?:RationalBeat;endBeat?:RationalBeat;eventIds?:string[];basePhraseSha256?:string;variants:{slot:"A"|"B"|"C";label:string;changes?:RationalCompositionChange[];events?:RationalPhraseEvent[];composition?:CompositionV3;compositionSha256:string}[]}
  | RationalPhraseReplacement
  | {type:"edit_rational_composition";occurrenceId:string;partId:string;allowedChanges?:string[];baseCompositionSha256:string;changes:RationalCompositionChange[]}
  | {type:"compose_reviewed_plan";runId:string;reviewId:string;planSha256:string;referenceSetSha256:string;compositionSha256:string;composition:CompositionV3}
  | { type: 'develop_connected_song'; connectedSong: ConnectedSongDraft }
  | { type: 'set_outline'; draft: ConversationDraft }
  | { type: 'create_passage' | 'revise_passage'; sequenceId: string; passage: ConversationPassage; baseContentSha256?: string }
  | {
      type: 'draft_song_composition';
      title: string; key: string; meter: { numerator: number; denominator: number }; barCount: number;
      sectionDefinitionIds: string[]; sectionInstanceIds: string[]; motifIds: string[];
      eventCount: number; harmonyEventCount: number; basePlanRevisionId: string;
      baseDocumentSha256: string; compositionSha256: string; disposition: 'proposal_open'; explanation: string;
    }
  | {
      type: 'replace_composition_phrase' | 'change_composition_rhythm' | 'replace_instrument_role_phrase';
      sectionInstanceId: string; firstBar: number; barCount: number; partId: string; role: string; phraseId: string;
      eventIds: string[]; compositionSelection: CoproducerCompositionSelection; selectionSha256: string; basePlanRevisionId: string; baseCompositionSha256: string;
      changes: { sourceEventId: string | null; bar: number; start16th: number; duration16ths: number; kind: 'note' | 'rest'; midi?: number | null }[];
      changedEventIds: string[]; harmonyChanges: []; explanation: string; requestMessageId: string;
    }
  | {
      type: 'change_composition_harmony' | 'change_composition_voicing';
      sectionInstanceId: string; firstBar: number; barCount: number; compositionSelection: CoproducerCompositionSelection; selectionSha256: string;
      basePlanRevisionId: string; baseCompositionSha256: string; changedEventIds: string[];
      harmonyChanges: { eventId: string; firstBar: number; before: { symbol: string; bassMidi: number | null; voicingMidi: number[] | null }; after: { symbol: string; bassMidi: number | null; voicingMidi: number[] | null } }[];
      explanation: string; requestMessageId: string;
    }
  | {
      type: 'edit_upper_acoustic_pitches';
      sectionInstanceId: string;
      transitionId: string | null;
      basePlanRevisionId: string;
      baseCompositionSha256: string;
      contextSnapshotSha256: string;
      firstBar: number;
      barCount: number;
      changes: { eventId: string; voiceId: string; globalBar: number; start16th: number; duration16ths: number; beforeMidi: number; afterMidi: number }[];
      explanation: string;
      voicingChanges: { firstBar: number; symbol: string; beforeMidi: number[]; afterMidi: number[] }[];
      preserved: string[];
      requestMessageId: string;
    }
  | ConnectedSongCompositionEditReceipt
  | ConnectedSongCompositionRhythmEditReceipt
  | {
      type: 'set_field';
      target: { kind: 'plan'; id: null };
      field: 'notes';
      value: string;
      preserveMelody: null;
    }
  | {
      type: 'set_field';
      target: { kind: 'section_definition'; id: string };
      field: 'musicalNotes' | 'style' | 'feltPulse';
      value: string;
      preserveMelody: null;
    }
  | {
      type: 'set_field';
      target: { kind: 'section_definition'; id: string };
      field: 'lyricsState';
      value: SongPlanLyricsState;
      preserveMelody: null;
    }
  | {
      type: 'set_field';
      target: { kind: 'section_definition'; id: string };
      field: 'tempoBpm';
      value: number;
      preserveMelody: null;
    }
  | {
      type: 'set_field';
      target: { kind: 'section_instance'; id: string };
      field: 'treatment' | 'style' | 'feltPulse';
      value: string;
      preserveMelody: true | null;
    }
  | {
      type: 'set_field';
      target: { kind: 'section_instance'; id: string };
      field: 'tempoBpm';
      value: number;
      preserveMelody: true | null;
    }
  | { type: 'add_occurrence'; instanceId: string; sectionDefinitionId: string; afterInstanceId: string | null; order: number; occurrence: number; treatment: string; preserveMelody: true | null }
  | { type: 'reorder_occurrence'; instanceId: string; fromOrder: number; toOrder: number; fromOccurrence: number; toOccurrence: number; preserveMelody: true | null }
  | { type: 'add_preview_direction'; previewSetId: string; candidateId: string; candidateSlot: PreviewSlot; sourcePlanRevisionId: string; sectionDefinitionId: string; sectionInstanceId: string | null; keepTraits: PreviewTrait[]; changeTraits: PreviewTrait[]; note: string | null; status: 'direction_only' }
  | { type: 'attach_inspiration'; audioRegionId: string; role: AudioInspirationRole; mode: 'reference_only' };
export type CoproducerProposal = {
  saveDisposition?: 'working_draft' | null;
  id: string;
  threadId: string;
  songId: string;
  baseRevisionId: string;
  baseRevisionNumber: number;
  status: 'proposed' | 'applied' | 'dismissed' | 'stale';
  summary: string;
  rationale: string;
  assumptions: string[];
  questions: string[];
  warnings: string[];
  keep?: string[];
  noChange?: string[];
  operations: CoproducerOperation[];
  beforeDocument: SongPlanDocument;
  afterDocument: SongPlanDocument;
  providerUsage: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    requested?: { deployment: string; reasoningEffort: string; maxOutputTokens: number; store: false };
    reported?: {
      model: string | null;
      responseId: string | null;
      usage: { inputTokens: number; outputTokens: number; totalTokens?: number; cachedInputTokens?: number; reasoningTokens?: number } | null;
    };
  } | null;
  providerDeployment: string | null;
  appliedRevisionId: string | null;
  appliedRevisionNumber: number | null;
  createdAt: string;
  updatedAt: string;
};
export type RecoverableCoproducerProposal = {
  failureMessageId: string;
  requestMessageId: string;
  baseRevisionId: string;
  summary: string;
  normalization: 'outline_sequence_zero_based_to_one_based';
};
export type CoproducerHistory = {
  thread: CoproducerThread | null;
  messages: CoproducerMessage[];
  proposals: CoproducerProposal[];
  proposalRequests?: CoproducerProposalRequest[];
  recoverableProposals?: RecoverableCoproducerProposal[];
  invalidProposalRevisions?: InvalidProposalRevision[];
};
export type ConversationSourceSelection = {
  kind: 'audio_asset' | 'audio_region';
  id: string;
  role: 'from_request' | 'musical_material' | 'semantic_progression' | 'sonic_reference';
  semanticProgression: boolean;
};
export type AppliedSourceSelection = ConversationSourceSelection & {
  assetId: string; label: string; sha256: string;
  startSample: number; endSample: number; sampleRateHz: number;
};
export type CreateCoproducerProposalInput = {
  baseRevisionId: string;
  message: string;
  context?: CoproducerContext;
  sourceSelections?: ConversationSourceSelection[];
  mode?: 'conversation';
  audioIntent?: 'audition';
  executionPolicy?: 'delegated' | 'collaborative';
  planOccurrenceId?: string;
  alternativeSelection?: ReinterpretationDraftSelection;
  alternativeEditSelection?: ReinterpretationDraftSelection;
  alternativeAuditionMode?: 'complete_score_experiment';
  materials?: { lyrics: string; referenceNotes: string };
};

export type SongPlanRevisionInput = {
  baseRevisionId: string;
  document: SongPlanDocument;
  origin: SongPlanRevisionOrigin;
  summary?: string;
  restoreFromRevisionId?: string;
};

export type PreviewSlot = 'A' | 'B' | 'C';
export type CanonicalPreviewInput = {
  version: 1;
  intent: 'generated_interpretation_preview';
  planRevisionId: string;
  compositionSha256: string;
  proposalId: string;
  occurrenceId: string;
  range: { startBeat: RationalBeat; endBeat: RationalBeat };
  melody: { voiceId: string; eventIds: string[] };
  harmony: { mode: 'canonical' | 'none'; eventIds: string[]; acknowledged: true };
  purpose: 'vocal' | 'instrumental';
  settings: Omit<PreviewSettings, 'cot'> & { style: string; cot: 'melody' | 'full' };
  seeds: Record<PreviewSlot, number>;
};
export type CanonicalPreviewPreflightResponse = {
  preparation: {
    format: 'service-road-canonical-preview-preflight-v1';
    status: 'prepared_with_losses' | 'blocked';
    intent: 'generated_interpretation_preview';
    productionReady: false;
    generatedAudioChecked: false;
    jobsCreated: 0;
    validation: Record<string, unknown>;
    receipt: Record<string, unknown>;
    baseProjection: Record<string, unknown>;
    candidates: Array<Record<string, unknown>>;
    findings: Array<Record<string, unknown>>;
    losses: Array<Record<string, unknown>>;
    preparedRequests: Array<Record<string, unknown>>;
    reportSha256: string;
  };
  execution: {
    providerContacted: false; jobsCreated: 0; rendererConfigured: boolean;
    dispatchEnabled: boolean; productionReady: false;
  };
};
/** Canonical occurrence previews are separate from legacy section-direction previews. */
export type CanonicalPreviewCandidateRead = Omit<PreviewCandidateRead, 'mutation'> & {
  mutation?: PreviewCandidateMutation;
  label: string;
  compositionSha256: string;
  projection: Record<string, unknown>;
  lyricSelection: Record<string, unknown>;
  effectiveMusicalConditioningSha256: string;
};
export type CanonicalPreviewSetRead = {
  id: string;
  songId: string;
  idempotencyKey: string;
  sourcePlanRevisionId: string;
  scopeKind: 'canonical_occurrence_v1';
  decision: PreviewDecisionRead | null;
  scoreDecision?: { status: 'applied'; slot: PreviewSlot; candidateId: string; planRevisionId: string; isCurrentRevision: boolean } | null;
  scope: {
    version: 1;
    kind: 'canonical_occurrence_v1';
    intent: 'generated_interpretation_preview';
    proposalId: string;
    occurrenceId: string;
    planRevisionId: string;
    compositionSha256: string;
    preparationSha256: string;
    range: CanonicalPreviewInput['range'];
    melody: CanonicalPreviewInput['melody'];
    harmony: CanonicalPreviewInput['harmony'];
    purpose: CanonicalPreviewInput['purpose'];
  };
  preparationEvidence: {
    receipt: Record<string, unknown>;
    losses: Array<Record<string, unknown>>;
    validation: Record<string, unknown>;
    reportSha256: string;
    productionReady: false;
  };
  status: string;
  createdAt: string;
  candidates: CanonicalPreviewCandidateRead[];
};
export type CreateCanonicalPreviewInput = CanonicalPreviewInput & { preparationSha256: string };
export type PreviewSettings = {
  cot: 'off' | 'melody' | 'full';
  guidance_scale: number;
  num_inference_steps: number;
  semantic_min_tokens: number;
  semantic_max_tokens: number;
};
export type PreviewContextInput = {
  lyrics: string | null;
  instrumentalOnly: boolean;
  style: string;
  tempoBpm?: number;
  feltPulse?: string;
  settings: PreviewSettings;
};
export type PreviewContextRead = PreviewContextInput & {
  abc: string | null;
  abcSource: 'plan_asset' | 'none';
  abcAssetId: string | null;
  abcSha256: string | null;
};
export type PreviewCandidateMutation = {
  description: string;
  changes: Record<string, string>;
};
export type OutcomeEvidence = Record<string, unknown>;
export type PreviewCandidateInput = {
  slot: PreviewSlot;
  seed: number;
  mutation: PreviewCandidateMutation;
};
export type CreatePreviewSetInput = {
  planRevisionId: string;
  sectionDefinitionId: string;
  sectionInstanceId?: string;
  context: PreviewContextInput;
  constraints: { locked: string[]; allowedToVary: string[] };
  candidates: PreviewCandidateInput[];
};
export type PreviewDecisionInput = {
  closestCandidateId: string | null;
  keepTraits: string[];
  changeTraits: string[];
  note?: string | null;
};
export type PreviewDecisionRead = PreviewDecisionInput & { note: string | null };
export type PreviewCandidateRead = {
  id: string;
  previewSetId: string;
  slot: PreviewSlot;
  status: string;
  generationId: string;
  seed: number;
  mutation: PreviewCandidateMutation;
  compiledRequest: Record<string, unknown>;
  compiledRequestHash: string;
  requestHash: string;
  submittedRequestSha256: string | null;
  submittedAbcSha256: string | null;
  submittedSettings: Record<string, unknown>;
  effectiveSettings: Record<string, unknown> | null;
  receipt: Record<string, unknown> | null;
  outcomeEvidence?: OutcomeEvidence | null;
  timing: Record<string, unknown> | null;
  failure: { code?: string | null; message?: string | null } | null;
  job: { id: string; status: string; attemptCount?: number } | null;
  takes: ControlTake[];
  audio: ControlAssetReference | null;
  abc: ControlAssetReference | null;
  receiptAsset: ControlAssetReference | null;
  createdAt: string;
};
export type PreviewSetRead = {
  id: string;
  idempotencyKey?: string;
  songId: string;
  songPlanId: string;
  sourcePlanRevisionId: string;
  sectionDefinitionId: string;
  sectionInstanceId: string | null;
  requestSha256: string;
  compilerVersion: string;
  context: PreviewContextRead;
  sectionSnapshot: Record<string, unknown>;
  constraints: { locked: string[]; allowedToVary: string[] };
  decision: PreviewDecisionRead | null;
  decisionAt: string | null;
  appliedPlanRevisionId: string | null;
  status: string;
  createdAt: string;
  candidates: PreviewCandidateRead[];
};

export type ControlAssetReference = {
  id: string;
  sha256: string;
  contentType: string;
  byteCount: number;
  contentUrl: string;
};

export type ControlAsset = ControlAssetReference & {
  durationMs: number | null;
  sampleRateHz: number | null;
  channels: number | null;
  /** Present only when the control plane has exact decoded frame evidence. */
  decodedSampleCount?: number | null;
};

export type ControlTake = {
  id: string;
  generationId: string;
  name: string;
  createdAt: string;
  createdAtSource: 'renderer_completed' | 'browser_track_created' | 'source_completed' | 'database_imported';
  generation: {
    status: 'queued' | 'starting_renderer' | 'running' | 'succeeded' | 'failed';
    submittedAt: string | null;
    startedAt: string | null;
    completedAt: string | null;
    wallMs: number | null;
    audioDurationMs: number | null;
    rtf: number | null;
  };
  audio: ControlAsset;
  score: ControlAssetReference | null;
  receipt: ControlAssetReference;
  evaluation?: TakeEvaluationRead | null;
  commit?: { id: string; planRevisionId: string; manifestSha256: string };
  sourcePlan?: {
    revisionNumber: number;
    sections: TakeEvaluationSourceSection[];
  };
};

export type TakeEvaluationRating = 'keep' | 'maybe' | 'reject';
export type TakeEvaluationTraitState = 'keep' | 'change' | 'unsure';
export type TakeEvaluationTraitName =
  | 'structure'
  | 'melody'
  | 'harmony'
  | 'lyrics'
  | 'vocal_phrasing'
  | 'groove'
  | 'drums'
  | 'bass'
  | 'guitar'
  | 'tone'
  | 'dynamics'
  | 'transitions'
  | 'ending';
export type TakeEvaluationTrait = {
  trait: TakeEvaluationTraitName;
  state: TakeEvaluationTraitState;
  note?: string;
};
export type TakeEvaluationSectionInput = {
  sectionInstanceId: string;
  traits: TakeEvaluationTrait[];
  note?: string;
};
export type TakeEvaluationInput = {
  rating?: TakeEvaluationRating | null;
  worked?: string[];
  needsWork?: string[];
  note?: string;
  sections?: TakeEvaluationSectionInput[];
};
export type TakeEvaluationSourceSection = {
  sectionInstanceId: string;
  sectionDefinitionId: string | null;
  name: string;
  kind: string | null;
  occurrence: number;
  order: number;
  startBeat?: { n: number; d: number };
  durationBeats?: { n: number; d: number };
};
export type TakeEvaluationRead = TakeEvaluationInput & {
  id: string;
  takeId?: string;
  commitId: string;
  sourcePlanRevisionId: string;
  sourcePlanRevisionNumber: number;
  manifestSha256: string;
  evaluator?: string;
  createdAt?: string;
  updatedAt?: string;
};

export type ControlGeneration = {
  id: string;
  projectId: string;
  songId: string;
  status: 'queued' | 'starting_renderer' | 'running' | 'succeeded' | 'failed';
  requestHash: string;
  submittedRequestHash: string;
  submittedSettings: Record<string, unknown>;
  effectiveReceipt: Record<string, unknown> | null;
  outcomeEvidence?: OutcomeEvidence | null;
  submittedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  wallMs: number | null;
  audioDurationMs: number | null;
  rtf: number | null;
  failureCode: string | null;
  failureMessage: string | null;
};

export type ControlGenerationResult = {
  generation: ControlGeneration;
  takes: Array<{
    id: string;
    name: string;
    createdAt: string;
    createdAtSource: 'renderer_completed' | 'browser_track_created' | 'source_completed' | 'database_imported';
    audio: ControlAsset;
    score: ControlAssetReference | null;
    receipt: ControlAssetReference;
  }>;
};

export type RendererCapabilityReport = {
  schemaVersion: number;
  applicationLimits: Record<string, unknown>;
  rendererEvidence: Record<string, unknown>;
  textBudget: {
    lyrics: Record<string, unknown>;
    style: Record<string, unknown>;
    abc: Record<string, unknown>;
    estimatedInputTokens: number;
    tokenEstimate: Record<string, unknown>;
  };
  outputBudget: Record<string, unknown>;
  requirements: Array<{ id: string; classification: string; state: string; detail: string }>;
  outcomeEvidence: Record<string, unknown>;
  limitations: Array<{ code: string; classification: string; detail: string }>;
};

export type RendererRequest = {
  lyrics: string;
  seed: number;
  options: Record<string, unknown>;
};

export type SongCommitSettings = {
  seed: number;
  cot: 'off' | 'melody' | 'full';
  guidance_scale: number;
  num_inference_steps: number;
  semantic_min_tokens: number;
  semantic_max_tokens: number;
  unresolvedAsInstrumental: boolean;
  useCompositionProjection: boolean;
  compositionProjectionPartIds?: string[];
  compositionProjectionMode?: 'selected_parts' | 'complete_score_experimental';
  compositionProjectionHarmony?: {mode:'canonical'|'none';eventIds:string[]};
};

export type SongCommitCompositionProjection = {
  status: 'ready' | 'review_required' | 'blocked';
  selected: boolean;
  includedInRendererRequest: boolean;
  planRevisionId: string;
  sourcePlanRevisionId: string | null;
  compositionSha256: string | null;
  candidateAbcSha256: string | null;
  candidateAbcUtf8Bytes: number | null;
  barCount: number | null;
  preserved: string[];
  textOnly: string[];
  manifestOnly?: string[];
  unsupported: string[];
  dropped: string[];
  reason: string | null;
} & (
  | {
      version: 'composition-score-to-yue2-abc-v1';
      tracks: { id: string; declaration: string; barCount: number; eventCount: number; notes: number; rests: number; chords: number; tiedEvents: number; pitchRangeMidi: { minimum: number; maximum: number } | null }[];
    }
  | {
      version: 'connected-composition-event-grid-to-yue2-abc-v1' | 'rational-composition-to-yue2-abc-v1' | 'rational-composition-to-native-yue2-abc-v2' | 'rational-composition-to-native-yue2-abc-v3' | 'rational-composition-full-score-to-yue2-abc-experimental-v1' | 'rational-composition-full-score-export-v2';
      mode?: 'complete_score_experimental';
      experimental?: boolean;
      percussionMappings?: Array<{eventId:string;midi:number;source:string;name:string|null}>;
      abcTracks?: Array<{trackId:string;partId:string;percussion:boolean;sourceVoiceIds:string[];sourceEventIds:string[]}>;
      nativeAssignments?: Array<{partId:string;nativeVoice:'Vocal'|'Ins'}>;
      harmonySelection?: {mode:'canonical'|'none';eventIds:string[];selectionSha256:string};
      harmonyLineage?: Array<{sourceHarmonyId:string;occurrenceId:string;nativeVoice:'Vocal';symbol:string;startBeat:{n:number;d:number};durationBeats:{n:number;d:number}}>;
      nativeCompatibility?: {dialect:string;supported:boolean;advisoryOnly:boolean;exactScoreEnforcement:boolean;upstreamHelperExecuted:boolean;nativeSerializerExecuted:boolean;generatedAudioChecked:boolean;[key:string]:unknown};
      timeline?: Record<string,unknown>;
      durationBeats?: { n: number; d: number };
      durationSeconds?: { n: number; d: number };
      eventLineage?: Array<{ sourceEventId: string | null; sourceVoiceId: string | null; occurrenceId: string | null; startBeat: { n: number; d: number }; durationBeats: { n: number; d: number }; padding?: boolean }>;

      selectedParts: { partId: string; trackId: string; name: string; role: string; eventCount: number; noteCount: number; restCount: number; sourceEventIds: string[] }[];
      sourceEventKinds?: Record<string, number>;
      droppedEventKinds: Record<string, number>;
      tracks: { partId: string; trackId: string | null; name: string; role: string; selected: boolean; eventCount: number; eventKinds: Record<string, number> }[];
    }
);

export type SongCommitPreflightInput = {
  planRevisionId: string;
  commitId: string;
  clientGenerationId: string;
  idempotencyKey: string;
  createdAt: string;
  settings: SongCommitSettings;
};

export type SongCommitPreflightReadinessItem = {
  classification: string;
  label: string;
  detail: string;
};

export type SongCommitPreflight = {
  commitId: string;
  generationId: string;
  planId: string;
  planRevisionId: string;
  revisionNumber: number;
  manifest: unknown;
  compositionProjection?: SongCommitCompositionProjection | null;
  manifestSha256: string;
  rendererRequest: unknown;
  requestHash: string;
  readiness: {
    ready: boolean;
    items: SongCommitPreflightReadinessItem[];
  };
  renderer: {
    model: string | null;
    backend: string | null;
    revision: string | null;
    imageDigest: string | null;
    configured: boolean;
    readinessProbed: boolean;
    gpuAction: string;
  };
};

export type SongCommitInput = SongCommitPreflightInput & {
  manifestSha256: string;
};

export type SongCommitManifestSummary = {
  planRevisionNumber?: number;
  previewDirections?: unknown[];
  abcFragments?: unknown[];
  [key: string]: unknown;
};

export type SongCommitRecord = {
  id: string;
  commitId?: string;
  songId: string;
  generationId: string;
  planId: string;
  planRevisionId: string;
  revisionNumber: number;
  status: string;
  manifestSha256: string;
  createdAt: string;
  manifest: SongCommitManifestSummary;
  [key: string]: unknown;
};

export type SongCommitJob = {
  id: string;
  status: string;
  attemptCount?: number;
};

export type SongCommitGenerationSummary = {
  id: string;
  status: 'queued' | 'starting_renderer' | 'running' | 'succeeded' | 'failed';
  requestHash: string;
  submittedRequestHash: string;
  submittedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  wallMs: number | null;
  audioDurationMs: number | null;
  rtf: number | null;
  failureCode: string | null;
  failureMessage: string | null;
};

export type SongCommitStatusRead = {
  commit: SongCommitRecord;
  generation: SongCommitGenerationSummary;
  job: SongCommitJob | null;
};

export type SongCommitSubmissionRead = SongCommitStatusRead & {
  reused: boolean;
};

export type SongCommitResultRead = {
  commit: SongCommitRecord;
  result: ControlGenerationResult | null;
};

export type UploadResponse = { asset: ControlAsset; deduplicated: boolean };

export type AudioRegionIntent = 'literal_sample' | 'flip' | 'inspiration';
export type AudioSampleType = 'one_shot' | 'loop';
export type AudioRegionSourceRole = 'source' | 'estimated_stem';
export type AudioInspirationRole =
  | 'groove'
  | 'guitar_tone'
  | 'riff_character'
  | 'melody'
  | 'harmony'
  | 'drums'
  | 'vocal_phrasing'
  | 'arrangement'
  | 'general';
export type AudioFlipSlot = 'A' | 'B' | 'C';
export type AudioFlipChoice = AudioFlipSlot | 'none';

export type AudioWaveformLevel = {
  samplesPerBin: number;
  minMax: number[];
};

export type EstimatedStemRole = 'drums' | 'bass' | 'other' | 'vocals' | 'guitar' | 'piano';

export type EstimatedStemChoice = {
  assetId: string;
  stemRole: EstimatedStemRole;
  sharedStemRoles?: EstimatedStemRole[];
};

export type AudioLibraryAsset = {
  songId: string;
  asset: ControlAsset;
  fileName: string;
  role: 'source' | 'flip_candidate' | 'estimated_stem';
  /** Model that produced an estimated stem, from its saved receipt. */
  stemModel?: string;
  estimatedStemChoices?: EstimatedStemChoice[];
  stemRole?: EstimatedStemRole;
  sharedStemRoles?: EstimatedStemRole[];
  waveformLevels: AudioWaveformLevel[];
  decodeSampleRateHz: number;
  sampleCount: number;
  sourceAssetId?: string | null;
  variant?: AudioFlipSlot;
};

export type EstimatedStemOutput = {
  name: EstimatedStemRole;
  label: string;
  estimated: true;
  assetId: string;
  fileName: string;
  contentUrl: string;
  sha256: string;
  byteCount: number;
  sampleRateHz: number;
  channels: number;
  sampleCount: number;
};

export type StemSourceRegion = { startSample: number; endSample: number; sampleRateHz: number };

export type StemSeparationJob = {
  id: string;
  songId: string;
  sourceAssetId: string;
  sourceSha256: string;
  sourceRegion?: StemSourceRegion;
  modelName?: 'htdemucs_6s' | 'bs_roformer_sw';
  status: 'accepted' | 'running' | 'succeeded' | 'failed' | 'interrupted' | 'outcome_unknown';
  estimated: true;
  createdAt: string;
  updatedAt: string;
  stems: EstimatedStemOutput[];
  receipt?: Record<string, unknown>;
  error?: { code: string; message: string };
};

export type StemSeparationCapability = {
  available: boolean;
  state: 'ready' | 'provisional_audition' | 'unavailable' | 'disabled';
  execution: 'local';
  automaticDownloads: false;
  estimated: true;
  stemNames: EstimatedStemRole[];
  variants?: Array<StemSeparationCapability & { modelName: 'htdemucs' | 'htdemucs_6s' }>;
  diagnostic?: string;
  limits: { maxDurationSeconds: number; maxInputBytes: number; timeoutMs: number; concurrentJobs: number };
  model: { family: string; revision: string; sha256: string; license: string; licenseUrl: string; sourceUrl: string };
};

export type AudioFlipCandidate = {
  id: string;
  slot: AudioFlipSlot;
  asset: ControlAsset;
  recipe: Record<string, unknown>;
};

export type AudioFlipSet = {
  id: string;
  algorithmVersion: string;
  candidates: AudioFlipCandidate[];
  selectedSlot: AudioFlipChoice | null;
  keptCandidateId: string | null;
};

export type AudioRegion = {
  id: string;
  songId: string;
  sourceAssetId: string;
  sourceRole: AudioRegionSourceRole;
  startSample: number;
  endSample: number;
  sampleRateHz: number;
  startSeconds: number;
  endSeconds: number;
  label: string;
  intent: AudioRegionIntent;
  sampleType: AudioSampleType | null;
  tempoBpm: number | null;
  musicalKey: string | null;
  inspirationRole: AudioInspirationRole | null;
  sectionId: string | null;
  sectionInstanceId: string | null;
  planRevisionId: string | null;
  flipSets: AudioFlipSet[];
};

export type AudioWorkbench = {
  assets: AudioLibraryAsset[];
  regions: AudioRegion[];
};

export type AudioRegionInput = {
  sourceAssetId: string;
  startSample: number;
  endSample: number;
  sampleRateHz: number;
  label?: string;
  intent: AudioRegionIntent;
  sampleType?: AudioSampleType | null;
  tempoBpm?: number | null;
  musicalKey?: string | null;
  inspirationRole?: AudioInspirationRole | null;
  sectionId?: string | null;
  planRevisionId?: string | null;
};

export type AudioRegionUpdate = Partial<AudioRegionInput>;

export class ControlApiError extends Error {
  status: number;
  code: string | undefined;
  details: Record<string, unknown> | undefined;

  constructor(message: string, status: number, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ControlApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/control${path}`, {
    ...init,
    headers: {
      ...(init?.body instanceof Blob ? {} : { 'content-type': 'application/json' }),
      ...init?.headers
    }
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: { message?: string; code?: string; details?: Record<string, unknown> } } | null;
    throw new ControlApiError(payload?.error?.message || `${response.status} ${response.statusText}`, response.status, payload?.error?.code, payload?.error?.details);
  }
  return response.json() as Promise<T>;
}

export const controlHealth = () => request<{ status: string; service: string }>('/healthz');
export const listProjects = () => request<{ projects: ControlProject[] }>('/v1/projects');
export const listAllSongs = () => request<{ songs: ControlSong[] }>('/v1/songs');
export const getSong = (songId: string) => request<{ song: ControlSong }>(`/v1/songs/${encodeURIComponent(songId)}`);
export const createProject = (name: string, externalKey?: string) => request<{ project: ControlProject }>('/v1/projects', {
  method: 'POST', body: JSON.stringify({ name, ...(externalKey ? { externalKey } : {}) })
});
export const listSongs = (projectId: string) => request<{ songs: ControlSong[] }>(`/v1/projects/${encodeURIComponent(projectId)}/songs`);
export const renameSong = (songId: string, name: string) => request<{ song: ControlSong }>(`/v1/songs/${encodeURIComponent(songId)}`, { method: 'PATCH', body: JSON.stringify({ name }) });
export const createSong = (projectId: string, name: string, externalKey?: string) => request<{ song: ControlSong }>(`/v1/projects/${encodeURIComponent(projectId)}/songs`, {
  method: 'POST', body: JSON.stringify({ name, ...(externalKey ? { externalKey } : {}) })
});
export type PlannedPart = { role: string; name: string; origin: 'generate' | 'source'; sources: { regionId: string; use: string }[] };
/** Planning step 2: which parts the song has and where each comes from. */
export const readPartList = (songId: string, input: { request: string; instrumental: boolean; sources: { regionId: string; use: string; part?: string }[] }) =>
  request<{ partList: { version: 1; instrumental: boolean; parts: PlannedPart[] } }>(`/v1/songs/${encodeURIComponent(songId)}/part-list`, { method: 'POST', body: JSON.stringify(input) });
export const listTakes = (songId: string) => request<{ takes: ControlTake[] }>(`/v1/songs/${encodeURIComponent(songId)}/takes`);
export const getSongPlan = (songId: string) => request<{ plan: SongPlanRead | null }>(`/v1/songs/${encodeURIComponent(songId)}/plan`);
export const getCoproducerHistory = (songId: string) => request<CoproducerHistory>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/history`
);
export const recoverCoproducerProposal = (songId: string, input: { failureMessageId: string; baseRevisionId: string }) => request<{
  thread: CoproducerThread;
  messages: CoproducerMessage[];
  proposal: CoproducerProposal;
  plan?: SongPlanRead;
  draftSaved: boolean;
  recovered: true;
  reused: boolean;
}>(`/v1/songs/${encodeURIComponent(songId)}/coproducer/recover`, {
  method: 'POST', body: JSON.stringify(input)
});
export type CoproducerProposalRequest = {
  version: 1; id: string; songId: string; baseRevisionId: string; idempotencyKey?: string | null;
  status: 'admitted' | 'preparing' | 'armed' | 'running' | 'saving' | 'succeeded' | 'failed' | 'superseded' | 'not_dispatched' | 'outcome_unknown';
  terminal: boolean; pollAfterMs: number; providerDispatched: boolean | null; statusUrl?: string; createdAt?: string; updatedAt?: string;
  error?: { code: string; message: string };
};
export const getCoproducerProposalRequest = (songId: string, requestMessageId: string) => request<{
  proposalRequest: CoproducerProposalRequest; result?: SongConversationResponse;
}>(`/v1/songs/${encodeURIComponent(songId)}/coproducer/proposal-requests/${encodeURIComponent(requestMessageId)}`);
/** Older score/Plan call sites still await a proposal, but each HTTP request is
 * short. Waiting uses only exact-identity GETs, never a repeated model POST. */
export async function createCoproducerProposal(songId: string, input: CreateCoproducerProposalInput): Promise<{
  thread: CoproducerThread; messages: CoproducerMessage[]; proposal: CoproducerProposal; plan?: SongPlanRead; draftSaved?: boolean;
}> {
  let result = await request<SongConversationResponse>(`/v1/songs/${encodeURIComponent(songId)}/coproducer/proposals`, {
    method: 'POST', headers: {'Idempotency-Key': crypto.randomUUID()}, body: JSON.stringify(input)
  });
  const binding = result.proposalRequest;
  while (result.proposalRequest && !result.proposalRequest.terminal) {
    await new Promise(resolve => setTimeout(resolve, Math.max(1000, Math.min(10000, result.proposalRequest!.pollAfterMs || 3000))));
    const status = await getCoproducerProposalRequest(songId, binding!.id);
    if (status.proposalRequest.id.toLowerCase() !== binding!.id.toLowerCase() || status.proposalRequest.songId.toLowerCase() !== songId.toLowerCase()) throw new Error('The saved proposal status belongs to another request.');
    result = { ...result, ...status.result, proposalRequest: status.proposalRequest };
  }
  if (result.proposalRequest && result.proposalRequest.status !== 'succeeded') throw new ControlApiError(
    result.proposalRequest.error?.message || 'The saved proposal needs attention. Its request has not been repeated.', 409,
    result.proposalRequest.error?.code || 'coproducer_proposal_incomplete', { proposalRequest: result.proposalRequest });
  if (!result.proposal) throw new Error('The saved request did not produce a Plan proposal. Reopen this Song to see its saved result.');
  return { ...result, proposal: result.proposal };
}
/** The saved performance job and audio asset are the recording identity. No Take is synthesized. */
export type SongAudioPlanPerformance = {
  id: string; planRevisionId: string; partId: string;
  profileId: string; profileSha256: string; sampleManifestSha256: string;
  commandsSha256: string; artifactKey: string;
} & ({compositionSha256: string; scoreSourceKind?: 'composition'; scoreSourceSha256?: never; scopedMaterialSha256?: never}
  | {compositionSha256: null; scoreSourceKind: 'scoped_material'; scoreSourceSha256: string; scopedMaterialSha256: string});
/** Saved musical lineage is draft material, never an artist Keep decision. */
export type SongPlanAudioMaterialBinding = {
  version: 'audio-plan-part-material-binding-v1'; id: string; requestMessageId: string;
  material: {
    version: 'audio-plan-musical-material-v1'; materialMode: 'authored_part' | 'retained_written_part'; authoredPartIds: string[]; planId: string; stepId: string;
    sourceRevisionId: string; sourceDocumentSha256: string; materialSha256: string;
    compositionSha256: string | null; partialMaterialId: string | null;
    occurrenceIds: string[]; partIds: string[]; eventScopeSha256: string; clockSha256: string; contextSha256: string;
    sourceBindings: Array<AudioPlanTimingSource & {regionId: string | null}>;
    sourceTiming: Record<string, unknown> | null; performerConstraintsSha256: string;
    authoringReceipts: Array<{stage: string; attemptId: string; requestSha256: string; responseSha256: string; completionSha256: string}>;
    soundBounds: {kind: 'authored_source_sound_bounds'; eventScopeSha256: string; loweredScheduleSha256: string; performerConstraintsSha256: string; sourceTimingSha256: string; renderSampleRateHz: number; acousticAlignmentVerified: false}; existingRecordingsUnchanged: true;
    soundSourceIsMusicalContext: false; realizationRequired: true; artistAccepted: false; bindingSha256: string;
  };
  performance: {sampleRateHz: number; binding: {
    partId: string; profileId: string; profileSha256: string; sampleManifestSha256: string;
    engineId: string; engineVersion: string; parameters: Record<string, unknown>;
  }};
  sourceProfile: {
    version: 'source-sample-performance-binding-v1'; songId: string; profileId: string;
    definitionSha256: string; ownerKeySha256: string; runtimeQualificationSha256: string;
    sourceProfileAssetId: string; sourceProfileReceiptSha256: string; qualificationAssetId: string;
    resourceLimits: {memoryBytes: number; cpuSeconds: number; maxOutputSeconds: number; maxIsolatedLanes: number};
    renderSampleRateHz: number; sampleRatePolicy: 'sfizz_native_sample_rate_conversion_v1';
    source: AudioPlanTimingSource; sample: {id: string; sha256: string; sampleRateHz: number; sampleCount: number};
    analysisAsset: {id: string; sha256: string}; constraints: Record<string, unknown>;
    review?: {state:'review_required';rootHypothesis:AudioPlanSourceReviewDetails['rootHypothesis'];[key:string]:unknown};
  };
  sourceProfileAssetSha256: string; bindingSha256: string;
  output: (SongConversationAudioOutput & {sourceKind: 'performed_audio'; performance: SongAudioPlanPerformance}) | null;
  placement?: {
    version: 'audio-plan-part-placement-v1'; clipId: string; trackId: string; performanceId: string;
    sourceRevisionId: string; sourceDocumentSha256: string; occurrenceId: string; partId: string;
    startFrame: number; endFrame: number; sampleRateHz: number; commandsSha256: string; scopeEventsSha256: string;
    originalRecordingsUnchanged: true; musicalTimingVerified: false; acousticAttackAlignmentVerified: false; placementSha256: string;
  };
};
export type SongAudioPlanMaterialResult = {
  bindingId: string; bindingSha256: string; materialSha256: string; compositionSha256: string | null;
  partId: string; occurrenceIds: string[]; contextSha256: string;
  profileId: string; profileSha256: string; sampleManifestSha256: string;
};
export type SongAudioPlanMusicalDevelopment = {
  stage: 'linking_music' | 'writing_part' | 'preparing_sound' | 'performing_part' | 'saved';
  materialMode?: 'authored_part' | 'retained_written_part';
  musicalContext: AudioPlanTimingSource[];
  soundSource: AudioPlanTimingSource | null;
  partId?: string; profileId?: string; compositionSha256?: string | null;
};
/** Exact manifest audition bounds on the original global-origin recording; not an AudioRegion. */
export type SongAudioPlanPerformanceScope = {
  version: 'part-occurrence-performance-scope-v1'; partId: string; occurrenceId: string;
  startBeat: RationalBeat; durationBeats: RationalBeat;
  startFrame: number; endFrame: number; sampleRateHz: number;
  scopeEventsSha256: string; scopeVoicesSha256: string; scopeLyricsSha256: string; scopeSha256: string;
};
/** Server-admitted recording extent; written performanceScope and note gates remain unchanged. */
export type SongAudioPlanAudioExtent = {
  version: 'part-performance-audio-extent-v1'; endingPolicy: 'preserve_source_release_v1';
  sampleRateHz: number; scoreEndFrame: number; outputEndFrame: number; tailFrames: number;
  scopeSha256: string; profileId: string; profileSha256: string; definitionSha256: string; extentSha256: string;
};
export type SongContinuationFullOutput = {assetId:string;sha256:string;generationId:string;takeId:string;contentUrl?:string;
  sampleRateHz:number;channels:number;sampleCount:number;byteCount:number};
export type SongContinuationEvidence = {mode:'continue_recording';sourcePreserved:boolean;acousticSeamVerified:boolean;
  fullOutputSha256:string;suffixSha256:string;musicalAcceptance?:boolean;
  generationOutcome?:{abcTruncated:boolean;abcRepaired:boolean;semanticTruncated:boolean;sourceSymbolicPrefixBytePreserved:boolean}};
export type SongReinterpretationEvidence = {
  version: 'source-derived-generation-v1'; draftId: string; materialSha256: string;
  source: AudioPlanTimingSource & {regionId: string | null}; referenceId: string;
  sourceTranscriptionSha256: string; currentAbcSha256: string; sourceRevisionId: string; sourceDocumentSha256: string;
  generationViewSha256: string; compositionSha256: string; generationAbcSha256: string; generationRequestSha256: string; generationId: string;
  waveformConsumed: false; sourceConsumedBy: 'transcription'; sourceTiming: 'estimated_symbolic_evidence'; exactPerformanceEnforced: false;
};
export type SongConversationAudioOutput = {
  takeIds: string[]; assetId: string; sha256: string; contentUrl?: string;
  fullOutput?:SongContinuationFullOutput; continuation?:SongContinuationEvidence;
  reinterpretation?: SongReinterpretationEvidence;
  sourceDevelopment?: {version:'source-development-output-lineage-v1';nativeWireSha256:string;sourceUseDispatchSha256:string;obligationsSha256:string;stepSha256:string;nativeReceiptSha256:string;receiptAssetId:string;generationId:string;nativeExecutionVerified:true;qualification:'experimental_unqualified';musicalAcceptance:false;originalsUnchanged:true;separateRecording:true};
  sampleRateHz: number; decodedSampleCount: number; byteCount: number; channels: number;
  sourceKind?: 'source' | 'generated_audio' | 'estimated_stem' | 'arrangement_mix' | 'performed_audio';
  sourceAssetId?: string; originGenerationId?: string; separationJobId?: string;
  performance?: SongAudioPlanPerformance;
  performanceScope?: SongAudioPlanPerformanceScope;
  audioExtent?: SongAudioPlanAudioExtent;
  region?: {id: string; startSample: number; endSample: number; sampleRateHz: number};
};
export type AudioPlanSourceReviewSelection = {
  bindingId:string;selectionSha256:string;previewAuthoritySha256:string;profileId:string;definitionSha256:string;scopeStepIds:string[];originStepId:string;
  source:AudioPlanTimingSource & {regionId:string|null;takeId:string|null;performanceJobId:string|null;byteCount:number;sampleCount:number;channels:number;
    sourceKind:'source'|'generated_audio'|'estimated_stem'|'performed_audio'|'arrangement_mix'|'duration_bounded_derivative'};
};
export type AudioPlanSourceReviewDetails = {
  state:'artist_selected_review';rootHypothesis:{midiNearest:number;cents:number;method:'librosa_pyin_v1';confirmed:false}|null;
  isolationVerified:false;acousticAlignmentVerified:false;
};
export type GeneratedSourceStyleBudget = {version:'generated-source-style-budget-v1';sourceStepId:string;sourceContractSha256:string;unit:'utf16_code_units';providerMaximum:number;roleCharacters:number;sourceCharacters:number;rawStyleMaximum:number;used:number;remaining:number;completeCharacters:number;fits:boolean};
export type SongAudioPlanStep = {
  generationPurpose?: 'musical_candidate' | 'instrument_source' | null;
  sourceStyleBudget?: GeneratedSourceStyleBudget;
  id: string; label: string; purpose: string; outputKind: 'one_shot' | 'loop' | 'part' | 'mix';
  status: 'planned' | 'running' | 'audition_ready' | 'draft_saved' | 'kept' | 'blocked' | 'outcome_unknown';
  actionId?: string | null; output?: SongConversationAudioOutput | null;
  keptClipId?: string; keptTrackId?: string;
  soundSourceSelection?: AudioPlanSoundSourceSelection;
  sourceReviewSelection?: AudioPlanSourceReviewSelection;
  sourceReviewDetails?: AudioPlanSourceReviewDetails;
  selectedBy?: 'delegated_request' | 'owner_choice' | null; accepted: boolean; blocker?: string | null;
  operationKind?: string; limitations?: string[]; scoreCoverage?: SongScoreCoverage;
  sampleIntentKind?: 'pitched' | 'one_shot';
  musicalDevelopment?: SongAudioPlanMusicalDevelopment;
  materialResult?: SongAudioPlanMaterialResult;
  reinterpretationResult?: ReinterpretationDraftSelection & {bindingSha256: string};
  sourceDevelopment?: {stage:string;qualification:'experimental_unqualified';nativeExecutionVerified:boolean;musicalAcceptance:false};
  reinterpretationDevelopment?: {stage: 'preparing_source' | 'writing_reinterpretation' | 'saving_reinterpretation' | 'generating_reinterpretation' | 'saved'};
  soundSource?: {kind: 'saved_audio' | 'step_output'; assetId: string | null; regionId: string | null; stepId: string | null};
  source?: {kind: 'none' | 'saved_audio' | 'step_output'; assetId: string | null; regionId: string | null; stepId: string | null; purpose: string;
    sha256?: string; startSample?: number; endSample?: number; sampleRateHz?: number};
  arrangementResult?: {operationsSha256: string; arrangementSha256: string;
    outputBinding?: {clipIds: string[]; clipId: string | null; editorialRange: true; measuredAlignment: false}} | null;
};
export type AudioPlanSoundSourceSelection = {
  version:'audio-plan-sound-source-selection-v1';planId:string;parentActionId:string;songId:string;authoritySha256:string;
  baseRevisionId:string;sourceDocumentSha256:string;originalSoundSource:Pick<NonNullable<SongAudioPlanStep['soundSource']>,'kind'|'assetId'|'regionId'|'stepId'>;
  scopeStepIds:string[];candidateId:string;candidateGenerationId:string;
  candidateOutput:NonNullable<SongAudioPlanDocument['stepStates'][number]['output']>;
  candidateSource:{assetId:string;sha256:string;sampleRateHz:number;sampleCount:number;startSample:number;endSample:number;takeId:string;regionId:string|null;sourceKind:'generated_audio'};
  authorization:{parentActionId:string;planSha256:string;failedStepId:string;rejectionSha256:string;candidateId:string;candidateGenerationId:string;
    baseRevisionId:string;sourceDocumentSha256:string;originalSoundSource:AudioPlanSoundSourceSelection['originalSoundSource'];scopeStepIds:string[];
    candidateOutputSha256:string;candidateSourceSha256:string;ownerKey:string;noticeId:string};
  selectionSha256:string;
};
/** Canonical saved draft bindings. Acceptance is separate from draft selection. */
export type SongAudioPlanDocument = {
  schemaVersion: 1; planId: string; authority: Record<string, unknown>; planSha256: string;
  plan: {schemaVersion: 1 | 2 | 3 | 4 | 5 | 6; title: string; summary: string; steps: Array<{
    id: string; label: string; purpose: string; outputKind: SongAudioPlanStep['outputKind'];
    generationPurpose?: 'musical_candidate' | 'instrument_source' | null;
    dependsOn: string[]; source: Pick<NonNullable<SongAudioPlanStep['source']>, 'kind' | 'assetId' | 'regionId' | 'stepId'>; operation: Record<string, unknown>; pauseAfter: boolean;
  }>};
  stepStates: Array<{stepId: string; status: 'planned' | 'draft_saved' | 'kept';
    materialResult?: SongAudioPlanMaterialResult;
    reinterpretationResult?: ReinterpretationDraftSelection & {bindingSha256: string};
    soundSourceSelection?: AudioPlanSoundSourceSelection;
    sourceReviewSelection?: AudioPlanSourceReviewSelection;
    soundSourceSelectionHistory?: AudioPlanSoundSourceSelection[];
    output: null | Omit<SongConversationAudioOutput, 'contentUrl'> & {childActionId: string; resultSha256: string;
      region?: {id: string; startSample: number; endSample: number; sampleRateHz: number};
      render?: {id: string; planRevisionId: string; arrangementId: string; arrangementSha256: string}; durationBoundarySha256?: string};
    selection: null | {selectedBy: 'delegated_request' | 'owner_choice'; requestMessageId: string};
    acceptance: null | Record<string, unknown>;
    arrangementResult?: {operationsSha256: string; arrangementSha256: string;
      outputBinding: {clipIds: string[]; clipId: string | null; editorialRange: true; measuredAlignment: false}};
  }>;
};
export type SongAudioPlanSelection = {stepId: string; actionId: string};
export type SongNativeScoreCoverage = {
  version: 'native-score-control-coverage-v1';
  mode: 'delegated_full_mix_partial_conditioning' | 'selected_authored_part' | 'complete_native_melodies';
  sourceSchemaVersion: 1 | 3;
  nativeParts: Array<{id: string; name: string; role: string}>;
  voiceSelection?: Array<{partId: string; voiceIds: string[]; transmittedEventCount: number; omittedEventCount: number; selectionSha256: string}>;
  otherParts: Array<{
    id: string; name: string; role: string;
    delivery: 'generative_arrangement_direction' | 'native_chord_symbols_only' | 'outside_requested_part';
    unsupportedWrittenControls: string[];
  }>;
  harmonySymbolCount: number; nativeEventCount: number; otherWrittenEventCount: number;
  fullScorePerformed: false; exactPerformanceEnforced: false; coherentSingleMix: true;
  waveformConsumed: false; independentStems: false;
  lyricSource: 'instrumental' | 'saved_user_materials' | 'canonical_lyric_slices' | 'producer_proposed_lyric_text';
  musicalAdherence: 'unreviewed';
  occurrenceId?: string; scoreScopeSha256?: string; wholeSongPerformed?: false;
  sourceMaterialSha256?: string; authoredMaterialComplete?: false;
};
export type SongFullScoreExperimentCoverage = Omit<SongNativeScoreCoverage, 'version' | 'mode' | 'voiceSelection'> & {
  version: 'full-score-experiment-coverage-v1';
  mode: 'complete_score_experiment';
  qualification: 'unqualified_private_experiment';
  completeEventTransmission: true;
  acousticAdherenceVerified: false;
  unsupportedWrittenControls: string[];
};
export type SongScoreCoverage = SongNativeScoreCoverage | SongFullScoreExperimentCoverage;
export type SongPlanAuditions = {
  revisionId:string;
  sections:Array<{occurrenceId:string;name:string;actionIds:string[];keptActionIds:string[];keptClipIds:string[];state:'planned'|'audition_saved'|'kept';scopeChanged:boolean}>;
  checkpoint:null|{id:string;sourceRevisionId:string;status:'current'|'changed';savedAt:string;unrecordedOccurrenceIds:string[];openChoiceCount:number;clipCount:number};
};
export type ScoreRecordingReceipt = {
  parentActionId?: string; operationId?: string;
  version: 'score-recording-receipt-v1'; songId: string; actionId: string; sourceRevisionId: string;
  sourceCompositionSha256: string; nativeAbcSha256: string; generationId: string; jobId: string;
  assetId: string; assetSha256: string;
  takes: Array<{takeId: string; receipt: ControlAssetReference}>;
  coverage: SongScoreCoverage;
  keptRevisionId?: string; keptTakeId?: string; clipId?: string; presentInCurrentRevision?: boolean;
};
/** Read projection of immutable partial authored units; never a complete score. */
export type CompositionDraftMaterialEntry = {
  id: string; runId: string; state: 'partial'; sourcePlanRevisionId: string; sourcePlanSha256: string;
  sourcePlanDocument: SongPlanDocument; materialSha256: string;
  units: Array<{schemaVersion: 1; runId: string; planRevisionId: string; planSha256: string; occurrenceId: string;
    voices: Array<{id: string; partId: string; name: string; kind: string}>;
    events: Array<Omit<CompositionV3Event, 'occurrenceId'>>;
    harmony: Array<{symbol: string; startBeat: RationalBeat; durationBeats: RationalBeat}>;
  }>;
  coverage: {complete: false; assembly: 'scoped_units_only' | 'incomplete_units'; authored: Array<{occurrenceId: string; partIds: string[]}>;
    missing: Array<{occurrenceId: string; partIds: string[]}>};
};
/** A saved sibling of the current score. Selection never activates it. */
export type ReinterpretationDraftSelection = {draftId: string; materialSha256: string};
export type SourceDerivedAlternative = {
  version: 'source-derived-canonical-alternative-v1' | 'source-derived-canonical-alternative-edit-v1'; state: 'alternative'; id: string; title: string;
  editSource?: {draftId: string; materialSha256: string; baseCompositionSha256: string; submittedCompositionSha256: string; baseRevisionId: string};
  sourcePlanRevisionId: string; sourceDocumentSha256: string; materialSha256: string;
  sourceStep: SongAudioPlanDocument['plan']['steps'][number];
  draftAuthority: Record<string, unknown>; planningReceipt: Record<string, unknown>;
  sourceTranscription: Record<string, unknown>; sourceReferences: Record<string, unknown>[];
  sourcePlanDocument: SongPlanDocument & {musicalPlan: MusicalPlan};
  units: CompositionDraftMaterialEntry['units']; composition: CompositionV3;
  coverage: {complete: true; assembly: 'all_required_units'; authored: Array<{occurrenceId: string; partIds: string[]}>; missing: []};
};
export type ReinterpretationDraftEdit = {
  baseRevisionId: string; materialSha256: string; baseCompositionSha256: string; composition: CompositionV3;
};
export type DelegatedDraftMaterial = {
  kind: 'complete_composition' | 'partial_composition'; publishedRevisionId: string;
  occurrenceIds: string[]; partIds: string[]; unresolvedOccurrenceIds: string[];
};
export type AudioPlanPlanningDiagnostics = {
  requestBudget?:{requestEnvelopeBytes:number|null;estimatedReservation:number|null;estimateOnly:true}|null;
  incompleteReason?: string|null; reasoningEffort?: string|null; maxOutputTokens?: number|null;
  usage?: {inputTokens:number|null;outputTokens:number|null;reasoningTokens:number|null;totalTokens:number|null}|null;
  attemptId: string | null; status: string; startedAt: string | null; dispatchedAt: string | null; completedAt: string | null;
  httpStatus: number | null; correlationId: string | null; providerRequestId: string | null; responseId: string | null;
  failureCode: string | null; requestSha256: string | null; requestSchemaSha256: string | null; recoveryAvailable: boolean;
  providerError: {code: string | null; type: string | null; param: string | null; message: string | null} | null;
};
export type AudioPlanChildExecution = {
  childActionId: string; generationId: string; observation: 'available' | 'not_found' | 'unavailable'; errorCode?: string;
  generationStatus?: string | null; failureCode?: string | null; submittedAt?: string | null; startedAt?: string | null; completedAt?: string | null;
  jobId?: string | null; jobStatus?: string | null; attemptCount?: number | null;
  jobQueuedAt?: string | null; jobStartedAt?: string | null; jobCompletedAt?: string | null;
};
export type AudioPlanTranscriptionObservation = {
  requestId:string;status:string;preparationStage:string;observationPending?:boolean;
  execution?:{name?:string;id?:string;status?:string;dispatchAcknowledged?:boolean;acknowledgedAt?:string;
    startupObservationDeadline?:string;observationDeadline?:string;observationWindowActive?:boolean;observationWindowExpired?:boolean;
    observationPending?:boolean;terminalVerified?:boolean;workerTerminalRecorded?:boolean;cancelRequested?:boolean;stopArmed?:boolean}|null;
};
export type AudioPlanTimingSource = {assetId:string;sha256:string;startSample:number;endSample:number;sampleRateHz:number};
export type AudioPlanBassAuthoringRejection = {
  status:'rejected'|'declined';stepId:string;childId:string;rejectionSha256:string;requestedRole:'bass';receivedKind:string|null;receivedRole:string|null;
  sourceAssetId:string;source:AudioPlanTimingSource;referenceId:string;targetTempoBpm:number|null;maximumDurationSeconds:number;
  providerRequestId:string|null;responseId:string|null;completedAt:string;canRequestNewAuthoring:boolean;baseRevisionId:string;decisionSha256:string|null;message:string;
};
export type AudioPlanBassAuthoringRequest = {baseRevisionId:string;childActionId:string;rejectionSha256:string;explicitNewAuthoring:true};
export type AudioPlanBassAuthoringRecovery = {
  accepted:true;baseRevisionId:string;originalChildId:string;rejectionSha256:string;newChildId:string;authorizationSha256:string;
};
export type AudioPlanSourceSoundCandidateRequest = {baseRevisionId:string;failedStepId:string;rejectionSha256:string;requestId:string;explicitNewCandidate:true};
export type AudioPlanSourceSoundReevaluationRequest = {baseRevisionId:string;candidateId:string;rejectionSha256:string;requestId:string;explicitReevaluation:true};
export type AudioPlanSourceSoundChoice = {baseRevisionId:string;candidateId:string;rejectionSha256:string;scopeStepIds:string[];explicitChoice:true};
/** Acknowledged by exact durable resume readback or a separately proven completed/superseded handoff. */
export type AudioPlanSourceSoundCandidateReceipt = {wakeConfirmed:boolean;handoffSettled?:boolean;requestId:string;candidateId:string;baseRevisionId:string;rejectionSha256:string;failedStepId:string};
export type AudioPlanSourceSoundReevaluationReceipt = {wakeConfirmed:boolean;handoffSettled?:boolean;requestId:string;candidateId:string;baseRevisionId:string;rejectionSha256:string;selectionPolicy:'pitched-gated-source-event-v2'};
export type AudioPlanSourceSoundChoiceReceipt = {wakeConfirmed:boolean;handoffSettled?:boolean;candidateId:string;rejectionSha256:string;baseRevisionId:string;scopeStepIds:string[];choiceSha256:string;publishedRevisionId:string};
export type AudioPlanSourceSoundCandidateRecovery = {candidateId:string;kind:'child_terminal'|'profile_receipt';receiptSha256:string;recordSha256:string;providerDispatchAllowed:false};
export type AudioPlanSourceSoundRecovery = {
  version:1;failedStepId:string;rejectionSha256:string;reason:string;evidenceAssetId:string|null;evidenceSha256:string|null;
  originalSource:AudioPlanTimingSource;scopeSteps:Array<{id:string;label:string}>;canGenerate:boolean;
  candidate:null|{id:string;requestId:string;baseRevisionId:string;rejectionSha256:string;
    status:'prepared'|'running'|'outcome_unknown'|'failed'|'unsupported'|'ready';blocker:string|null;output:SongConversationAudioOutput|null;canSelect:boolean;
    canReevaluate:boolean;evaluationKind?:'pitched_gate_recheck'};
};
/** A listening preview is a reversible hypothesis, never an isolation or quality verdict. */
export type AudioPlanSourceSoundPreviewSelection = {assetId:string;regionId:string|null;startSample:number;endSample:number;sampleRateHz:number;takeId:string|null;performanceJobId:string|null};
export type AudioPlanSourceSoundPreviewRequest = {
  baseRevisionId:string;failedStepId:string;candidateId:string|null;rejectionSha256:string;requestId:string;explicitPreview:true;sourceSelection?:AudioPlanSourceSoundPreviewSelection;playbackMode?:'prepared'|'original';
};
export type AudioPlanSourceSoundTailRequest = {
  baseRevisionId: string; previewId: string; requestId: string; explicitPreserveRelease: true;
};
export type AudioPlanSourceSoundTailReceipt = AudioPlanSourceSoundTailRequest & {endingAuthorizationSha256: string; wakeConfirmed: boolean; handoffSettled?: boolean};
export type AudioPlanSourceSoundReleaseTailOption = {
  baseRevisionId: string; endingPolicy: 'preserve_source_release_v1'; scoreEndFrame: number;
  outputEndFrame: number; tailFrames: number; sampleRateHz: number; scopeSha256: string; canAuthorize: boolean;
  blockerCode: string | null; blocker: string | null;
};
export type AudioPlanSourceSoundPreviewChoice = {baseRevisionId:string;previewId:string;scopeStepIds:string[];requestId:string;explicitChoice:true};
export type AudioPlanSourceSoundPreviewReceipt = {wakeConfirmed:boolean;handoffSettled?:boolean;requestId:string;previewId:string;baseRevisionId:string;rejectionSha256:string;candidateId:string|null;sourceSelection?:AudioPlanSourceSoundPreviewSelection;playbackMode?:'prepared'|'original'};
export type AudioPlanSourceSoundPreviewChoiceReceipt = {wakeConfirmed:boolean;handoffSettled?:boolean;requestId:string;previewId:string;baseRevisionId:string;scopeStepIds:string[];choiceSha256:string;publishedRevisionId:string};
export type AudioPlanSourceSoundPreview = {
  id:string;requestId:string;baseRevisionId:string;rejectionSha256:string;
  status:'prepared'|'running'|'ready'|'blocked'|'outcome_unknown';output:SongConversationAudioOutput|null;blocker:string|null;blockerCode?:string|null;canSelect:boolean;
  rootHypothesis:null|{midiNearest:number;cents:number;method:'librosa_pyin_v1';confirmed:false};materialSaved:boolean;
  source?:AudioPlanTimingSource;candidateId?:string|null;label?:string;
  playbackMode?: 'prepared'|'original'; preparationMessages?: string[];
  releaseTailOption?: AudioPlanSourceSoundReleaseTailOption;
  priorEndingBlockerCode?: string; priorEndingBlockerMessage?: string;
};
export type AudioPlanSourceSoundReview = {
  failedStepId:string;rejectionSha256:string;source:AudioPlanTimingSource;candidateId:string|null;scopeSteps:Array<{id:string;label:string}>;canPreview:boolean;canPreviewCurrent:boolean;previewAdmissionBlocker?:string|null;
  preview:AudioPlanSourceSoundPreview|null;
  previews:Array<AudioPlanSourceSoundPreview & {source:AudioPlanTimingSource;candidateId:string|null;label:string;blockerCode:string|null}>;
};
export type AudioPlanTimingChoice = {baseRevisionId:string;previewSha256:string;explicitChoice:true;timingBasis:'fit_requested_tempo';scopeStepIds:string[]};
export type AudioPlanTimingFraction = {n:string;d:string};
export type AudioPlanTimingGridDenominator = 16|32|64|128|256|512|1024;
export type AudioPlanTimingFailure = {
  kind:'note'|'gap'|'harmony';sourceNoteId?:string|null;previousSourceNoteId?:string|null;nativeVoice?:string;pitch?:number;
  sourceFrames?:{start:number;end:number};sourceStartSeconds?:number;sourceEndSeconds?:number;sourceSeconds?:number;
  projectedStartSeconds?:number;projectedEndSeconds?:number;
  startStep?:number;endStep?:number;sourceHarmonyIndex?:number;previousSourceHarmonyIndex?:number;previousStartStep?:number;symbol?:string;
};
export type AudioPlanTimingTrial = {
  unitDenominator:AudioPlanTimingGridDenominator;status:'blocked'|'ready';stepSeconds:AudioPlanTimingFraction;reasonCode:string|null;message:string|null;
  failures:AudioPlanTimingFailure[];failedEventCount:number;omittedFailureCount:number;
};
export type AudioPlanRendererAdmission = {
  contextTokens:number;estimatedInputTokens:number;semanticOutputReserveTokens:number;estimatedTotalContextReservationTokens:number;
  conservativeTextAndMarkerTokens:number;conservativeTotalContextReservationTokens:number;conservativeContextExceeds:boolean;estimatedContextExceeds:boolean;
  abcUtf8Bytes:number;completeTextPreserved:true;tokenizerCalibrated:false;exactRuntimeFitVerified:false;note:string;
};
export type AudioPlanConditioningDiagnostics = {
  version:string;status:'blocked';targetTempoBpm:number;sourceSelection:AudioPlanTimingSource;attemptedResolutions:AudioPlanTimingTrial[];
};
export type AudioPlanRendererDiagnostics = {version:'contextual-renderer-admission-v1';code:'context_budget_exceeded';rendererAdmission:AudioPlanRendererAdmission};
export type AudioPlanTimingBlocked = {
  code:string;message:string;conditioningDiagnostics:AudioPlanConditioningDiagnostics | AudioPlanRendererDiagnostics | null;
};
export type AudioPlanTimingPreviewResponse = {preview:AudioPlanTimingPreview;blocked?:never} | {preview:null;blocked:AudioPlanTimingBlocked};
export type AudioPlanTimingPreview = {
  version:string;planId:string;planSha256:string;stepId:string;childId:string;childSha256:string;observedSha256:string;
  baseRevisionId:string;documentSha256:string;referenceId:string;referenceContentHash:string;transcriptionRequestId:string;
  source:AudioPlanTimingSource;mapSha256:string;conditioningSha256:string;receiptSha256:string;previewSha256:string;
  targetTempoBpm:number;sourceNotationTempoBpm:number;sourceDurationSeconds:number;sourceFollowAvailable:boolean;explanation:string;
  scope:Array<{stepId:string;role:string;operationSha256:string;maximumDurationSeconds:number;independentAuthoring:boolean;newAuthoringAfterRetainedResponse?:boolean}>;
  rendererAdmissions:Array<AudioPlanRendererAdmission & {stepId:string;role:string;scope:'actual_drums_conditioning'|'source_context_only_authored_bass_pending';authoredPartMustPassBeforeDispatch:true}>;
  receipt:{
    grid:{unitDenominator:AudioPlanTimingGridDenominator;unitsPerQuarter:number;stepSeconds:AudioPlanTimingFraction;
      selectionPolicy:'coarsest_valid_documented_native_grid';attemptedResolutions:AudioPlanTimingTrial[]};
    summary:{actualGridDenominator:AudioPlanTimingGridDenominator;selectedNoteCount:number;derivedNoteCount:number;changedNoteCount:number;sourceHarmonyCount:number;derivedHarmonyCount:number;sourceGapCount:number;
      maxOnsetResidualMilliseconds:number;maxReleaseResidualMilliseconds:number;sourceSelectionSeconds:number;derivedExtentSeconds:number;
      extentDifferenceSeconds:number;lastDerivedNoteEndSeconds:number;lastDerivedHarmonyChangeSeconds:number|null;finalDerivedSilenceSeconds:number;
      sourceBoundaryClippedNoteCount:number;serializerAddedSilenceSteps:number;maxHarmonyResidualMilliseconds:number;changedHarmonyCount:number;interpolatedHarmonyCount:number;
      originalMeter:{numerator:number;denominator:number};originalKey:string;derivedPitchSpellingKey:string;meterGroupingChanged:boolean;finalPartialMeter:{numerator:number;denominator:number}|null};
    coverage:{allSelectedNotesRetained:boolean;pitchesAndNativeVoicesUnchanged:boolean;allSourceHarmonySymbolsRetained:boolean;allPositiveModeledGapsRepresented:boolean;
      requestedGeneratedOutputDurationChecked:boolean;audioTranscriptionCompletenessVerified:boolean;meaning:string};
    claims:{sourceAudioModified:boolean;originalAbcModified:boolean;nativeTimingEvidenceModified:boolean;sourceRecordingRetimed:boolean;
      sourceAligned:boolean;generationStarted:boolean;decisionRequiredBeforeGeneration:boolean;noMinimumDurationExpansion:boolean;noEventsDiscarded:boolean};
  };
};
export type AudioPlanContinuationObservation = {
  version: 'audio-plan-continuation-observation-v1'; resumeId: string; continuationSha256: string; targetSha256: string;
  baseRevisionId: string; activeStepId: string | null; previewId: string | null; selection: SongAudioPlanSelection | null;
  createdAt: string; observationDeadline: string; observationOnly: true;
  status: 'pending' | 'unconfirmed' | 'settled'; outcomeEpoch: string | null; effectiveOutcomeEpoch?: string; outcomeId?: string;
  outcomeStatus?: 'succeeded' | 'failed' | 'cancelled' | 'blocked' | 'outcome_unknown' | 'superseded';
};
/** Read-only terminal evidence. Never retry, continuation, or financial authority. */
export type SongAuthoringTerminalObservation = {
  version: 'song-authoring-terminal-observation-v1'; kind: 'composer_output_limit_terminal';
  songId: string; actionId: string; activeStepId: string; attemptId: string; responseId: string;
  requestSha256: string; recordSha256: string; evidenceSha256: string;
  outstandingExecution: false; observationOnly: true;
};
export type SongConversationAction = {
  terminalObservation?: SongAuthoringTerminalObservation;
  executionIntent?: 'score_only';
  scoreMaterialReceipt?: {version: 'canonical-score-completion-v1'; kind: 'saved_score'; executionIntent: 'score_only'; audioExecution: false; receiptSha256: string; admissionSha256: string; authoritySha256: string; materialSha256: string; publishedRevisionId: string; publishedDocumentSha256: string};
  audioPlanContinuation?: AudioPlanContinuationObservation | null;
  /** Browser-only observation uncertainty; never sent as execution authority. */
  continuationReadback?: {status:'pending'|'unconfirmed';startedAt:string;observationDeadline:string};
  audioPlanId?: string; activeStepId?: string | null; executionPolicy?: 'delegated' | 'collaborative'; steps?: SongAudioPlanStep[];
  runId?: string; completedOccurrences?: number; totalOccurrences?: number;
  authoringRepairSummary?: string;
  draftMaterial?: DelegatedDraftMaterial; materialRevisionId?: string;
  keepBaseRevisionId?: string; downstreamActionId?: string;
  planScope?:{kind:'musical_occurrence';occurrenceId:string;name:string;startBeat:{n:number;d:number};durationBeats:{n:number;d:number};startSeconds:number;durationSeconds:number;scopeSha256:string};
  id: string; songId: string; baseRevisionId: string; idempotencyKey: string;
  kind: 'audio_plan' | 'delegated_composition' | 'generate_recording' | 'generate_score_recording' | 'generate_contextual_part' | 'replace_recorded_passage' | 'production_stages' | 'edit_arrangement' | 'reconstruct_recording' | 'transform_recording' | 'continue_recording' | 'blocked';
  label: string; plan: string[]; requestedRole: string; tempoBpm: number | null; lyrics?: string | null; instrumental?: boolean; durationSeconds?: number;
  status: 'prepared' | 'blocked' | 'queued' | 'running' | 'succeeded' | 'failed' | 'outcome_unknown' | 'cancelled' | 'kept';
  stage?: string; canContinue?: boolean; statusUrl: string; limitations: string[]; createdAt: string; blocker?: string;
  error?: {code?: string; message?: string};
  musicalRecovery?: {kind: 'source_attempt' | 'source_profile' | 'source_qualification' | 'performance_receipt' | 'performance_admission' | 'retained_authoring'; stepId: string; recordSha256: string; receipt: Record<string, unknown>; receiptSha256: string; providerDispatchAllowed: false};
  planningDiagnostics?: AudioPlanPlanningDiagnostics;
  sourceStyleBudget?: GeneratedSourceStyleBudget;
  childExecution?: AudioPlanChildExecution;
  transcriptionObservation?:AudioPlanTranscriptionObservation;
  sourceEvidence?: {status: string; referenceId: string; reusableForNewRequest?: boolean;transcriptionRequestId?:string|null;source?:AudioPlanTimingSource|null};
  tempoConflict?: {requestedTempoBpm?:number;sourceNotationTempoBpm?:number;[key:string]:unknown};
  sourceTimingAvailable?:boolean;
  sourceSoundRecovery?:AudioPlanSourceSoundRecovery|null;
  sourceSoundReview?:AudioPlanSourceSoundReview|null;
  sourceReviewPreviewRecovery?:{previewId:string;recordSha256:string;kind:string;receiptSha256:string;providerDispatchAllowed:false;motifMetadataCorrection?:true;newProviderRequestCount?:1;newPerformanceRequestCount?:1;newComposerRequestCount?:0};
  sourceSoundPreviewRequests?:AudioPlanSourceSoundPreviewReceipt[];
  sourceSoundTailRequests?:AudioPlanSourceSoundTailReceipt[];
  sourceSoundPreviewChoices?:AudioPlanSourceSoundPreviewChoiceReceipt[];
  sourceSoundCandidateOutputs?:Array<{candidateId:string;label:string;output:SongConversationAudioOutput;status:string}>;
  sourceSoundPreviewOutputs?:Array<{previewId:string;stepId:string;output:SongConversationAudioOutput;label?:string}>;
  sourceSoundCandidateRecovery?:AudioPlanSourceSoundCandidateRecovery;
  sourceSoundCandidateRequests?:AudioPlanSourceSoundCandidateReceipt[];
  sourceSoundReevaluationRequests?:AudioPlanSourceSoundReevaluationReceipt[];
  sourceSoundChoices?:AudioPlanSourceSoundChoiceReceipt[];
  bassAuthoringRejection?:AudioPlanBassAuthoringRejection;
  bassAuthoringRecovery?:AudioPlanBassAuthoringRecovery;
  bassAuthoringRecoveries?:AudioPlanBassAuthoringRecovery[];
  conditioningDiagnostics?:AudioPlanRendererDiagnostics;
  sourceTimingChoice?:{baseRevisionId:string;previewSha256:string;timingBasis:'fit_requested_tempo';scopeStepIds:string[];accepted:true};
  source?: {assetId: string; sha256: string; startSample: number; endSample: number; sampleRateHz: number; regionId: string | null};
  output?: SongConversationAudioOutput;
  outputs?: Array<SongConversationAudioOutput & {label: string; operationId: string}>;
  scoreCoverage?: SongScoreCoverage;
  scoreRecordingReceipt?: ScoreRecordingReceipt;
  scoreRecordingReceipts?: ScoreRecordingReceipt[];
  children?: Array<{operationId: string; label: string; kind: string; status: string; output?: SongConversationAudioOutput; blocker?: string | null; scoreCoverage?: SongScoreCoverage}>;
  requiredChildren?: number; completedChildren?: number; draftSaved?: boolean;
  retainedCandidate?: SongConversationAudioOutput;
  replacement?: {clipId: string; timelineStartFrame: number; timelineEndFrame: number; sampleRateHz: number; candidateExcerpt: {startSample: number; endSample: number; unusedPrefixSamples: number; unusedSuffixSamples: number}};
  keptRevisionId?: string; keptClipId?: string; keptTrackId?: string; presentInCurrentRevision?: boolean;
};
export type SongConversationResponse = {
  thread: CoproducerThread; messages: CoproducerMessage[]; proposal: CoproducerProposal | null;
  proposalRequest?: CoproducerProposalRequest;
  action?: SongConversationAction; plan?: SongPlanRead; draftSaved?: boolean; reused?: boolean;
  pendingRequest?: {id: string; idempotencyKey: string; baseRevisionId: string; createdAt: string; status: 'outcome_unknown'};
};
export type InvalidProposalRevision = {
  failureMessageId: string;
  requestMessageId: string;
  baseRevisionId: string;
  sourceDocumentSha256: string;
  responseSha256: string;
  revisionId: string;
  status: 'available' | 'running' | 'completed' | 'blocked' | 'outcome_unknown';
  canRevise: boolean;
  attemptNumber?: 1 | 2;
  maxAttempts?: 2;
  priorRevisionId?: string;
  terminalEvidenceSha256?: string;
  outcomeEvidenceSha256?: string;
  canStartNextAttempt?: boolean;
  nextAttempt?: {attemptNumber: 2; revisionId: string; priorRevisionId: string; terminalEvidenceSha256: string; statusUrl: string};
  statusUrl: string;
  blocker?: string;
  error?: {code: string; message: string; details?: Record<string, unknown>};
  result?: SongConversationResponse;
};
export type InvalidProposalRevisionBinding = Pick<InvalidProposalRevision,
  'failureMessageId' | 'requestMessageId' | 'baseRevisionId' | 'sourceDocumentSha256' | 'responseSha256' | 'revisionId'>
  & Pick<InvalidProposalRevision, 'attemptNumber' | 'priorRevisionId' | 'terminalEvidenceSha256'> & {statusUrl?: string};
const invalidProposalRevisionPath = (songId: string, failureMessageId: string) =>
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/invalid-proposals/${encodeURIComponent(failureMessageId)}/revision`;
function exactInvalidProposalRevisionPath(songId: string, binding: InvalidProposalRevisionBinding): string {
  const attempt = binding.attemptNumber ?? 1;
  if (![1, 2].includes(attempt)) throw new Error('The saved correction attempt is invalid. No request was sent.');
  const path = `${invalidProposalRevisionPath(songId, binding.failureMessageId)}/attempts/${attempt}`;
  if (binding.statusUrl && binding.statusUrl.toLowerCase() !== `/control${path}`.toLowerCase()) {
    throw new Error('The saved correction status URL does not match this Song and attempt. No request was sent.');
  }
  return path;
}
export const getInvalidProposalRevision = (songId: string, binding: InvalidProposalRevisionBinding) =>
  request<{revision: InvalidProposalRevision}>(exactInvalidProposalRevisionPath(songId, binding));
export const reviseInvalidProposal = (songId: string, binding: InvalidProposalRevisionBinding) => {
  const exactPath = exactInvalidProposalRevisionPath(songId, binding);
  const successor = binding.attemptNumber === 2;
  if (successor && (!binding.priorRevisionId || !/^[a-f0-9]{64}$/.test(binding.terminalEvidenceSha256 ?? ''))) {
    throw new Error('The previous correction has no verified terminal evidence. No new attempt was sent.');
  }
  return request<{revision: InvalidProposalRevision}>(successor ? exactPath : invalidProposalRevisionPath(songId, binding.failureMessageId), {
    method: 'POST', body: JSON.stringify({baseRevisionId: binding.baseRevisionId,
      sourceDocumentSha256: binding.sourceDocumentSha256, responseSha256: binding.responseSha256,
      ...(successor ? {priorRevisionId: binding.priorRevisionId, terminalEvidenceSha256: binding.terminalEvidenceSha256} : {})})
  });
};
/** Planning/score requests never gain executeAudio during submission or retry. */
export const planSongConversation = (songId: string, input: CreateCoproducerProposalInput, idempotencyKey: string) => request<SongConversationResponse>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/proposals`, {
    method: 'POST', headers: {'Idempotency-Key': idempotencyKey}, body: JSON.stringify({baseRevisionId: input.baseRevisionId, message: input.message, context: input.context, mode: 'conversation', ...(input.alternativeEditSelection ? {alternativeEditSelection: input.alternativeEditSelection} : {}), ...(input.materials ? {materials: input.materials} : {})})
  }
);
export const executeSongConversation = (songId: string, input: CreateCoproducerProposalInput, idempotencyKey: string) => request<SongConversationResponse>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/proposals`, {
    method: 'POST', headers: {'Idempotency-Key': idempotencyKey}, body: JSON.stringify({...input, mode: 'conversation', executeAudio: true})
  }
);
export type SongConversationTerminalRequest = {
  id: string; idempotencyKey: string; baseRevisionId: string; status: 'blocked';
  error: {code: 'coproducer_output_exhausted' | 'coproducer_transport_not_dispatched' | 'audio_plan_not_dispatched'; message: string; details?: Record<string, unknown>};
  terminalEvidenceSha256: string;
};
export type SongConversationActionsList = {
  actions: SongConversationAction[];
  planAuditions: SongPlanAuditions|null;
  proposalRequests?: CoproducerProposalRequest[];
  terminalRequests?: SongConversationTerminalRequest[];
  pendingRequests: Array<{id: string; idempotencyKey: string; baseRevisionId: string; createdAt: string; status: 'outcome_unknown'}>;
};
export const listSongConversationActions = (songId: string): Promise<SongConversationActionsList> =>
  readAllSongConversationActions(songId, cursor => request<unknown>(
    `/v1/songs/${encodeURIComponent(songId)}/coproducer/actions?page=1${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`
  ));
export const finalizeSongPlanAudio = (songId:string,input:{baseRevisionId:string;requestId:string}) => request<{plan:SongPlanRead;planAuditions:SongPlanAuditions|null;reused?:boolean}>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/actions/finalize`, {method:'POST',body:JSON.stringify(input)}
);
export const getSongConversationAction = (songId: string, actionId: string) => request<{action: SongConversationAction}>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/actions/${encodeURIComponent(actionId)}`
);
export const previewAudioPlanSourceTiming = (songId:string,actionId:string,baseRevisionId:string) => request<AudioPlanTimingPreviewResponse>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/actions/${encodeURIComponent(actionId)}/timing-preview`,
  {method:'POST',body:JSON.stringify({baseRevisionId})}
);
export const chooseAudioPlanSourceTiming = (songId:string,actionId:string,input:AudioPlanTimingChoice) => request<{action:SongConversationAction}>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/actions/${encodeURIComponent(actionId)}/timing-choice`,
  {method:'POST',body:JSON.stringify(input)}
);
export const requestNewAudioPlanBassAuthoring = (songId:string,actionId:string,input:AudioPlanBassAuthoringRequest) => request<{action:SongConversationAction}>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/actions/${encodeURIComponent(actionId)}/bass-authoring-retry`,
  {method:'POST',body:JSON.stringify(input)}
);
export const requestAudioPlanSourceCandidate = (songId:string,actionId:string,input:AudioPlanSourceSoundCandidateRequest) => request<{action:SongConversationAction}>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/actions/${encodeURIComponent(actionId)}/source-candidate`, {method:'POST',body:JSON.stringify(input)}
);
export const reevaluateAudioPlanSourceSound = (songId:string,actionId:string,input:AudioPlanSourceSoundReevaluationRequest) => request<{action:SongConversationAction}>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/actions/${encodeURIComponent(actionId)}/source-recheck`, {method:'POST',body:JSON.stringify(input)}
);
export const chooseAudioPlanSourceSound = (songId:string,actionId:string,input:AudioPlanSourceSoundChoice) => request<{action:SongConversationAction}>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/actions/${encodeURIComponent(actionId)}/source-choice`, {method:'POST',body:JSON.stringify(input)}
);
export const previewAudioPlanSourceSound = (songId:string,actionId:string,input:AudioPlanSourceSoundPreviewRequest) => request<{action:SongConversationAction}>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/actions/${encodeURIComponent(actionId)}/source-preview`, {method:'POST',body:JSON.stringify(input)}
);
export const preserveAudioPlanSourceSoundRelease = (songId:string,actionId:string,input:AudioPlanSourceSoundTailRequest) => request<{action:SongConversationAction}>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/actions/${encodeURIComponent(actionId)}/source-preview-tail`, {method:'POST',body:JSON.stringify(input)}
);
export const chooseAudioPlanSourceSoundPreview = (songId:string,actionId:string,input:AudioPlanSourceSoundPreviewChoice) => request<{action:SongConversationAction}>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/actions/${encodeURIComponent(actionId)}/source-preview-choice`, {method:'POST',body:JSON.stringify(input)}
);
export const keepSongConversationAction = (songId: string, actionId: string, baseRevisionId: string, audioPlanStepId?: string) => request<{plan: SongPlanRead; action: SongConversationAction}>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/actions/${encodeURIComponent(actionId)}/keep`, {
    method: 'POST', body: JSON.stringify({baseRevisionId, ...(audioPlanStepId ? {audioPlanStepId} : {})})
  }
);
export const resumeSongConversationAction = (songId: string, actionId: string, input?: {baseRevisionId: string; audioPlanSelection?: SongAudioPlanSelection}) => request<{action: SongConversationAction}>(
  `/v1/songs/${encodeURIComponent(songId)}/coproducer/actions/${encodeURIComponent(actionId)}/execute`, {method: 'POST', body: JSON.stringify(input ?? {})}
);
export const applyCoproducerProposal = (proposalId: string, baseRevisionId: string, alternativeSlot?:'A'|'B'|'C') => request<{
  proposal: CoproducerProposal;
  plan: SongPlanRead;
  message: CoproducerMessage;
}>(`/v1/coproducer/proposals/${encodeURIComponent(proposalId)}/apply`, {
  method: 'POST', body: JSON.stringify({ baseRevisionId,...(alternativeSlot?{alternativeSlot}:{}) })
});
export const dismissCoproducerProposal = (proposalId: string, message?: string) => request<{
  proposal: CoproducerProposal;
  message: CoproducerMessage;
}>(`/v1/coproducer/proposals/${encodeURIComponent(proposalId)}/dismiss`, {
  method: 'POST', body: JSON.stringify(message ? { message } : {})
});
export const createSongPlan = (songId: string) => request<{ plan: SongPlanRead }>(
  `/v1/songs/${encodeURIComponent(songId)}/plan`,
  { method: 'POST', body: JSON.stringify({}) }
);
export const appendSongPlanRevision = (songId: string, input: SongPlanRevisionInput) => request<{ plan: SongPlanRead }>(
  `/v1/songs/${encodeURIComponent(songId)}/plan/revisions`,
  { method: 'POST', body: JSON.stringify(input) }
);
export const editReinterpretationDraft = (songId: string, draftId: string, input: ReinterpretationDraftEdit) => request<{plan: SongPlanRead; alternative: ReinterpretationDraftSelection}>(
  `/v1/songs/${encodeURIComponent(songId)}/plan/alternatives/${encodeURIComponent(draftId)}/edits`,
  {method: 'POST', body: JSON.stringify(input)}
);
export const getArrangementRecordingProtectionCapability = (songId: string) => request<{ recordingProtection: ArrangementRecordingProtectionCapability }>(
  `/v1/songs/${encodeURIComponent(songId)}/arrangement/capabilities`
);
export const renderSavedArrangement = (songId: string, planRevisionId: string, options: { retryFailed?: boolean; signal?: AbortSignal } = {}) => renderArrangementDurably(songId, planRevisionId, options);
export const listArrangementRenders = (songId: string) => request<{ renders: ArrangementRenderRecord[] }>(
  `/v1/songs/${encodeURIComponent(songId)}/arrangement/renders`
);
export const getStemSeparationCapability = () => request<StemSeparationCapability>('/v1/stem-separation/capability');
export const listStemSeparationJobs = (songId: string) => request<{ jobs: StemSeparationJob[] }>(
  `/v1/songs/${encodeURIComponent(songId)}/stem-separations`
);
export const startStemSeparation = (songId: string, sourceAssetId: string, idempotencyKey: string, sourceRegion?: StemSourceRegion, modelName?: 'htdemucs_6s' | 'bs_roformer_sw') => request<{
  job: StemSeparationJob;
  reused: boolean;
  statusUrl: string;
}>(`/v1/songs/${encodeURIComponent(songId)}/stem-separations`, {
  method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({ sourceAssetId, ...(sourceRegion ? { sourceRegion } : {}), ...(modelName ? { modelName } : {}) })
});
export const listPreviewSets = (songId: string) => request<{ previewSets: PreviewSetRead[] }>(
  `/v1/songs/${encodeURIComponent(songId)}/preview-sets`
);
export const prepareCanonicalPreview = (songId: string, input: CanonicalPreviewInput) => request<CanonicalPreviewPreflightResponse>(
  `/v1/songs/${encodeURIComponent(songId)}/preview-sets/preflight`,
  { method: 'POST', body: JSON.stringify(input) }
);
export const listCanonicalPreviewSets = (songId: string) => request<{ previewSets: CanonicalPreviewSetRead[] }>(
  `/v1/songs/${encodeURIComponent(songId)}/canonical-preview-sets`
);
export const createCanonicalPreviewSet = (songId: string, input: CreateCanonicalPreviewInput, idempotencyKey: string) => request<{ previewSet: CanonicalPreviewSetRead; reused: boolean }>(
  `/v1/songs/${encodeURIComponent(songId)}/canonical-preview-sets`,
  { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(input) }
);
export const saveCanonicalPreviewDecision = (previewSetId: string, input: PreviewDecisionInput) => request<{ previewSet: CanonicalPreviewSetRead }>(
  `/v1/preview-sets/${encodeURIComponent(previewSetId)}/decision`,
  { method: 'PUT', body: JSON.stringify(input) }
);
export const getCanonicalPreviewSet = (previewSetId: string) => request<{ previewSet: CanonicalPreviewSetRead }>(
  `/v1/preview-sets/${encodeURIComponent(previewSetId)}`
);
export const createPreviewSet = (songId: string, input: CreatePreviewSetInput, idempotencyKey: string) => request<{ previewSet: PreviewSetRead; reused: boolean }>(
  `/v1/songs/${encodeURIComponent(songId)}/preview-sets`,
  { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(input) }
);
export const getPreviewSet = (previewSetId: string) => request<{ previewSet: PreviewSetRead }>(
  `/v1/preview-sets/${encodeURIComponent(previewSetId)}`
);
export const savePreviewDecision = (previewSetId: string, input: PreviewDecisionInput) => request<{ previewSet: PreviewSetRead }>(
  `/v1/preview-sets/${encodeURIComponent(previewSetId)}/decision`,
  { method: 'PUT', body: JSON.stringify(input) }
);
export const applyPreviewSet = (previewSetId: string, baseRevisionId: string, useCandidateAbcAsSectionDraft = false) => request<{
  previewSet: PreviewSetRead;
  planRevision: SongPlanRevision;
  alreadyApplied: boolean;
  usedCandidateAbcAsSectionDraft: boolean;
}>(`/v1/preview-sets/${encodeURIComponent(previewSetId)}/apply`, {
  method: 'POST', body: JSON.stringify({ baseRevisionId, ...(useCandidateAbcAsSectionDraft ? { useCandidateAbcAsSectionDraft: true } : {}) })
});
export const submitGeneration = (payload: Record<string, unknown>, idempotencyKey: string) => request<{
  generation: ControlGeneration;
  job: { id: string; status: string; attemptCount: number } | null;
  reused: boolean;
}>('/v1/generations', {
  method: 'POST',
  headers: { 'Idempotency-Key': idempotencyKey },
  body: JSON.stringify(payload)
});
export const assessRendererCapabilities = (rendererRequest: RendererRequest, targetDurationSeconds?: number | null) => request<{
  rendererCapabilities: RendererCapabilityReport;
}>('/v1/renderer/capabilities', {
  method: 'POST',
  body: JSON.stringify({ request: rendererRequest, ...(targetDurationSeconds == null ? {} : { targetDurationSeconds }) })
});
export const getGeneration = (generationId: string) => request<{ generation: ControlGeneration }>(`/v1/generations/${encodeURIComponent(generationId)}`);
export const getGenerationResult = (generationId: string) => request<ControlGenerationResult>(`/v1/generations/${encodeURIComponent(generationId)}/result`);
export const preflightSongCommit = (songId: string, input: SongCommitPreflightInput) => request<{
  preflight: SongCommitPreflight;
}>(`/v1/songs/${encodeURIComponent(songId)}/commits/preflight`, {
  method: 'POST',
  headers: { 'Idempotency-Key': input.idempotencyKey },
  body: JSON.stringify(input)
});
export const createSongCommit = (songId: string, input: SongCommitInput) => request<SongCommitSubmissionRead>(
  `/v1/songs/${encodeURIComponent(songId)}/commits`,
  {
    method: 'POST',
    headers: { 'Idempotency-Key': input.idempotencyKey },
    body: JSON.stringify(input)
  }
);
export const listSongCommits = (songId: string) => request<{ commits: SongCommitRecord[] }>(
  `/v1/songs/${encodeURIComponent(songId)}/commits`
);
export const getSongCommit = (commitId: string) => request<SongCommitStatusRead>(
  `/v1/commits/${encodeURIComponent(commitId)}`
);
export const getSongCommitResult = (commitId: string) => request<SongCommitResultRead>(
  `/v1/commits/${encodeURIComponent(commitId)}/result`
);
export const saveTakeEvaluation = (takeId: string, input: TakeEvaluationInput) => request<{
  evaluation: TakeEvaluationRead;
}>(`/v1/takes/${encodeURIComponent(takeId)}/evaluation`, {
  method: 'PUT',
  body: JSON.stringify(input)
});
export const getTakeEvaluation = (takeId: string) => request<{
  evaluation: TakeEvaluationRead | null;
}>(`/v1/takes/${encodeURIComponent(takeId)}/evaluation`);
export const uploadAsset = (songId: string, role: string, blob: Blob, fileName: string, metadata: Record<string, unknown>) => request<UploadResponse>(
  `/v1/assets?songId=${encodeURIComponent(songId)}&role=${encodeURIComponent(role)}`,
  {
    method: 'POST',
    headers: {
      'content-type': blob.type || 'application/octet-stream',
      'x-file-name': fileName,
      'x-asset-metadata': JSON.stringify(metadata)
    },
    body: blob
  }
);
export const getAudioWorkbench = (songId: string) => request<AudioWorkbench>(
  `/v1/songs/${encodeURIComponent(songId)}/audio-workbench`
);
export const getAudioWorkbenchCatalog = (songId: string) => request<AudioWorkbench>(
  `/v1/songs/${encodeURIComponent(songId)}/audio-workbench?includeWaveforms=false`
);
export const getAudioWorkbenchWaveform = (songId: string, assetId: string, signal?: AbortSignal) => request<{ assetId: string; waveformLevels: AudioWaveformLevel[] }>(
  `/v1/songs/${encodeURIComponent(songId)}/audio-workbench/${encodeURIComponent(assetId)}/waveform`,
  { signal }
);
/** HTTP headers only carry Latin-1, so a name like "Démo — take 2.wav" would make
 * fetch throw before uploading. Accents are dropped and other symbols become "-". */
export const headerSafeFileName = (name: string) => name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '-');
export const uploadAudioSource = (songId: string, file: File) => request<{ asset: AudioLibraryAsset; deduplicated: boolean }>(
  `/v1/songs/${encodeURIComponent(songId)}/audio-sources`,
  {
    method: 'POST',
    headers: {
      'content-type': file.type || audioContentTypeFor(file.name),
      'x-file-name': headerSafeFileName(file.name)
    },
    body: file
  }
);
export type RecordingCaptureReceipt = {
  captureId: string;
  songId: string;
  baseRevisionId: string;
  sourceAssetId: string;
  label: string;
  createdAt: string;
  manifestAsset: { id: string; sha256: string; byteCount: number; contentUrl: string };
  encodedSha256: string;
  encodedByteCount: number;
  completeCapture: boolean;
  verification: { encodedBytes: string; chunkSequence: string; decodedIdentity: string; completion: string; timing: string };
};
export const saveRecordingCapture = (songId: string, manifest: Record<string, unknown>) => request<{ recording: RecordingCaptureReceipt; reused: boolean }>(
  `/v1/songs/${encodeURIComponent(songId)}/recordings`, { method: 'POST', body: JSON.stringify(manifest) }
);
export const listRecordingCaptures = (songId: string, cursor?: string | null) => request<{ recordings: RecordingCaptureReceipt[]; cursor: string | null }>(
  `/v1/songs/${encodeURIComponent(songId)}/recordings${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`
);
export const addTakeAudioSource = (songId: string, takeId: string) => request<{ source: {
  asset: { id: string; sha256?: string; contentType?: string; byteCount?: number; contentUrl?: string };
  fileName: string;
  role: string;
  decodeSampleRateHz: number;
  sampleCount: number;
  peaksAssetId?: string;
}; reused: boolean }>(
  `/v1/songs/${encodeURIComponent(songId)}/audio-sources/takes/${encodeURIComponent(takeId)}`,
  { method: 'POST' }
);
export const createAudioRegion = (songId: string, input: AudioRegionInput) => request<{ region: AudioRegion }>(
  `/v1/songs/${encodeURIComponent(songId)}/audio-regions`,
  { method: 'POST', body: JSON.stringify(input) }
);
export const updateAudioRegion = (songId: string, regionId: string, input: AudioRegionUpdate) => request<{ region: AudioRegion }>(
  `/v1/songs/${encodeURIComponent(songId)}/audio-regions/${encodeURIComponent(regionId)}`,
  { method: 'PATCH', body: JSON.stringify(input) }
);
export const createAudioFlipSet = (songId: string, regionId: string) => request<{ flipSet: AudioFlipSet }>(
  `/v1/songs/${encodeURIComponent(songId)}/audio-regions/${encodeURIComponent(regionId)}/flips`,
  { method: 'POST', body: JSON.stringify({}) }
);
export const decideAudioFlipSet = (songId: string, flipSetId: string, choice: AudioFlipChoice, keep = false) => request<{ flipSet: AudioFlipSet }>(
  `/v1/songs/${encodeURIComponent(songId)}/audio-flip-sets/${encodeURIComponent(flipSetId)}/decision`,
  { method: 'POST', body: JSON.stringify({ choice, ...(keep ? { keep: true } : {}) }) }
);

function audioContentTypeFor(fileName: string): string {
  const extension = fileName.toLowerCase().split('.').pop();
  if (extension === 'wav') return 'audio/wav';
  if (extension === 'mp3') return 'audio/mpeg';
  if (extension === 'm4a') return 'audio/mp4';
  return 'application/octet-stream';
}
export const importLocalTrack = (payload: Record<string, unknown>) => request<{
  generationId: string;
  reused: boolean;
  statusUrl: string;
  resultUrl: string;
}>('/v1/imports/local-track', { method: 'POST', body: JSON.stringify(payload) });
export const importLocalGeneration = (payload: Record<string, unknown>) => request<{
  generationId: string;
  reused: boolean;
  statusUrl: string;
  resultUrl: string;
  takeCount: number;
}>('/v1/imports/local-generation', { method: 'POST', body: JSON.stringify(payload) });

export type PerformerProfile = {id:string;name:string;profileSha256:string;sampleManifestSha256:string;engineId:string;engineVersion:string;sampleRates:number[];assignable:boolean;available:boolean;technicalQualification:string;ownerReview:string};
export type SourceTimedPerformanceRequest={referenceId:string;contentHash:string;mapSha256:string;occurrenceId:string};
export type SourceTimedPerformanceChoice={referenceId:string;contentHash:string;mapSha256:string;label:string;mode:'source'|'half'|'double';timingBasis:'follow_source'|'fit_requested_tempo';requestedTempoBpm:number;available:boolean;reason:string|null};
export type PartPerformanceRecord = {sourceTiming?:{request:SourceTimedPerformanceRequest;mode:string;timingBasis:string;requestedTempoBpm:number};audio?:{id:string;sha256:string;contentType:string;byteCount:number;sampleRateHz:number;sampleCount:number}|null;id:string;songId:string;revisionId:string;partId:string;status:'queued'|'running'|'completed'|'failed'|'cancelled'|'interrupted';audioAssetId:string|null;receiptAssetId:string|null;failureMessage:string|null};
export const listPerformerProfiles=()=>request<{enabled:boolean;reason:string|null;profiles:PerformerProfile[]}>('/v1/performers');
export const listPartPerformances=(songId:string)=>request<{performances:PartPerformanceRecord[]}>(`/v1/songs/${encodeURIComponent(songId)}/performances`);
export const listSourceTimedPerformanceChoices=(songId:string)=>request<{revisionId:string;choices:SourceTimedPerformanceChoice[]}>(`/v1/songs/${encodeURIComponent(songId)}/performances/timing-choices`);
export const createPartPerformance=(songId:string,input:{revisionId:string;partId:string;occurrenceId?:string;materialId?:string;endingPolicy:'exact_length_truncate_v1';sourceTiming?:SourceTimedPerformanceRequest},idempotencyKey:string)=>request<{performance:PartPerformanceRecord;reused:boolean}>(`/v1/songs/${encodeURIComponent(songId)}/performances`,{method:'POST',headers:{'Idempotency-Key':idempotencyKey},body:JSON.stringify(input)});
export const recoverPartPerformance=(songId:string,id:string)=>request<{performance:PartPerformanceRecord;recoveryRequested:boolean}>(`/v1/songs/${encodeURIComponent(songId)}/performances/${encodeURIComponent(id)}/recover`,{method:'POST',body:'{}'});
export const cancelPartPerformance=(songId:string,id:string)=>request<{performance:PartPerformanceRecord}>(`/v1/songs/${encodeURIComponent(songId)}/performances/${encodeURIComponent(id)}/cancel`,{method:'POST',body:'{}'});
export const applyPartRecording=(songId:string,id:string,input:{revisionId:string;mode:'add_track'|'replace_clip';clipId?:string})=>request<{plan:SongPlanRead;reused:boolean}>(`/v1/songs/${encodeURIComponent(songId)}/performances/${encodeURIComponent(id)}/apply`,{method:'POST',body:JSON.stringify(input)});

export const assignSongPerformer=(songId:string,input:{revisionId:string;partId:string;profileId:string;profileSha256:string})=>request<{plan:SongPlanRead}>(`/v1/songs/${encodeURIComponent(songId)}/performer-assignments`,{method:'POST',body:JSON.stringify(input)});

