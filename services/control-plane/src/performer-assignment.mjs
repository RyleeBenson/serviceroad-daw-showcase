import {HttpError,requireUuid,stableJson} from './domain.mjs';
import {validateSongPerformance,admitPartPerformance,admitPerformanceLanes} from './song-performance.mjs';
import {assertSongRevisionPreservation} from './song-revision-guards.mjs';

const reject=message=>{throw new HttpError(409,'performer_assignment_invalid',message);};
const operationKeys=['type','partId','profileId','profileSha256','explanation'];
function selection(operation){
 if(!operation||typeof operation!=='object'||Array.isArray(operation)||Object.keys(operation).some(key=>!operationKeys.includes(key))||operation.type!=='assign_part_performer')reject('Choose one existing score part and an exact installed instrument.');
 if(typeof operation.partId!=='string'||!operation.partId||typeof operation.profileId!=='string'||!operation.profileId||!/^[a-f0-9]{64}$/.test(operation.profileSha256??''))reject('A score part and pinned instrument identity are required.');
 if(typeof operation.explanation!=='string'||!operation.explanation.trim()||operation.explanation.length>500||/[\u0000-\u001f\u007f]/.test(operation.explanation))reject('Give a short plain-text explanation of the instrument choice.');
 return structuredClone(operation);
}

/** Both UI and co-producer select IDs; only the installed catalog supplies
 * engine/asset identities. Assignment does not dispatch or claim audio quality.
 * Existing score locks retain score semantics; no protected audio is replaced. */
export function assignPartPerformer(document,operation,profiles){
 const chosen=selection(operation);
 if(document?.composition?.schemaVersion!==3||!document.composition.parts.some(part=>part.id===chosen.partId))reject('The instrument must target an existing rational-score part.');
 const profile=profiles.find(item=>item.id===chosen.profileId);
 if(!profile||profile.profileSha256!==chosen.profileSha256)throw new HttpError(409,'performer_identity_changed','The instrument catalog changed. Select its current qualified version.');
 const afterDocument=structuredClone(document);
 const performance=afterDocument.performance??{schemaVersion:1,sampleRateHz:48000,partBindings:[]};
 const previous=performance.partBindings.find(item=>item.partId===chosen.partId);
 // Retain supported controls when reselecting the identical instrument. A
 // different instrument starts at its declared defaults, without translating
 // arbitrary controls between unrelated profiles.
 const parameters=previous?.profileSha256===profile.profileSha256&&previous?.profileId===profile.id?structuredClone(previous.parameters):{};
 const binding={partId:chosen.partId,profileId:profile.id,profileSha256:profile.profileSha256,sampleManifestSha256:profile.sampleManifestSha256,engineId:profile.engineId,engineVersion:profile.engineVersion,parameters};
 const index=performance.partBindings.findIndex(item=>item.partId===chosen.partId);
 if(index<0)performance.partBindings.push(binding);else performance.partBindings[index]=binding;
 afterDocument.performance=validateSongPerformance(performance,afterDocument.composition);
 admitPartPerformance({performance:afterDocument.performance,partId:chosen.partId,profiles});
 admitPerformanceLanes(profile,{lanes:[]});
 assertSongRevisionPreservation(document,afterDocument);
 return {afterDocument,operation:{...chosen,binding:structuredClone(binding),sampleRateHz:performance.sampleRateHz}};
}

export function compilePerformerAssignments({document,operations,profiles,baseRevisionId}){
 requireUuid(baseRevisionId,'baseRevisionId');
 if(!Array.isArray(operations)||!operations.length||operations.length>32||operations.some(operation=>operation?.type!=='assign_part_performer'))reject('Instrument assignments must form one atomic proposal.');
 const seen=new Set(),receipts=[];let afterDocument=structuredClone(document);
 for(const operation of operations){
  if(seen.has(operation.partId))reject('Choose each part only once in an instrument proposal.');seen.add(operation.partId);
  const result=assignPartPerformer(afterDocument,operation,profiles);afterDocument=result.afterDocument;
  receipts.push({...result.operation,baseRevisionId});
 }
 return {afterDocument,operations:receipts};
}

