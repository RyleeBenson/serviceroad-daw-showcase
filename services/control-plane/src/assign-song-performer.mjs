import {HttpError,requireUuid} from './domain.mjs';
import {assignPartPerformer} from './performer-assignment.mjs';
import {dispatchSongPlanRoute} from './song-plan-api.mjs';

/** A bounded UI operation sharing the co-producer's catalog resolver. The
 * existing revision transaction checks stale writes and all preservation rules. */
export async function assignSongPerformer({songId,input,repository,profiles}){
 songId=requireUuid(songId,'songId');
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['revisionId','partId','profileId','profileSha256'].includes(key)))throw new HttpError(400,'invalid_performer_assignment','Choose a saved Song revision, part and instrument.');
 const revisionId=requireUuid(input.revisionId,'revisionId');
 const plan=await repository.getSongPlan(songId);
 if(!plan?.currentRevision)throw new HttpError(409,'song_plan_not_created','Create the Song Plan before assigning instruments.');
 if(plan.currentRevision.id.toLowerCase()!==revisionId)throw new HttpError(409,'stale_plan_revision','The Song changed. Reopen its current instruments before saving.');
 const {afterDocument}=assignPartPerformer(plan.currentRevision.document,{type:'assign_part_performer',partId:input.partId,profileId:input.profileId,profileSha256:input.profileSha256,explanation:'Assigned the selected instrument to this saved composition part.'},profiles);
 const saved=await dispatchSongPlanRoute({method:'POST',pathname:`/v1/songs/${songId}/plan/revisions`,body:{baseRevisionId:revisionId,document:afterDocument,origin:'user_edit',summary:'Assigned instrument to saved composition'}},repository);
 return saved.body;
}
