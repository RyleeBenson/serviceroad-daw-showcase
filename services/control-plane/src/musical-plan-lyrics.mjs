import {HttpError} from './domain.mjs';
/** Models select exact lyric fragments; offsets are computed from original text. */
export function resolvePlanLyricPlacements(plan){
  const resolved=structuredClone(plan);
  for(const lyric of resolved.lyrics || [])for(const placement of lyric.placements || []){
    if(placement.textFragment===undefined)continue;
    const fragment=placement.textFragment;
    if(typeof fragment!=='string'||!fragment.trim())throw new HttpError(400,'invalid_lyric_placement','A lyric placement needs its exact source fragment.');
    const matches=[];let from=0;
    while(from<=lyric.text.length){const index=lyric.text.indexOf(fragment,from);if(index<0)break;matches.push(index);from=index+1;}
    const selected=placement.textOccurrence;
    if(!matches.length||(!Number.isSafeInteger(selected)&&matches.length!==1)||selected!==undefined&&(!Number.isSafeInteger(selected)||selected<0||selected>=matches.length))throw new HttpError(400,'invalid_lyric_placement','The exact lyric fragment is absent or needs a specific source occurrence.');
    placement.textStart=matches[selected ?? 0];placement.textEnd=placement.textStart+fragment.length;
    delete placement.textFragment;delete placement.textOccurrence;
  }
  return resolved;
}
