import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {productionStageFixture} from './fixtures/production-stage-fixture.mjs';
import {createSongPlanTransactionTransport} from './fixtures/song-plan-transaction-transport.mjs';
import {createProductionStageStore} from '../src/production-stage-store.mjs';
import {createProductionStages} from '../src/production-stage-core.mjs';
import {createProductionStageExecutors,finalizeProductionStages} from '../src/production-stage-adapters.mjs';
import {assertProductionStageAdmission,assertProductionStagesInTransaction} from '../src/production-stage-repository.mjs';
import {appendSongPlanRevision,getSongPlanPublication} from '../src/song-plan-repository.mjs';
import {dispatchSongPlanRoute} from '../src/song-plan-api.mjs';
import {createSongPlanPublication,songPlanDocumentHash} from '../src/song-plan-publication.mjs';
import {createProductionBinding,productionHash} from '../src/production-decision.mjs';
import {buildSongRootDependencies} from '../src/song-root-dependencies.mjs';
import {validateSongPlanDocument} from '../src/song-plan.mjs';

// Connected module evidence: actual stage store on local disk, actual mixed
// source/score adapters and finalizer, actual revision/publication writer,
// transactional stage guard, and ordinary Save/Undo route. Only database
// transport and owner-authorship attestation are injected. This is not actual
// SQL/Blob, browser, provider, waveform, or audible acceptance evidence.
test('SQL transport rejects malformed projections and missing Song/reference selectors instead of fabricating rows',async()=>{
  const f=await productionStageFixture(),{pool,dependencies:{Sql}}=createSongPlanTransactionTransport(f.source);
  const tx=new Sql.Transaction(pool);await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
  const currentReferences=`SELECT r.ReferenceId,r.ContentHash,r.SnapshotJson,r.CreatedAt FROM dbo.MusicReferenceSnapshots r WITH(UPDLOCK,HOLDLOCK)
    WHERE r.SongId=@song AND NOT EXISTS(SELECT 1 FROM dbo.MusicReferenceSnapshots n WITH(UPDLOCK,HOLDLOCK) WHERE n.SongId=r.SongId AND n.SupersedesReferenceId=r.ReferenceId) ORDER BY r.CreatedAt,r.ReferenceId;`;
  const archivedReferences=`SELECT r.ReferenceId,r.ContentHash,r.SnapshotJson,r.CreatedAt FROM dbo.MusicReferenceSnapshots r WITH(UPDLOCK,HOLDLOCK)
    WHERE r.SongId=@song AND r.ReferenceId IN(SELECT TRY_CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@archiveReferences));`;
  const query=(q,values={})=>{const request=new Sql.Request(tx);for(const [name,value] of Object.entries(values))request.input(name,null,value);return request.query(q);};
  try{
    assert.equal((await query(currentReferences,{song:f.source.songId})).recordset.length,1);
    assert.equal((await query(archivedReferences,{song:f.source.songId,archiveReferences:JSON.stringify([f.source.references[0].id])})).recordset.length,1);
    for(const [q,values,error] of [
      ['SELECT definitely_not_a_column FROM dbo.SongPlans p WHERE p.SongId=@missingSong',{},/Unsupported SQL shape/],
      ['SELECT definitely_not_a_column FROM dbo.SongPlans p WHERE p.SongId=@song;',{song:f.source.songId},/Unsupported SQL shape/],
      [currentReferences,{},/Missing bound @song/],
      [currentReferences,{song:null},/Invalid selector @song/],
      [currentReferences.replace('r.ContentHash','r.definitely_not_a_column'),{song:f.source.songId},/Unsupported SQL shape/],
      [currentReferences.replace('r.SongId=@song AND ',' '),{song:f.source.songId},/Unsupported SQL shape/],
      [archivedReferences,{song:f.source.songId},/Missing bound @archiveReferences/],
      [archivedReferences,{song:f.source.songId,archiveReferences:undefined},/Invalid selector @archiveReferences/],
      [archivedReferences,{song:f.source.songId,archiveReferences:'{}'},/Invalid JSON array selector/],
      [archivedReferences,{song:f.source.songId,archiveReferences:'[]'},/Invalid archive reference IDs/]
    ])await assert.rejects(query(q,values),error);
    // The same supported shape also requires its declared transaction context.
    await assert.rejects(pool.query(currentReferences,{song:f.source.songId}),/requires the writer transaction/);
  }finally{await tx.rollback();}
  assert.equal(pool.state.revisions.length,1);assert.equal(pool.state.publications.length,0);
});

