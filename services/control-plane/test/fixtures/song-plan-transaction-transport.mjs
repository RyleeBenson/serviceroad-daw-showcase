import assert from 'node:assert/strict';
import {sha256Hex,stableJson,stableUuid} from '../../src/domain.mjs';

// Explicit snapshots of whitespace-normalized SQL from the named repositories.
// These pins cover the entire projection, joins, filters and locking clauses;
// they are deliberately not regenerated from source at test runtime. A query
// change needs review of both its shape and the modeled behavior below. This
// finite allowlist is not a SQL parser or a substitute for executing T-SQL.
const queryContracts=new Map([
  ['76f7aedac713cde0f654f78bac695591f82b75a885f83123dae8181a32ebae16',{name:'song-plan:plan_read',selectors:['song']}],
  ['c0fa26ee8d182ecba1486db86f615747182d0c9a6179dfee55f8052689fd1f08',{name:'song-plan:plan_locked',selectors:['song'],transaction:true}],
  ['c37e4781af9071ec368414f901adb685bc8a9aac8ba9754edc9a1ccad4975b75',{name:'song-plan:publication_read',selectors:['song','publication']}],
  ['76a331b0d3631ec1dd94f4b8919bbc90f9981ef999e42f91131228d23bacecc8',{name:'song-plan:publication_locked',selectors:['publication'],transaction:true}],
  ['4a1a16ba6bc884ee454f12f0f8468cd194d152543cf899654442c82365ea47cd',{name:'song-plan:archive_read',selectors:['song','plan','archiveRevision','currentVersion'],transaction:true}],
  ['7d7c277e784ba14c261ff5a1db14207daa28fe5ed2c4b8ae5f0193180d141433',{name:'song-plan:reference_archived',selectors:['song','archiveReferences'],jsonArrays:['archiveReferences'],transaction:true}],
  ['7794d0eff3e8650b1568e17ce47d42276bdca5e34c265a8a81331f1870c401f3',{name:'song-plan:arrangement_assets',selectors:['song','clips'],jsonArrays:['clips'],transaction:true}],
  ['717fdd74af5c932ac78a6af3e2f86800c363f4529a2a9de808b8c704a1a2e386',{name:'song-plan:revision_insert',selectors:['plan','revision','parent','version','schemaVersion','document','origin','now'],transaction:true}],
  ['631fabd2c52ab9e8f391da778c38e01a5b2dadae91bc0e61d4cd30e1648d2845',{name:'song-plan:plan_update',selectors:['plan','revision','now'],transaction:true}],
  ['4213208e623459e84d60ba98d092c2301beeff269482a494454a1ede40810fde',{name:'song-plan:restore_read',selectors:['plan','revision','beforeVersion'],transaction:true}],
  ['a0027525a29b07c0c9c9cf3a00a2a192529740812b3497f7129119d7960dd815',{name:'song-plan:publication_insert',selectors:['song','plan','publication','operation','base','candidate','purpose','revision','documentHash','now'],transaction:true}],
  ['456a151086ea115a3f3ef44f5f64bf27439694e980882290cb2f425f8c9c8eeb',{name:'stage:admission',selectors:['song'],transaction:true}],
  ['9143390ea1f360d5f4bc791f8a45713d72475a4036ad794a16be824491d72d21',{name:'stage/producer:reference_current',selectors:['song'],transaction:true}],
  ['31b212e3fb4476d8683ef2a764905b1326fef7e6da7588aa886e26749f16a4e8',{name:'production-source:assets',selectors:['song','sources'],jsonArrays:['sources'],transaction:true}]
]);

function assertQueryContract(q,values,transaction){
  const contract=queryContracts.get(sha256Hex(q));
  assert(contract,`Unsupported SQL shape in transaction transport: ${q}`);
  assert(values&&typeof values==='object'&&!Array.isArray(values),'Query bindings must be an object.');
  for(const [,name] of q.matchAll(/@([A-Za-z]\w*)/g))assert(Object.hasOwn(values,name),`Missing bound @${name} for ${contract.name}.`);
  for(const name of contract.selectors){
    const value=values[name];
    assert(value!==null&&value!==undefined&&value!=='',`Invalid selector @${name} for ${contract.name}.`);
  }
  for(const name of contract.jsonArrays??[]){
    assert.equal(typeof values[name],'string',`Invalid JSON selector @${name}.`);
    assert(Array.isArray(JSON.parse(values[name])),`Invalid JSON array selector @${name}.`);
  }
  if(contract.name==='song-plan:reference_archived'){
    const ids=JSON.parse(values.archiveReferences);
    assert(ids.length>0&&ids.every(id=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)),'Invalid archive reference IDs.');
  }
  if(contract.transaction)assert(transaction,`${contract.name} requires the writer transaction.`);
}

