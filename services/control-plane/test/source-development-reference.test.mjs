import test from 'node:test';
import assert from 'node:assert/strict';
import {primaryReferenceCandidates} from '../src/audio-plan-semantic-sources.mjs';
import {selectSourceDevelopmentReference,compileSourceDevelopmentOperation,validateSourceDevelopmentOperation} from '../src/source-development-contract.mjs';
import {sourceFixture,resolveIntent,id,hash,clone} from './source-use-fixture.mjs';

function fixture(){
 const f=sourceFixture();resolveIntent(f.record);
 const references=f.audioContext.sources.map((s,i)=>({id:id(`owner-ref-${i}`),schemaVersion:1,songId:f.song.id,kind:'audio',assetId:s.id,sha256:s.sha256,
  contentType:'audio/wav',byteCount:1000,startSample:0,endSample:s.sampleCount,sampleCount:s.sampleCount,sampleRateHz:s.sampleRateHz,audioRegionId:null,
  intendedRole:i?'Owner progression role':'Owner material role',observations:'',reviewState:'needs_review',provenance:{source:'owner-upload'}}));
 for(const r of references)r.contentHash=hash(r);
 const duplicate={...clone(references[0]),id:id('producer-ref'),intendedRole:'Inferred preparation role',provenance:{...references[0].provenance,
  conversationSourcePreparation:{preparationId:id('preparation'),actionId:id('preparation-action'),roleOrigin:'producer_inference',preservesOriginalAsset:true,sourceTakeId:null}}};
 duplicate.contentHash=hash(duplicate);references.push(duplicate);f.admission.references=references;
 const step={id:'develop',source:{kind:'saved_audio',assetId:f.audioContext.sources[0].id,regionId:null,stepId:null},operation:{kind:'source_developed_recording',label:'Synthetic full source candidate',requestedRole:'New instrumental candidate',style:'Connected synthetic instrumental development.',instrumental:true,durationSeconds:160,admissionMode:'private_audition_candidate',semanticSourceUses:null,sourceUseObligationsSha256:null}};
 const options={admission:f.admission,audioContext:f.audioContext,sourceUseResolution:f.record.sourceUseResolution};
 return {...f,references,duplicate,step,options};
}
const entries=refs=>refs.map(r=>({referenceId:r.id,sourceKey:`synthetic_${r.id}`}));
test('exact producer-inference metadata duplicate selects original owner reference independent of order, without modifying any reference',()=>{
 const f=fixture(),before=hash(f.references),pair=[f.references[0],f.duplicate];
 for(const refs of [pair,[...pair].reverse()]){
  assert.deepEqual(primaryReferenceCandidates(refs),[f.references[0]]);
  assert.equal(selectSourceDevelopmentReference(entries(refs),refs).referenceId,f.references[0].id);
 }
 assert.equal(hash(f.references),before);assert.notEqual(f.duplicate.intendedRole,f.references[0].intendedRole);
});
test('full native compiler binds exact original roles, references and complete source tuples',()=>{
 const f=fixture(),before=hash(f.references),op=compileSourceDevelopmentOperation(f.step,f.options).operation;
 assert.deepEqual(op.semanticSourceUses.map(x=>x.binding.referenceId),f.references.slice(0,2).map(x=>x.id));
 assert.deepEqual(op.semanticSourceUses.map(x=>x.binding.referenceContentHash),f.references.slice(0,2).map(x=>x.contentHash));
 assert.deepEqual(op.semanticSourceUses.map(x=>x.binding.sourceIdentity),f.record.sourceUseResolution.obligations.sources.map(x=>x.sourceIdentity));
 validateSourceDevelopmentOperation(f.step,f.options);assert.equal(hash(f.references),before);
});
for(const [name,change]of [
 ['different original hash',r=>r.sha256='f'.repeat(64)],['different range',r=>r.endSample--],['different sample count',r=>r.sampleCount--],
 ['different provenance',r=>r.provenance.source='another-upload'],['owner-written role marker',r=>r.provenance.conversationSourcePreparation.roleOrigin='owner'],
 ['unpreserved original',r=>r.provenance.conversationSourcePreparation.preservesOriginalAsset=false],['take binding',r=>r.provenance.conversationSourcePreparation.sourceTakeId=id('take')],
 ['invalid preparation UUID',r=>r.provenance.conversationSourcePreparation.preparationId='invalid'],['padded action UUID',r=>r.provenance.conversationSourcePreparation.actionId+=' '],
 ['extra provenance field',r=>r.provenance.conversationSourcePreparation.extra=true],['different owner observations',r=>r.observations='Distinct finding'],
 ['reviewed interpretation',r=>r.reviewState='reviewed'],['analysis findings',r=>r.analysis={finding:'distinct'}]
])test(`metadata collapse preserves ambiguity for ${name}`,()=>{
 const f=fixture();change(f.duplicate);const pair=[f.references[0],f.duplicate],before=hash(pair);
 assert.deepEqual(primaryReferenceCandidates(pair),pair);
 assert.throws(()=>selectSourceDevelopmentReference(entries(pair),pair),{code:'source_development_reference_ambiguous'});assert.equal(hash(pair),before);
});
test('zero or multiple genuine owner originals remain ambiguous; no UUID or ordering fallback',()=>{
 const f=fixture();const other={...clone(f.references[0]),id:id('second-owner'),contentHash:'a'.repeat(64)};
 assert.throws(()=>selectSourceDevelopmentReference(entries([f.references[0],other]),[f.references[0],other]),{code:'source_development_reference_ambiguous'});
 const another={...clone(f.duplicate),id:id('another-producer')};
 assert.throws(()=>selectSourceDevelopmentReference(entries([f.duplicate,another]),[f.duplicate,another]),{code:'source_development_reference_ambiguous'});
 assert.throws(()=>selectSourceDevelopmentReference(entries([f.duplicate]),[f.duplicate]),{code:'source_development_reference_ambiguous'});
 assert.throws(()=>selectSourceDevelopmentReference([],[]),{code:'source_development_reference_ambiguous'});
});
test('analysis attachments stay supplemental and cannot replace original owner reference',()=>{
 const f=fixture(),analysis={...clone(f.references[0]),id:id('analysis'),audioObservationSet:{notExecuted:'synthetic'}};
 const pair=[analysis,f.references[0]];assert.equal(selectSourceDevelopmentReference(entries(pair),pair).referenceId,f.references[0].id);
 assert.throws(()=>selectSourceDevelopmentReference(entries([analysis]),[analysis]),{code:'source_development_reference_ambiguous'});
});
test('post-compile source hash, reference content hash and full range tampering still fail validation',()=>{
 for(const change of [s=>s.operation.semanticSourceUses[0].binding.sourceIdentity.sha256='a'.repeat(64),s=>s.operation.semanticSourceUses[0].binding.sourceIdentity.endSample--,s=>s.operation.semanticSourceUses[0].binding.referenceContentHash='b'.repeat(64)]){
  const f=fixture();compileSourceDevelopmentOperation(f.step,f.options);change(f.step);assert.throws(()=>validateSourceDevelopmentOperation(f.step,f.options));
 }
});
test('existing unreferenced single-source entry fallback is unchanged',()=>{
 const e={referenceId:null,sourceKey:'synthetic-unreferenced'};assert.equal(selectSourceDevelopmentReference([e],[]),e);
});
