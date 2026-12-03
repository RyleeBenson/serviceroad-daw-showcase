import { sdHash,sdSameUuid,sdRequire } from './source-development-runtime.mjs';
import { createSourceDevelopmentTransferStore } from './source-development-transport.mjs';
const prefix='source-development-jobs/v1/observations/',uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,digest=/^[a-f0-9]{64}$/;
let production;
export function sourceDevelopmentObservationPath(jobId){sdRequire(sdSameUuid(jobId,jobId)&&uuid.test(jobId),'Invalid source-development observation job.');return prefix+jobId+'.json';}
export function validateSourceDevelopmentObservation(value){
 const {sha256,...body}=value??{};
 sdRequire(body.version==='source-development-observation-v1'&&sha256===sdHash(body)&&['songId','parentActionId','childActionId','jobId','attemptId'].every(key=>sdSameUuid(body[key],body[key]))&&typeof body.stepId==='string'&&body.stepId.length>0&&body.stepId.length<=128&&['nativeWireSha256','sourceUseDispatchSha256','parentImmutableSha256'].every(key=>digest.test(body[key]??'')),'Invalid durable source-development observation index.');
 sdRequire(Object.keys(body).sort().join(',')===['version','songId','parentActionId','childActionId','stepId','jobId','attemptId','nativeWireSha256','sourceUseDispatchSha256','parentImmutableSha256'].sort().join(','),'Unexpected source-development observation authority.');return value;
}
export async function retainSourceDevelopmentObservation({record,step,binding},store){
 const body={version:'source-development-observation-v1',songId:record.songId,parentActionId:record.id,childActionId:record.steps[step.id].action.id,stepId:step.id,jobId:binding.jobId,attemptId:binding.attemptId,nativeWireSha256:binding.nativeRequestSha256,sourceUseDispatchSha256:binding.sourceUseDispatchSha256,parentImmutableSha256:record.immutableSha256};
 const value=validateSourceDevelopmentObservation({...body,sha256:sdHash(body)}),bytes=Buffer.from(JSON.stringify(value)),name=sourceDevelopmentObservationPath(binding.jobId);
 await store.create(name,bytes);const retained=await store.read(name,16384);sdRequire(retained?.equals(bytes),'Source-development observation index was not durably read back.');return value;
}
async function configuredIndexStore(){
 if(production)return production;
 // Empty discovery must work when the new runtime/dispatch lane is disabled.
 // This initializes only the same existing private Blob identity and account.
 const [{config,requireBlobConfig},{azureCredential},{BlobServiceClient}]=await Promise.all([import('./config.mjs'),import('./azure-credential.mjs'),import('@azure/storage-blob')]);requireBlobConfig();
 production=createSourceDevelopmentTransferStore(new BlobServiceClient(`https://${config.storageAccount}.blob.core.windows.net`,azureCredential(),{retryOptions:{maxTries:1}}).getContainerClient(config.storageContainer));return production;
}
/** Bounded read-only supervisor discovery. No runtime loading, reserve, launch,
 * settlement or parent writes. Exact saved parent authority is checked again by
 * the cleanup worker; an index is discovery, never authorization. */
export async function listSourceDevelopmentObservations({cursor=null,limit=16}={},options={}){
 sdRequire(Number.isInteger(limit)&&limit>=1&&limit<=16&&(cursor===null||typeof cursor==='string'&&cursor.length<=8192),'Invalid source-development observation page.');
 const store=options.sourceDevelopmentObservationStore??options.sourceDevelopmentPorts?.store??await configuredIndexStore();
 const page=await store.listObservations({cursor,limit});sdRequire(Array.isArray(page.names)&&page.names.length<=limit,'Incomplete source-development observation page.');
 const items=[];for(const name of page.names){sdRequire(name.startsWith(prefix)&&name===sourceDevelopmentObservationPath(name.slice(prefix.length,-5)),'Observation listing escaped its exact namespace.');const bytes=await store.read(name,16384);sdRequire(bytes,'Listed source-development observation disappeared.');const item=validateSourceDevelopmentObservation(JSON.parse(bytes));sdRequire(name===sourceDevelopmentObservationPath(item.jobId),'Observation index job identity changed.');items.push(item);}
 sdRequire(page.nextCursor===null||typeof page.nextCursor==='string'&&page.nextCursor.length<=8192,'Invalid source-development continuation cursor.');return{items,nextCursor:page.nextCursor};
}
