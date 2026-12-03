/** Public coverage is deliberately smaller than the hash-bound score snapshot.
 * Do not expose source documents, provider payloads or internal event receipts. */
export function publicConversationScoreCoverage(value) {
  if (value?.version === 'full-score-experiment-coverage-v1') return publicFullScoreExperimentCoverage(value);
  const modes = ['delegated_full_mix_partial_conditioning', 'selected_authored_part', 'complete_native_melodies'];
  const deliveries = ['generative_arrangement_direction', 'native_chord_symbols_only', 'outside_requested_part'];
  const lyricSources = ['instrumental', 'saved_user_materials', 'canonical_lyric_slices', 'producer_proposed_lyric_text'];
  const boundedText = (item, maximum) => typeof item === 'string' && item.length <= maximum && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(item);
  const text = item => boundedText(item, 2000);
  // Roles retain the canonical score's full descriptive bound; do not truncate
  // an exact compiled role or reject it under an unrelated display-text limit.
  const part = item => item && boundedText(item.id, 192) && boundedText(item.name, 160) && boundedText(item.role, 40000);
  if (!value || value.version !== 'native-score-control-coverage-v1' || !modes.includes(value.mode)
      || ![1, 3].includes(value.sourceSchemaVersion) || value.fullScorePerformed !== false
      || value.exactPerformanceEnforced !== false || value.coherentSingleMix !== true
      || value.waveformConsumed !== false || value.independentStems !== false
      || value.musicalAdherence !== 'unreviewed' || !lyricSources.includes(value.lyricSource)
      || ![value.harmonySymbolCount, value.nativeEventCount, value.otherWrittenEventCount].every(count => Number.isSafeInteger(count) && count >= 0)
      || !Array.isArray(value.nativeParts) || value.nativeParts.length < 1 || value.nativeParts.length > 2 || !value.nativeParts.every(part)
      || !Array.isArray(value.otherParts) || value.otherParts.length > 256
      || !value.otherParts.every(item => part(item) && deliveries.includes(item.delivery)
        && Array.isArray(item.unsupportedWrittenControls) && item.unsupportedWrittenControls.length <= 64
        && item.unsupportedWrittenControls.every(text))) return null;
  if (value.voiceSelection !== undefined && (!Array.isArray(value.voiceSelection) || value.voiceSelection.length !== value.nativeParts.length || new Set(value.voiceSelection.map(item => item.partId)).size !== value.voiceSelection.length
      || value.voiceSelection.some(item => !boundedText(item.partId, 192) || !value.nativeParts.some(part => part.id === item.partId)
        || !Array.isArray(item.voiceIds) || item.voiceIds.length > 128 || !item.voiceIds.every(id => boundedText(id, 192))
        || !Number.isSafeInteger(item.transmittedEventCount) || item.transmittedEventCount < 1
        || !Number.isSafeInteger(item.omittedEventCount) || item.omittedEventCount < 0 || !/^[a-f0-9]{64}$/.test(item.selectionSha256 ?? '')))) return null;
  if (value.occurrenceId !== undefined && (!boundedText(value.occurrenceId, 192) || !/^[a-f0-9]{64}$/.test(value.scoreScopeSha256 ?? '') || value.wholeSongPerformed !== false)) return null;
  if (value.sourceMaterialSha256 !== undefined && (!/^[a-f0-9]{64}$/.test(value.sourceMaterialSha256) || value.authoredMaterialComplete !== false)) return null;
  return {
    version: value.version, mode: value.mode, sourceSchemaVersion: value.sourceSchemaVersion,
    ...(value.voiceSelection ? { voiceSelection: value.voiceSelection.map(({ partId, voiceIds, transmittedEventCount, omittedEventCount, selectionSha256 }) => ({ partId, voiceIds: [...voiceIds], transmittedEventCount, omittedEventCount, selectionSha256 })) } : {}),
    nativeParts: value.nativeParts.map(({ id, name, role }) => ({ id, name, role })),
    otherParts: value.otherParts.map(({ id, name, role, delivery, unsupportedWrittenControls }) =>
      ({ id, name, role, delivery, unsupportedWrittenControls: [...unsupportedWrittenControls] })),
    harmonySymbolCount: value.harmonySymbolCount, nativeEventCount: value.nativeEventCount,
    otherWrittenEventCount: value.otherWrittenEventCount, fullScorePerformed: false, exactPerformanceEnforced: false,
    coherentSingleMix: true, waveformConsumed: false, independentStems: false,
    lyricSource: value.lyricSource, musicalAdherence: 'unreviewed',
    ...(value.occurrenceId !== undefined ? { occurrenceId: value.occurrenceId, scoreScopeSha256: value.scoreScopeSha256, wholeSongPerformed: false } : {}),
    ...(value.sourceMaterialSha256 !== undefined ? { sourceMaterialSha256: value.sourceMaterialSha256, authoredMaterialComplete: false } : {})
  };
}


/** Separate, explicitly unqualified transmission receipt. It cannot be mistaken
 * for the qualified narrow native-lane coverage contract above. */
function publicFullScoreExperimentCoverage(value) {
 const text=(v,max)=>typeof v==='string'&&v.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v);
 const part=p=>p&&text(p.id,192)&&text(p.name,160)&&text(p.role,40000);
 if(value.mode!=='complete_score_experiment'||value.qualification!=='unqualified_private_experiment'||value.sourceSchemaVersion!==3
  ||value.completeEventTransmission!==true||value.acousticAdherenceVerified!==false||value.fullScorePerformed!==false||value.exactPerformanceEnforced!==false
  ||value.coherentSingleMix!==true||value.waveformConsumed!==false||value.independentStems!==false||value.musicalAdherence!=='unreviewed'
  ||!['instrumental','canonical_lyric_slices'].includes(value.lyricSource)
  ||![value.harmonySymbolCount,value.nativeEventCount,value.otherWrittenEventCount].every(n=>Number.isSafeInteger(n)&&n>=0)||value.otherWrittenEventCount!==0
  ||!Array.isArray(value.nativeParts)||!value.nativeParts.length||value.nativeParts.length>64||!value.nativeParts.every(part)
  ||new Set(value.nativeParts.map(p=>p.id)).size!==value.nativeParts.length||!Array.isArray(value.otherParts)||value.otherParts.length
  ||!Array.isArray(value.unsupportedWrittenControls)||value.unsupportedWrittenControls.length>64||!value.unsupportedWrittenControls.every(v=>text(v,2000)))return null;
 return {version:value.version,mode:value.mode,qualification:value.qualification,sourceSchemaVersion:3,
  nativeParts:value.nativeParts.map(({id,name,role})=>({id,name,role})),otherParts:[],harmonySymbolCount:value.harmonySymbolCount,nativeEventCount:value.nativeEventCount,otherWrittenEventCount:0,
  fullScorePerformed:false,exactPerformanceEnforced:false,coherentSingleMix:true,waveformConsumed:false,independentStems:false,
  lyricSource:value.lyricSource,musicalAdherence:'unreviewed',completeEventTransmission:true,acousticAdherenceVerified:false,unsupportedWrittenControls:[...value.unsupportedWrittenControls]};
}
