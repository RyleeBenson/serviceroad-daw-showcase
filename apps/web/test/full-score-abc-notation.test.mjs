import test from 'node:test';
import assert from 'node:assert/strict';
import abcjs from 'abcjs';
import {fullScoreFixture} from '../../../services/control-plane/test/fixtures/full-score-fixture.mjs';
import {renderFullScoreAbc} from '../../../services/control-plane/src/composition-full-score-abc.mjs';
function readNotes(bytes){
 const b=Buffer.from(bytes),ppqn=b.readUInt16BE(12),notes=[];let at=14;
 while(at<b.length){assert.equal(b.toString('ascii',at,at+4),'MTrk');const end=at+8+b.readUInt32BE(at+4);at+=8;let tick=0,status=0;const active=new Map();
  const vlq=()=>{let n=0,x;do{x=b[at++];n=(n<<7)|(x&127);}while(x&128);return n;};
  while(at<end){tick+=vlq();let s=b[at++];if(s<128){at--;s=status;}else if(s<240)status=s;
   if(s===255){at++;const length=vlq();at+=length;continue;}if(s===240||s===247){const length=vlq();at+=length;continue;}
   const a=b[at++],type=s&240,ch=s&15;if(type===192||type===208)continue;const v=b[at++],key=`${ch}:${a}`;
   if(type===144&&v){active.set(key,{midi:a,channel:ch,start:tick/ppqn});}
   else if(type===128||(type===144&&!v)){const start=active.get(key);assert.ok(start);notes.push({...start,duration:tick/ppqn-start.start});active.delete(key);}
  }assert.equal(active.size,0);
 }return notes;
}
test('independent ABC parser and MIDI renderer preserve polyphonic chord members, exact attacks and percussion channel',()=>{
 const c=fullScoreFixture(),out=renderFullScoreAbc(c),tune=abcjs.parseOnly(out.text)[0];
 assert.equal(tune.lines[0].staff.length,4);
 // Fractional notation may warn about engraving; parsed duration remains exact.
 assert.ok((tune.warnings??[]).every(w=>w.includes('Duration not representable')));
 const notes=readNotes(abcjs.synth.getMidiFile(out.text,{midiOutputType:'binary'})[0]);
 assert.deepEqual(notes.map(n=>[n.midi,n.channel===9?'drum':'pitched',n.start]).sort(),[[36,'pitched',0],[43,'pitched',0],[72,'pitched',0],[74,'pitched',7/3],[24,'pitched',0],[36,'drum',0]].sort());
 assert.equal(notes.filter(n=>n.channel!==9&&[36,43].includes(n.midi)).length,2);
 for(const n of notes.filter(n=>n.channel!==9&&[36,43].includes(n.midi)))assert.equal(n.duration,5);
 assert.ok(Math.abs(notes.find(n=>n.midi===72).duration-1/3)<1e-12);
 assert.ok(Math.abs(notes.find(n=>n.midi===74).duration-2/3)<1e-12);
 assert.equal(new Set(out.lineage.filter(s=>!s.padding).map(s=>s.sourceEventId)).size,c.events.length);
});

test('a percussion-first part order cannot turn subsequent pitched voices into drum channels',()=>{
 const out=renderFullScoreAbc(fullScoreFixture({percussionFirst:true}));const notes=readNotes(abcjs.synth.getMidiFile(out.text,{midiOutputType:'binary'})[0]);
 assert.equal(notes.filter(n=>n.channel===9).length,1);assert.equal(notes.find(n=>n.channel===9).midi,36);assert.equal(notes.filter(n=>n.channel!==9).length,5);
});
