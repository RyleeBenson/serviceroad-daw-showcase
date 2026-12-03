import {readFile,writeFile} from 'node:fs/promises';
import {getSongPlan,appendSongPlanRevision} from '../src/song-plan-repository.mjs';
import {listMusicReferences} from '../src/phase-a-repository.mjs';
import {resolvePlanLyricPlacements} from '../src/musical-plan-lyrics.mjs';
import {validateMusicalPlan} from '../src/musical-plan.mjs';
const file='work/phase-a/qualification-v1/style-pop-1/manifest.json',manifest=JSON.parse(await readFile(file,'utf8'));
if(manifest.engineeringDecision!==true||manifest.caseId!=='style-pop-1')throw new Error('This correction is only authorized for the isolated Pop engineering fixture.');
const plan=await getSongPlan(manifest.songId),document=structuredClone(plan.currentRevision.document);
for(const lyric of document.musicalPlan.lyrics){
  const fragments=lyric.text.split('\n\n');if(fragments.length!==lyric.placements.length||new Set(lyric.placements.map(p=>p.occurrenceId)).size!==fragments.length)throw new Error('The known stanza-to-occurrence fixture mapping does not match.');
  lyric.placements.forEach((placement,index)=>{placement.textFragment=fragments[index];placement.textOccurrence=fragments.slice(0,index).filter(f=>f===fragments[index]).length;});
}
document.musicalPlan=resolvePlanLyricPlacements(document.musicalPlan);validateMusicalPlan(document.musicalPlan,{references:await listMusicReferences(manifest.songId),forApproval:true});
const saved=await appendSongPlanRevision({songId:manifest.songId,baseRevisionId:plan.currentRevision.id.toLowerCase(),document,origin:'user_edit',summary:'Engineering test correction: derive lyric offsets from the exact authored stanza text'});
manifest.engineeringPlanDecisions=[...(manifest.engineeringPlanDecisions||[]),{decision:'Preserve the reviewed stanza-to-section mapping and compute offsets from exact lyric fragments.',revisionId:saved.currentRevision.id}];await writeFile(file,JSON.stringify(manifest,null,2),{mode:0o600});console.log(JSON.stringify({revisionId:saved.currentRevision.id,lyricsUnchanged:true,allWordsPlaced:true}));