/** Offline SQL transport for integration tests of the actual revision writer.
 * It models one Song's rows, serialized transaction snapshots, commit/rollback
 * and a readback outage. It does not execute T-SQL or qualify SQL locking,
 * constraints, Blob durability, authentication, or deployed infrastructure.
 * Exact query-shape snapshots and bound selectors fail closed rather than
 * treating an arbitrary matching table name as a valid repository query. */
export function createSongPlanTransactionTransport(source) {
  const songId=source.songId,planId=stableUuid(`stage-transaction-plan:${songId}`);
  const first={PlanId:planId,PlanRevisionId:source.baseRevisionId,VersionNumber:1,ParentRevisionId:null,
    SchemaVersion:source.document.schemaVersion,DocumentJson:stableJson(source.document),Origin:'future_ai_proposal',
    Summary:'Reviewed mixed production proposal',RestoreFromRevisionId:null,CreatedAt:new Date('2026-10-07T20:36:29Z')};
  const references=structuredClone(source.references);
  const assets=references.filter(reference=>reference.assetId).map(reference=>({
    AssetId:reference.assetId,AssetSha256:reference.sha256,ByteCount:reference.byteCount??null,
    ContentType:'audio/wav',IsLinked:true,DecodedSampleRateHz:reference.sampleRateHz,
    DecodedSampleCount:Number(reference.endSample),SongAudioRole:'reference'
  }));
  const pool={state:{current:first.PlanRevisionId,revisions:[first],publications:[],references,assets},
    queries:[],transactions:[],failures:{},tail:Promise.resolve(),request(){return new Request(this);},
    query(q,values){return query(this.state,q,values,null);}};
  function revision(row){return {id:row.PlanRevisionId,songPlanId:row.PlanId,revisionNumber:row.VersionNumber,
    parentRevisionId:row.ParentRevisionId,schemaVersion:row.SchemaVersion,document:JSON.parse(row.DocumentJson),
    origin:row.Origin,summary:row.Summary,restoreFromRevisionId:row.RestoreFromRevisionId,createdAt:row.CreatedAt};}
  function readPlan(){
    const current=pool.state.revisions.find(row=>row.PlanRevisionId===pool.state.current);
    const undo=pool.state.revisions.find(row=>row.PlanRevisionId===current.ParentRevisionId);
    return structuredClone({songId,songPlanId:planId,createdAt:first.CreatedAt,updatedAt:current.CreatedAt,
      currentRevision:revision(current),...(undo?{undoTarget:revision(undo)}:{})});
  }
  function planRow(state){
    const current=state.revisions.find(row=>row.PlanRevisionId===state.current);
    const undo=state.revisions.find(row=>row.PlanRevisionId===current.ParentRevisionId);
    return {...current,SongId:songId,PlanCreatedAt:first.CreatedAt,PlanUpdatedAt:current.CreatedAt,
      ...(undo?{UndoRevisionId:undo.PlanRevisionId,UndoVersionNumber:undo.VersionNumber,
        UndoParentRevisionId:undo.ParentRevisionId,UndoSchemaVersion:undo.SchemaVersion,
        UndoDocumentJson:undo.DocumentJson,UndoOrigin:undo.Origin,UndoSummary:undo.Summary,
        UndoRestoreFromRevisionId:undo.RestoreFromRevisionId,UndoCreatedAt:undo.CreatedAt}:{})};
  }
  const snapshotRows=items=>items.map(reference=>{const {id,contentHash,createdAt,...snapshot}=reference;
    return {ReferenceId:id,ContentHash:contentHash,SnapshotJson:stableJson(snapshot),CreatedAt:createdAt??first.CreatedAt};});
  async function query(state,text,values,transaction){
    const q=text.replace(/\s+/g,' ').trim(),v=values;
    pool.queries.push({q,values:structuredClone(v),transactionId:transaction?.id??null});
    assertQueryContract(q,v,transaction);
    if(v.song!==undefined)assert.equal(v.song,songId,'The transport must not resolve a foreign Song.');
    if(q.includes('FROM dbo.SongPlanPublications pub')){
      if(!transaction&&pool.failures.publicationReadbackAfterCommit&&state.publications.length)throw new Error('Injected publication readback outage after commit');
      const pub=state.publications.find(row=>row.PublicationId===v.publication);
      const saved=pub&&state.revisions.find(row=>row.PlanRevisionId===pub.PlanRevisionId&&row.PlanId===pub.PlanId);
      return {recordset:pub?[{...saved,...pub,SchemaVersion:saved?.SchemaVersion}]:[]};
    }
    if(q.startsWith('SELECT pr.PlanRevisionId,pr.PlanId,pr.VersionNumber,pr.DocumentJson,p.SongId')){
      const restored=v.restoreRevision&&state.revisions.find(row=>row.PlanId===v.plan&&row.PlanRevisionId===v.restoreRevision);
      return {recordset:state.revisions.filter(row=>row.PlanId===v.plan&&row.PlanRevisionId===v.archiveRevision
        &&row.VersionNumber<=v.currentVersion&&(!v.restoreRevision||restored&&row.VersionNumber<restored.VersionNumber)).map(row=>({...row,SongId:songId}))};
    }
    if(q.startsWith('SELECT PlanRevisionId,DocumentJson FROM dbo.PlanRevisions'))return {recordset:state.revisions.filter(row=>row.PlanId===v.plan&&row.PlanRevisionId===v.revision&&row.VersionNumber<v.beforeVersion)};
    if(q.startsWith('SELECT p.CurrentRevisionId,r.DocumentJson'))return {recordset:[{CurrentRevisionId:state.current,DocumentJson:planRow(state).DocumentJson}]};
    if(q.includes('FROM dbo.SongPlans p'))return {recordset:[planRow(state)]};
    if(q.includes('FROM dbo.MusicReferenceSnapshots r')){
      const selected=v.archiveReferences?new Set(JSON.parse(v.archiveReferences)):null;
      return {recordset:snapshotRows(state.references.filter(reference=>!selected||selected.has(reference.id)))};
    }
    if(q.includes('FROM OPENJSON(@sources)'))return {recordset:JSON.parse(v.sources).map(claim=>({
      ReferenceId:claim.referenceId,...state.assets.find(asset=>asset.AssetId===claim.assetId)
    }))};
    if(q.startsWith('WITH Clips AS'))return {recordset:JSON.parse(v.clips).map(clip=>{
      // This fixture models plain original clips only. Do not fabricate success
      // for Take, region, preview, or performance provenance we did not seed.
      for(const key of ['takeId','audioRegionId','flipCandidateId','previewCandidateId','performanceJobId'])assert(!clip.source[key]);
      return {sourceAssetId:clip.source.assetId,sourceSha256:clip.source.sha256,
        sourceSampleRateHz:clip.source.sampleRateHz,startSample:clip.source.startSample,endSample:clip.source.endSample,
        trackKind:clip.trackKind,...state.assets.find(asset=>asset.AssetId===clip.source.assetId),
        TakeReferenceValid:true,AudioRegionReferenceValid:true,FlipCandidateReferenceValid:true,
        PreviewCandidateReferenceValid:true,PerformanceReferenceValid:true};
    })};
    assert(transaction,'Mutating SQL requires the writer transaction.');
    if(q.startsWith('INSERT dbo.PlanRevisions')){
      assert.equal(v.plan,planId);assert.equal(v.parent,state.current);
      assert(!state.revisions.some(row=>row.PlanRevisionId===v.revision||row.VersionNumber===v.version));
      state.revisions.push({PlanId:v.plan,PlanRevisionId:v.revision,VersionNumber:v.version,ParentRevisionId:v.parent,
        SchemaVersion:v.schemaVersion,DocumentJson:v.document,Origin:v.origin,Summary:v.summary,
        RestoreFromRevisionId:v.restore??null,CreatedAt:v.now});
    }else if(q.startsWith('UPDATE dbo.SongPlans')){
      assert.equal(v.plan,planId);assert(state.revisions.some(row=>row.PlanRevisionId===v.revision));state.current=v.revision;
    }else if(q.startsWith('INSERT dbo.SongPlanPublications')){
      assert.equal(v.plan,planId);assert.equal(typeof v.publication,'string');
      assert(!state.publications.some(row=>row.PublicationId===v.publication));
      state.publications.push({PublicationId:v.publication,PublicationSchemaVersion:1,SongId:v.song,PlanId:v.plan,
        OperationId:v.operation,BaseRevisionId:v.base,CandidateManifestHash:v.candidate,Purpose:v.purpose,
        PlanRevisionId:v.revision,DocumentHash:v.documentHash,PublishedAt:v.now});
    }else throw new Error(`Unexpected transaction transport query: ${q}`);
    return {recordset:[]};
  }
  class Request{
    constructor(connection){this.connection=connection;this.values={};}
    input(name,_type,value){this.values[name]=value??null;return this;}
    query(q){return this.connection.query(q,this.values);}
  }
  class Transaction{
    constructor(connection){this.pool=connection;this.id=pool.transactions.length+1;pool.transactions.push(this);}
    async begin(level){
      assert.equal(level,'serializable');const prior=pool.tail;
      pool.tail=new Promise(resolve=>{this.release=resolve;});await prior;this.state=structuredClone(pool.state);
    }
    query(q,values){assert(!this.committed&&!this.rolledBack);return query(this.state,q,values,this);}
    async commit(){pool.state=this.state;this.committed=true;this.release();}
    async rollback(){if(!this.committed&&!this.rolledBack){this.rolledBack=true;this.release();}}
  }
  const Sql={Request,Transaction,ISOLATION_LEVEL:{SERIALIZABLE:'serializable'},UniqueIdentifier:'uuid',Int:'int',
    SmallInt:'smallint',MAX:-1,NVarChar:()=>'',VarChar:()=>'',DateTime2:()=>''};
  return {pool,readPlan,dependencies:{Sql,database:fn=>fn(pool)}};
}
