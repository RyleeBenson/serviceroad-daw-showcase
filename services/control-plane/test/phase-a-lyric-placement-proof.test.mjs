import test from 'node:test';
import assert from 'node:assert/strict';
import {buildLyricPlacementProof} from '../scripts/run-phase-a-catalog.mjs';

test('lyric review proof follows exact UTF-16 ranges for supplied Unicode text',()=>{
  const text='🎵 \nA';
  const complete={text,sha256:'retained-source-hash',placements:[{textStart:0,textEnd:2},{textStart:4,textEnd:5}]};
  const [proof]=buildLyricPlacementProof([complete]);
  assert.equal(proof.allWordsPlaced,true);
  assert.equal(proof.textLength,5);
  assert.deepEqual(proof.placements.map(p=>p.exactText),['🎵','A']);
  const [missing]=buildLyricPlacementProof([{...complete,placements:[{textStart:0,textEnd:4}]}]);
  assert.equal(missing.allWordsPlaced,false,'a missing final character cannot hide behind code-point indexing');
  assert.equal(complete.text,text);
});
