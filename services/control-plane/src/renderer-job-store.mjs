/** CPU controller store: same existing exchange namespace, renderer-only bounds. */
import {createRequire} from 'node:module';
import {JSON_LIMIT,RAW_LIMIT,UUID,fail} from './renderer-job-protocol.mjs';
import {ADMISSION_NAME,RENDERER_ADMISSION_NAME} from './renderer-job-transport.mjs';
const ADMISSIONS=new Set([ADMISSION_NAME,RENDERER_ADMISSION_NAME]);
const require=createRequire(import.meta.url);
const missing=e=>e?.statusCode===404&&e?.code==='BlobNotFound';
const duplicate=e=>e?.statusCode===412&&e?.code==='ConditionNotMet'||e?.statusCode===409&&e?.code==='BlobAlreadyExists';
function limitFor(name,write=false){
  if(ADMISSIONS.has(name))return JSON_LIMIT;
  const p=typeof name==='string'?name.split('/'):[];
  if(p.length!==4||!['transcription-dispatch','transcription-job-evidence'].includes(p[0])||!UUID.test(p[1])||!UUID.test(p[2]))fail('Renderer exchange path forbidden.');
  const dispatch=new Set(['manifest.json','dispatch_armed.json','dispatch_ack.json','cancel_requested.json','start_suppressed.json','execution_recovered.json','terminal_observed.json','slot_reconciled.json','stop_armed.json','stop_ack.json']);
  if(p[0]==='transcription-dispatch'){if(!dispatch.has(p[3]))fail('Renderer dispatch leaf forbidden.');return JSON_LIMIT;}
  if(!/^(?:worker_started|raw_response|terminal|runtime_[a-f0-9]{64})\.json$/.test(p[3])||write)fail('CPU renderer adapter cannot write worker evidence.');
  return p[3]==='raw_response.json'?RAW_LIMIT:JSON_LIMIT;
}
export function createRendererJobStore({credential,containerClient,storageAccount='<storage-account>',storageContainer='service-road-assets',timeoutMs=15000,dependencies={}}={}) {
  if(storageAccount!=='<storage-account>'||storageContainer!=='service-road-assets'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)fail('Renderer store configuration invalid.');
  let client=containerClient;
  const blob=name=>{if(!client){if(!credential)fail('Existing CPU managed identity required.');const {BlobServiceClient}=dependencies.blob??require('@azure/storage-blob');client=new BlobServiceClient(`https://${storageAccount}.blob.core.windows.net`,credential,{retryOptions:{maxTries:1,tryTimeoutInMs:timeoutMs}}).getContainerClient(storageContainer);}return client.getBlockBlobClient(name);};
  async function bounded(operation){const abort=new AbortController();let timer;try{return await Promise.race([operation(abort.signal),new Promise((_,reject)=>{timer=setTimeout(()=>{abort.abort();reject(Error('Renderer storage outcome uncertain.'));},timeoutMs);})]);}finally{clearTimeout(timer);}}
  async function readVersioned(name,{maxBytes=limitFor(name)}={}){const max=limitFor(name);if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>max)fail('Renderer read byte bound invalid.');return bounded(async abortSignal=>{
    let r;try{r=await blob(name).download(0,maxBytes+1,{abortSignal,maxRetryRequests:0});}catch(e){if(missing(e))return null;throw e;}
    const stream=r.readableStreamBody;const abort=()=>stream?.destroy?.(Error('aborted'));abortSignal.addEventListener('abort',abort,{once:true});
    try{if(!stream?.[Symbol.asyncIterator]||typeof r.etag!=='string'||!Number.isSafeInteger(r.contentLength)||r.contentLength<1||r.contentLength>maxBytes)fail('Renderer Blob read incomplete.');
      if(r.contentRange!==undefined){const m=/^bytes 0-(\d+)\/(\d+)$/.exec(r.contentRange);if(!m||Number(m[1])+1!==Number(m[2])||Number(m[2])!==r.contentLength)fail('Renderer Blob range truncated.');}
      let n=0;const chunks=[];for await(const c of stream){abortSignal.throwIfAborted();n+=c.length;if(n>maxBytes)fail('Renderer Blob exceeds bound.');chunks.push(Buffer.from(c));}if(n!==r.contentLength)fail('Renderer Blob length mismatch.');return {bytes:Buffer.concat(chunks,n),etag:r.etag};
    }finally{abortSignal.removeEventListener('abort',abort);stream?.destroy?.();}});}
  async function create(name,bytes,contentType='application/json'){if(ADMISSIONS.has(name))fail('Admission requires CAS.');const limit=limitFor(name,true);if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>limit||contentType!=='application/json')fail('Renderer create bounds invalid.');
    try{await bounded(abortSignal=>blob(name).upload(bytes,bytes.length,{abortSignal,conditions:{ifNoneMatch:'*'},blobHTTPHeaders:{blobContentType:contentType}}));return {created:true};}catch(e){if(!duplicate(e))throw e;}
    const old=await readVersioned(name);if(!old?.bytes.equals(bytes))fail('Renderer immutable dispatch conflict.');return {created:false};}
  async function compareAndSwap(name,etag,bytes){if(!ADMISSIONS.has(name)||!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>JSON_LIMIT||etag!==null&&typeof etag!=='string')fail('Renderer CAS escaped shared admission.');
    try{const result=await bounded(abortSignal=>blob(name).upload(bytes,bytes.length,{abortSignal,conditions:etag===null?{ifNoneMatch:'*'}:{ifMatch:etag},blobHTTPHeaders:{blobContentType:'application/json'}}));return {swapped:true,etag:result.etag};}catch(e){if(duplicate(e))return {swapped:false};throw e;}}
  return Object.freeze({read:async(name,options)=>(await readVersioned(name,options))?.bytes??null,readVersioned,create,compareAndSwap});
}
