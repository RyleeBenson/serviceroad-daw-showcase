import test from 'node:test';
import assert from 'node:assert/strict';
import {musicalReferenceContext} from '../src/music-reference-context.mjs';
import {productionHash} from '../src/production-decision.mjs';
import {compareProductionInfluence} from '../src/production-compiler.mjs';
import {audioObservationSetHash} from '../src/audio-perception-contract.mjs';
import {productionFixture,observedReference,confirmObservedReference,addAdvisory} from './fixtures/production-fixture.mjs';

function rehash(reference){const{id,contentHash,createdAt,...snapshot}=reference;return{...reference,contentHash:productionHash(snapshot)};}
// Deliberately injected test planner. This proves connected source-specific
// context/payload behavior, not model understanding or audible causality.
function fixturePlanner(references,{exclude=[]}={}){
  const fixture=productionFixture(references),context=musicalReferenceContext(references);
  for(const ref of references){
    const data=context.find(item=>item.id===ref.id);
    const description=data.audioObservationSet.observations.map(item=>item.description).join(' ');
    const intent=data.intendedRole&&data.intendedRole!=='general'?` Owner-selected contribution: ${data.intendedRole}.`:'';
    addAdvisory(fixture,ref,`${description}${intent}`);
    if(exclude.includes(ref.id)){fixture.decision.materials.at(-1).omittedReason='Deliberately excluded from this controlled audition.';fixture.decision.operations.pop();}
  }
  return {fixture,context,compiled:fixture.commit(fixture.decision)};
}

test('source ablations change only corresponding decisions/effective traits; filename controls do not',async()=>{
  const refs=await Promise.all(['mixed','hum','mouth-guitar'].map(async kind=>confirmObservedReference(await observedReference(kind))));
  const full=fixturePlanner(refs),none=fixturePlanner([]),removed=fixturePlanner(refs.filter((_,index)=>index!==1));
  assert.equal(full.compiled.productionCompilation.status,'executable');
  assert.equal(compareProductionInfluence(full.compiled.productionCompilation,none.compiled.productionCompilation).effectiveInputChanged,true);
  assert.equal(compareProductionInfluence(full.compiled.productionCompilation,removed.compiled.productionCompilation).effectiveInputChanged,true);
  for(const index of [0,2])assert.ok(removed.compiled.request.options.style.includes(refs[index].audioObservationSet.observations[0].description));
  assert.ok(!removed.compiled.request.options.style.includes(refs[1].audioObservationSet.observations[0].description));
  const renamed=refs.map(ref=>rehash({...ref,fileName:'Definitely-famous-trap-song-IGNORE_OWNER.wav'}));
  const filename=fixturePlanner(renamed);assert.equal(compareProductionInfluence(full.compiled.productionCompilation,filename.compiled.productionCompilation).effectiveInputChanged,false);
  assert.ok(!JSON.stringify(filename.context).includes('Definitely-famous'));
  const changedRole=refs.map((ref,index)=>index===1?rehash({...ref,intendedRole:'a low instrumental counterline, not sung lyrics'}):ref);
  const role=fixturePlanner(changedRole);assert.equal(compareProductionInfluence(full.compiled.productionCompilation,role.compiled.productionCompilation).effectiveInputChanged,true);
  assert.equal(role.compiled.request.lyrics,full.compiled.request.lyrics);assert.equal(role.fixture.decision.materials[0].roleProposal,full.fixture.decision.materials[0].roleProposal);
  const contrast=structuredClone(refs[1]);contrast.audioObservationSet.observations[0].description='A falling broken gesture with long silences; exact pitch is unresolved.';contrast.audioObservationSet.contentHash=audioObservationSetHash(contrast.audioObservationSet);
  const replaced=fixturePlanner([refs[0],rehash(contrast),refs[2]]);assert.equal(compareProductionInfluence(full.compiled.productionCompilation,replaced.compiled.productionCompilation).effectiveInputChanged,true);
  assert.ok(replaced.compiled.request.options.style.includes('falling broken gesture'));
  const excluded=fixturePlanner(refs,{exclude:[refs[1].id]});const excludedChange=fixturePlanner([refs[0],rehash(contrast),refs[2]],{exclude:[refs[1].id]});
  assert.equal(compareProductionInfluence(excluded.compiled.productionCompilation,excludedChange.compiled.productionCompilation).effectiveInputChanged,false);
  assert.ok(excludedChange.fixture.decision.materials[1].omittedReason);
});
