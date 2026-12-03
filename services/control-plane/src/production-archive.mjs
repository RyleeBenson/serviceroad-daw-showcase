import {HttpError,requireUuid,sha256Hex,stableJson} from './domain.mjs';

const hash=value=>sha256Hex(stableJson(value));
const fail=message=>{throw new HttpError(409,'production_archive_changed',message);};
export function validateProductionArchive(value){
  const fields=['schemaVersion','sourceRevisionId','productionHash','applicationHash'];
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!fields.includes(key))||fields.some(key=>!Object.hasOwn(value,key))||value.schemaVersion!==1)fail('The production archive must be an exact versioned immutable-revision pointer.');
  requireUuid(value.sourceRevisionId,'productionArchive.sourceRevisionId');
  if(![value.productionHash,value.applicationHash].every(value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)))fail('The production archive requires exact saved decision and application hashes.');
  return structuredClone(value);
}
function content(document){const result=structuredClone(document);delete result.production;if(result.rootDependencies?.contentBindings)delete result.rootDependencies.contentBindings.productionHash;return result;}
/** A later edit retains the exact applied receipt in its immutable parent root.
 * This is not an approval bypass: the normal writer verifies the pointer against
 * that same Song revision in its transaction before publishing any new root. */
export function supersedeAppliedProduction(before,after,{baseRevisionId}){
  if(!before.production?.application||stableJson(after.production??null)!==stableJson(before.production)||stableJson(content(before))===stableJson(content(after)))return after;
  after.productionArchive={schemaVersion:1,sourceRevisionId:requireUuid(baseRevisionId,'baseRevisionId'),productionHash:hash(before.production),applicationHash:hash(before.production.application)};
  delete after.production;
  return after;
}
