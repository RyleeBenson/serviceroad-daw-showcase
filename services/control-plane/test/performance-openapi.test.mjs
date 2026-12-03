import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const spec=await readFile(new URL('../openapi.yaml',import.meta.url),'utf8');
const schema=name=>spec.split(`    ${name}:\n`)[1]?.split(/^    [A-Za-z][A-Za-z0-9]*:\n/m)[0];
test('public Song contract preserves performance, musical intent and protection fields',()=>{
 const root=schema('SongPlanDocument');for(const field of ['performance','musicalPlan','compositionConstraints','composition','arrangement'])assert.match(root,new RegExp(`^        ${field}:`,'m'));
 assert.match(schema('SongPerformance'),/maxItems: 64/);assert.match(schema('PartPerformanceRequest'),/additionalProperties: false/);
});
test('editable clips belong to ArrangementDocument, including sampled and preview lineage',()=>{
 const arrangement=schema('ArrangementDocument');assert.match(arrangement,/^        clips:/m);assert.doesNotMatch(schema('ArrangementRender'),/^        clips:/m);
 for(const field of ['performanceJobId','previewCandidateId'])assert.match(arrangement,new RegExp(`^                  ${field}:`,'m'));
});
test('all recorded-part routes have unique callable operation IDs and explicit recovery semantics',()=>{
 for(const id of ['listQualifiedPartPerformers','assignSavedSongPartPerformer','getPinnedSongPerformanceSource','listSongPartRecordings','renderPinnedSongPart','getSongPartRecording','cancelSongPartRecording','applyRecordedPartToSong'])assert.equal([...spec.matchAll(new RegExp(`operationId: ${id}\\n`,'g'))].length,1);
 assert.match(spec,/name: Idempotency-Key, required: true/);assert.match(spec,/same key and input when reconciling/);assert.match(spec,/exact_length_truncate_v1/);
});

test('instrument assignment is a closed saved-revision operation with a server receipt',()=>{
 assert.match(schema('CoproducerPerformerAssignment'),/additionalProperties: false/);
 assert.match(schema('CoproducerPerformerAssignment'),/const: assign_part_performer/);
 assert.match(schema('CoproducerPerformerAssignment'),/baseRevisionId/);
 assert.match(spec,/Available with render dispatch disabled/);
});
