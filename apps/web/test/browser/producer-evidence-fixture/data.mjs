// Synthetic silence and mocked UI evidence. No private recording, live listening, inference, or music-quality claim.
export const songId = 'a1111111-b111-4111-8111-c11111111111';
export const otherSongId = '22222222-2222-4222-8222-222222222222';
export const baseRevisionId = '33333333-3333-4333-8333-333333333333';
export const assetId = '44444444-4444-4444-8444-444444444444';
export const referenceId = '55555555-5555-4555-8555-555555555555';
export const originalSha256 = '643f8a8dc8bd9c19225afffad2becfec5426180b3749cb208abdf1a6c8354efc';
export function syntheticSourceBytes() {
  const bytes = new Uint8Array(32044), view = new DataView(bytes.buffer);
  /** @type {(value:string, offset:number)=>void} */
  const write = (value, offset) => bytes.set(new TextEncoder().encode(value), offset);
  write('RIFF',0); view.setUint32(4,32036,true); write('WAVEfmt ',8); view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true); view.setUint32(24,16000,true); view.setUint32(28,32000,true); view.setUint16(32,2,true); view.setUint16(34,16,true); write('data',36); view.setUint32(40,32000,true); return bytes;
}
export const reference = {
  id: referenceId, songId, contentHash: 'a'.repeat(64), kind: 'audio', intendedRole: 'unknown', reviewState: 'needs_review', assetId, sha256: originalSha256, byteCount: 32044, contentType: 'audio/wav', startSample: 1600, endSample: 14400, sampleRateHz: 16000,
  audioObservationSet: {
    schemaVersion: 1, contentHash: 'b'.repeat(64), identity: {songId,sourceReferenceId:referenceId,observationSetId:'66666666-6666-4666-8666-666666666666'},
    source: {originalAssetId:assetId,originalSha256,selectedSamples:{startSample:'1600',endSample:'14400'},sampleRateHz:16000}, preparation:{preparedSha256:'c'.repeat(64),sourceCropSha256:'d'.repeat(64)},
    qualification: 'offline_mocked_unqualified', coverage:{uncoveredWindows:[{startSeconds:.6,endSeconds:.9}],truncation:true},
    observations:[{id:'gesture',category:'unknown',description:'Synthetic fixture: no established pitch or instrument role.',alternatives:['Silence or unresolved low-level texture'],sourceTimeEstimate:{startSeconds:.1,endSeconds:.6},timingToleranceMs:80,confidence:{value:null,calibrated:false}}],
    components:[{id:'component',observedSound:'Unresolved gesture',possibleRoles:['unknown'],pitchStatus:'unknown',uncertainty:['Owner correction is needed before adopting this guidance.']}]
  }
};
export const decision = {
  schemaVersion:1,binding:{baseRevisionId,planHash:'1'.repeat(64),referenceSetHash:'2'.repeat(64)},
  intent:{requestedOutcome:'Retain the chosen source gesture while changing the groove.',hardRequirements:[{id:'retain-source',capability:'waveform_transformation',description:'Retain the chosen sound identity during the requested groove change.'}],softGoals:[]},
  materials:[{id:'material',roleProposal:'Rhythmic idea proposed for review',intentOrigin:'inference',sourceReferences:[{referenceId,contentHash:reference.contentHash}],preserveDimensions:['rhythm_articulation'],changeDimensions:['timbre_texture'],uncertainDimensions:['pitch_contour']}],
  operations:[{id:'transform',kind:'transform_waveform',expectedAudibleChange:'Change groove while retaining the selected sound.',requiredCapabilities:['waveform_transformation'],unresolvedAssumptions:['No qualified adapter implements this request.']}],
  openIssues:[{id:'missing-transform',kind:'capability',message:'Direct waveform groove transformation is unavailable; this request must remain blocked.'}]
};
export const initialPlan = {songId,currentRevision:{id:baseRevisionId,revisionNumber:1,document:{schemaVersion:2}}};
export const producedPlan = {songId,currentRevision:{id:'77777777-7777-4777-8777-777777777777',revisionNumber:2,document:{schemaVersion:2,production:decision}}};