async function harness(t,{rootDependencies=false}={}){
  const f=await productionStageFixture();
  if(rootDependencies){
    f.source.document.rootDependencies=buildSongRootDependencies({document:f.source.document});
    f.source.document.production.binding=createProductionBinding(f.source);
    const binding=f.source.document.production.binding;
    for(const operation of f.source.document.production.operations)if(operation.kind==='edit_composition'){
      Object.assign(operation.parameters,{planHash:binding.planHash,compositionHash:binding.compositionHash});
    }
    f.source.document.rootDependencies=buildSongRootDependencies({document:f.source.document});
  }
  f.source.document=validateSongPlanDocument(f.source.document);
  const transport=createSongPlanTransactionTransport(f.source),{pool,readPlan,dependencies}=transport;
  const directory=await mkdtemp(path.join(tmpdir(),'stage-revision-integration-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const physical=createProductionStageStore({production:false,rootDirectory:directory});
  const append=(input,options={})=>appendSongPlanRevision(input,{...dependencies,...options});
  const readPublication=input=>getSongPlanPublication(input,dependencies);
  const makeService=()=>createProductionStages({
    store:createProductionStageStore({production:false,rootDirectory:directory}),
    executors:createProductionStageExecutors(),finalize:finalizeProductionStages,
    append,readPublication,assertInTransaction:assertProductionStagesInTransaction,
    admitSource:input=>assertProductionStageAdmission(input,dependencies)
  });
  const service=makeService();
  const repository={getSong:async()=>({id:f.source.songId}),getSongPlan:async()=>readPlan(),appendSongPlanRevision:append};
  const ownerEvidence={isAttested:async()=>true,attest:async()=>{throw new Error('Unchanged owner direction must not require new authorship evidence.');}};
  const save=body=>dispatchSongPlanRoute({method:'POST',pathname:`/v1/songs/${f.source.songId}/plan/revisions`,body},repository,{ownerEvidence});
  const create=async key=>{
    const result=await service.create({source:f.source,requestKey:key});
    assert.equal(result.candidate.phase,'pending',JSON.stringify(result.candidate.graph.blockers));
    const ready=await service.run(f.source.songId,result.candidate.id);assert.equal(ready.phase,'editable_ready');return ready;
  };
  const publication=record=>createSongPlanPublication({songId:f.source.songId,operationId:record.id,
    baseRevisionId:record.graph.sourceRevisionId,candidateManifestHash:record.candidate.candidateManifestHash,purpose:'production_stages_keep'});
  return {f,pool,physical,readPlan,service,makeService,save,create,publication,readPublication};
}

test('distinct ready stage candidates use distinct publication tuples; the real writer rejects the second stale Keep',async t=>{
  const h=await harness(t),first=await h.create('first-candidate'),second=await h.create('second-candidate');
  const firstTuple=h.publication(first),secondTuple=h.publication(second);
  assert.notEqual(first.id,second.id);assert.notEqual(firstTuple.publicationId,secondTuple.publicationId);
  assert.equal(h.pool.state.revisions.length,1);assert.equal(h.pool.state.publications.length,0);
  const kept=await h.service.keep(h.f.source.songId,first.id),published=kept.plan.publishedRevision;
  assert.equal(kept.candidate.phase,'saved');assert.equal(published.parentRevisionId,h.f.source.baseRevisionId);
  assert.equal(published.document.arrangement.clips[0].gainDb,-12);
  assert.equal(published.document.composition.events.find(event=>event.id==='verse-a:entry').midi,49);
  const insert=h.pool.queries.find(query=>query.q.startsWith('INSERT dbo.SongPlanPublications'));
  const sameTransaction=h.pool.queries.filter(query=>query.transactionId===insert.transactionId);
  assert(sameTransaction.some(query=>query.q.includes('FROM dbo.MusicReferenceSnapshots r')),'Real beforeWrite must query the source snapshots inside the append transaction.');
  assert(sameTransaction.some(query=>query.q.includes('FROM OPENJSON(@sources)')),'Real beforeWrite must check original source ownership and decoded identity.');
  assert(sameTransaction.some(query=>query.q.startsWith('WITH Clips AS')),'The writer must validate final arrangement assets.');
  assert.equal(insert.values.publication,firstTuple.publicationId);
  await assert.rejects(h.service.keep(h.f.source.songId,second.id),{code:'production_stage_stale'});
  assert.equal((await h.service.get(h.f.source.songId,second.id)).phase,'stale');
  assert.equal(await h.readPublication({songId:h.f.source.songId,publication:secondTuple}),null);
  assert.equal(h.pool.state.revisions.length,2);assert.equal(h.pool.state.publications.length,1);
  const repeated=await h.makeService().keep(h.f.source.songId,first.id);
  assert.equal(repeated.reused,true);assert.deepEqual(repeated.plan.publishedRevision,published);
  assert.equal(repeated.plan.currentRevision.id,published.id);
});

test('committed Keep with lost readback survives ordinary edit, exact Undo, reopen and publication recovery without another revision',async t=>{
  const h=await harness(t,{rootDependencies:true}),ready=await h.create('keep-edit-undo-recover');
  h.pool.failures.publicationReadbackAfterCommit=true;
  await assert.rejects(h.service.keep(h.f.source.songId,ready.id),{code:'song_publication_readback_pending'});
  const persisted=await h.physical.readVersioned(h.f.source.songId,ready.id),retained=persisted.value;
  assert.equal(retained.phase,'publication_pending');assert.equal(retained.publication.status,'reconciliation_required');
  await assert.rejects(h.service.get(h.f.source.songId,ready.id),/Injected publication readback outage after commit/);
  const accepted=h.readPlan().currentRevision;
  assert.equal(h.pool.state.revisions.length,2);assert.equal(h.pool.state.publications.length,1);
  assert.equal(accepted.document.production.application.kind,'production_staged_application');
  const originalBytes=h.pool.state.revisions.find(row=>row.PlanRevisionId===accepted.id).DocumentJson;
  h.pool.failures.publicationReadbackAfterCommit=false;
  const projected=await h.service.get(h.f.source.songId,ready.id);
  assert.equal(projected.phase,'saved');assert.equal(projected.publication.status,'saved');assert.equal(projected.publication.revisionId,accepted.id);
  assert.deepEqual(projected.candidate.document,accepted.document);
  assert.deepEqual(await h.physical.readVersioned(h.f.source.songId,ready.id),persisted,'Read-only exact-publication projection must not pretend the pending store state was updated.');
  const edited=structuredClone(accepted.document);edited.notes='Continue editing the kept source and score.';
  const saved=await h.save({baseRevisionId:accepted.id,document:edited,origin:'user_edit',summary:'Ordinary edit after Keep'});
  assert.equal(saved.status,201);const editRevision=saved.body.plan.currentRevision;
  assert.equal(editRevision.document.production,undefined);
  assert.deepEqual(editRevision.document.productionArchive,{schemaVersion:1,sourceRevisionId:accepted.id,
    productionHash:productionHash(accepted.document.production),applicationHash:productionHash(accepted.document.production.application)});
  assert.equal(editRevision.document.rootDependencies.contentBindings.productionHash,null);
  assert.equal(saved.body.plan.undoTarget.id,accepted.id);
  const archiveRead=h.pool.queries.find(query=>query.q.startsWith('SELECT pr.PlanRevisionId,pr.PlanId,pr.VersionNumber,pr.DocumentJson,p.SongId'));
  assert(archiveRead.transactionId);assert.equal(archiveRead.values.archiveRevision,accepted.id);
  assert(h.pool.queries.some(query=>query.transactionId===archiveRead.transactionId&&query.values.archiveReferences),'Archive validation must resolve original source snapshots.');
  // The ordinary route must not permit a caller-edited document under a real
  // historical revision ID. The failed restore cannot append a revision.
  const forged=structuredClone(accepted.document);forged.notes='Not the historical root';delete forged.production;
  forged.rootDependencies=buildSongRootDependencies({document:forged});
  await assert.rejects(h.save({baseRevisionId:editRevision.id,document:forged,origin:'restore',summary:'Forged Undo',restoreFromRevisionId:accepted.id}),{code:'restore_document_mismatch'});
  assert.equal(h.pool.state.revisions.length,3);
  assert.equal(h.pool.transactions.at(-1).rolledBack,true);
  const undo=await h.save({baseRevisionId:editRevision.id,document:saved.body.plan.undoTarget.document,
    origin:'restore',summary:'Undo ordinary edit',restoreFromRevisionId:saved.body.plan.undoTarget.id});
  assert.equal(undo.status,201);const restored=undo.body.plan.currentRevision;
  assert.notEqual(restored.id,accepted.id);assert.equal(restored.parentRevisionId,editRevision.id);
  assert.equal(restored.restoreFromRevisionId,accepted.id);assert.deepEqual(restored.document,accepted.document);
  assert.equal(h.pool.state.revisions.find(row=>row.PlanRevisionId===accepted.id).DocumentJson,originalBytes);
  const beforeRecoveryQueries=h.pool.queries.length;
  const recovered=await h.makeService().keep(h.f.source.songId,ready.id);
  assert.equal(recovered.reused,true);assert.equal(recovered.candidate.phase,'saved');
  assert.deepEqual(recovered.plan.publishedRevision,accepted);assert.equal(recovered.plan.currentRevision.id,restored.id);
  assert.equal(recovered.plan.publication.documentHash,songPlanDocumentHash(accepted.document));
  assert.equal(recovered.plan.publication.publicationId,h.publication(ready).publicationId);
  assert.equal(h.pool.state.revisions.length,4);assert.equal(h.pool.state.publications.length,1);
  assert(!h.pool.queries.slice(beforeRecoveryQueries).some(query=>query.q.startsWith('INSERT ')),'Exact recovery must not append or rebase.');
});

test('real stage beforeWrite rolls back Keep when reference evidence changes without a Song revision change',async t=>{
  const h=await harness(t),ready=await h.create('reference-race'),before=h.readPlan();
  h.pool.state.references[0].contentHash='a'.repeat(64);
  await assert.rejects(h.service.keep(h.f.source.songId,ready.id),{code:'production_stage_stale'});
  assert.deepEqual(h.readPlan(),before);assert.equal(h.pool.state.revisions.length,1);assert.equal(h.pool.state.publications.length,0);
  const transaction=h.pool.transactions.at(-1);assert.equal(transaction.rolledBack,true);
  const queries=h.pool.queries.filter(query=>query.transactionId===transaction.id);
  assert(queries.some(query=>query.q.includes('FROM dbo.MusicReferenceSnapshots r')));
  assert(!queries.some(query=>query.q.startsWith('INSERT ')));
});
