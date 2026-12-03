import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {citationRecoveryFixture} from './helpers/citation-repair-recovery-fixture.mjs';
import {selectCompositionCitationRepairRecovery,validateCompositionCitationRepairRecovery} from '../src/composition-citation-repair-recovery.mjs';
import {createCompositionEvidenceStore} from '../src/composition-evidence-store.mjs';

function selected(){const f=citationRecoveryFixture();f.run.state=selectCompositionCitationRepairRecovery({run:f.run,...f.selection});return f;}

test('omitted receipts retain pure state projection without inventing external proof',()=>{
  const f=selected();
  const checked=validateCompositionCitationRepairRecovery({run:f.run});
  assert.equal(checked.decision.id,f.run.state.citationRepairRecoveryMode.id);
  assert.equal(checked.attempt,null);
});

for(const field of ['sourceReceipt','failedStartedReceipt','failedReceipt']){
  test(`an explicitly absent ${field} cannot fall back to the embedded decision`,()=>{
    const f=selected();
    assert.throws(()=>validateCompositionCitationRepairRecovery({run:f.run,[field]:null}),
      error=>error.code==='composition_citation_recovery_unavailable');
  });
}

test('independently read production Blob receipts remain valid without SQL hydration',async()=>{
  const f=selected(),objects=new Map();
  const blobStore={
    async putBuffer(name,bytes){assert.ok(!objects.has(name));objects.set(name,Buffer.from(bytes));},
    async downloadBlob(name){assert.ok(objects.has(name));const bytes=objects.get(name);return{contentLength:bytes.length,readableStreamBody:Readable.from([bytes])};}
  };
  const store=createCompositionEvidenceStore({production:true,blobStore,
    historicalReader:async()=>assert.fail('Existing authenticated Blob evidence must not require SQL hydration')});
  const proof={};
  for(const field of ['sourceReceipt','failedStartedReceipt','failedReceipt']){
    const receipt=f[field];
    await store.append(receipt);
    proof[field]=await store.readEventReadOnly({runId:receipt.runId,attemptId:receipt.attemptId,eventType:receipt.eventType});
  }
  assert.doesNotThrow(()=>validateCompositionCitationRepairRecovery({run:f.run,...proof}));
});
