import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeCompositionEventTable,decodeCompositionEventTable} from '../src/composition-event-table.mjs';
const beat=(n,d=1)=>({n,d});
function events(){return Array.from({length:80},(_,i)=>({id:`section:event:${i}`,occurrenceId:'section',partId:i%2?'keys':'drums',voiceId:i%2?'section:keys':'section:kit',startBeat:beat(i,3),durationBeats:beat(1,3),kind:i%2?'chord':'percussion',...(i%2?{pitchesMidi:[48,55,60],motifId:'theme',tieGroupId:'section:tie'}:{hitName:'kick',hitMidi:36}),...(i%4===0?{velocity:i%127+1}:{}),...(i===1?{tuplet:{groupId:'section:triplet',actual:3,normal:2,index:0,unitBeats:beat(1,2)}}:{})}));}
test('event table preserves exact positions, chords, hits, tuplets, ties, tags and original ordering',()=>{
  const original=events(),before=structuredClone(original),packed=encodeCompositionEventTable(original);
  assert(packed.proof.savedBytes>0);assert.equal(packed.eventTable.encoding,'exact_event_table_v1');
  assert.deepEqual(decodeCompositionEventTable(packed.eventTable),original);assert.deepEqual(original,before);
});
test('malformed, incomplete and duplicate table rows cannot be decoded',()=>{
  for(const change of [t=>t.groups[0].rows.pop(),t=>t.groups[0].rows[1][0]=t.groups[0].rows[0][0],t=>t.groups[0].rows[0].pop(),t=>{const g=t.groups[0];g.rows[0][g.columns.indexOf('voiceId')+1]=999;},t=>t.groups[0].rationalColumns.pop()]){
    const table=structuredClone(encodeCompositionEventTable(events()).eventTable);change(table);assert.throws(()=>decodeCompositionEventTable(table));
  }
});
test('unsupported null fields and empty music retain the original representation',()=>{
  assert.equal(encodeCompositionEventTable([]),null);assert.equal(encodeCompositionEventTable([{...events()[0],motifId:null}]),null);
});