/** Replay saved receipts without trusting unrelated fields in afterDocument.
 * At Apply the repository also supplies its current installed catalog. */
export function validateStoredPerformerAssignments({beforeDocument,afterDocument,operations,baseRevisionId,profiles}){
 const assignments=operations.filter(operation=>operation?.type==='assign_part_performer');
 if(!assignments.length){
  if(stableJson(beforeDocument?.performance??null)!==stableJson(afterDocument?.performance??null))reject('A proposal changed instruments without a typed assignment receipt.');
  return false;
 }
 if(assignments.length!==operations.length||assignments.length>32)reject('Instrument assignments cannot contain unrelated edits.');
 const expected=structuredClone(beforeDocument),seen=new Set();
 for(const receipt of assignments){
  if(!receipt||Object.keys(receipt).some(key=>![...operationKeys,'binding','sampleRateHz','baseRevisionId'].includes(key)))reject('The saved assignment receipt has unexpected fields.');
  selection(Object.fromEntries(operationKeys.map(key=>[key,receipt[key]])));
  if(!baseRevisionId||receipt.baseRevisionId!==baseRevisionId||seen.has(receipt.partId))reject('The assignment does not match its exact source revision and unique part.');seen.add(receipt.partId);
  if(expected.composition?.schemaVersion!==3||!expected.composition.parts.some(part=>part.id===receipt.partId))reject('The assigned part is absent from the saved score.');
  const performance=expected.performance??{schemaVersion:1,sampleRateHz:48000,partBindings:[]};
  if(receipt.sampleRateHz!==performance.sampleRateHz||receipt.binding?.partId!==receipt.partId||receipt.binding?.profileId!==receipt.profileId||receipt.binding?.profileSha256!==receipt.profileSha256)reject('The binding receipt does not match the reviewed choice.');
  const previous=performance.partBindings.find(item=>item.partId===receipt.partId);
  const parameters=previous?.profileSha256===receipt.profileSha256&&previous?.profileId===receipt.profileId?previous.parameters:{};
  if(stableJson(receipt.binding.parameters)!==stableJson(parameters))reject('An instrument choice cannot silently edit its saved controls.');
  const index=performance.partBindings.findIndex(item=>item.partId===receipt.partId);
  if(index<0)performance.partBindings.push(structuredClone(receipt.binding));else performance.partBindings[index]=structuredClone(receipt.binding);
  expected.performance=validateSongPerformance(performance,expected.composition);
  if(profiles){const admitted=admitPartPerformance({performance:expected.performance,partId:receipt.partId,profiles});admitPerformanceLanes(admitted.profile,{lanes:[]});}
 }
 if(stableJson(expected)!==stableJson(afterDocument))reject('The saved proposal contains changes outside its exact instrument assignments.');
 assertSongRevisionPreservation(beforeDocument,afterDocument);
 return true;
}

export const performerAssignmentSchema={type:'object',properties:{type:{type:'string',const:'assign_part_performer'},partId:{type:'string'},profileId:{type:'string'},profileSha256:{type:'string'},explanation:{type:'string'}},required:operationKeys,additionalProperties:false};
export const performerAssignmentInstructions='For a whole-Song or plan-revision context with an existing rational score, assign_part_performer chooses the actual instrument for an existing part. Use only an assignable profile ID and its exact profileSha256 from performerCatalog. Return only assignment operations in that proposal, at most one per part. Preserve every note, section, arrangement clip and unrelated binding. This chooses an ordinary instrument at its defaults; it does not synthesize audio or implement effects, bends, articulation, vocals, or a requested sound merely through the explanation. Use warnings for unsupported requests. A score hard lock protects written music; existing audio remains unchanged. A selected rational note-edit context does not support assignments: ask to return to whole-Song context. The owner still reviews and Keeps the proposal.';
