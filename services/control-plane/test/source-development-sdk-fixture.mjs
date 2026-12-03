// Real installed Azure SDK; only its HTTP transport is synthetic and offline.
import {BlockBlobClient,newPipeline,AnonymousCredential} from '@azure/storage-blob';
import {Readable} from 'node:stream';
import assert from 'node:assert/strict';
class Headers {
 constructor(values={}){this.values=new Map(Object.entries(values).map(([k,v])=>[k.toLowerCase(),String(v)]));}
 get(name){return this.values.get(name.toLowerCase());}
 set(name,value){this.values.set(name.toLowerCase(),String(value));}
 contains(name){return this.values.has(name.toLowerCase());}
 delete(name){this.values.delete(name.toLowerCase());}
 toJSON(){return Object.fromEntries(this.values);}
 toJson(){return this.toJSON();}
 [Symbol.iterator](){return this.values[Symbol.iterator]();}
}
async function bodyBytes(body){
 if(typeof body==='function')body=body();
 if(typeof body==='string'||Buffer.isBuffer(body)||body instanceof Uint8Array)return Buffer.from(body);
 const chunks=[];for await(const part of body)chunks.push(Buffer.from(part));return Buffer.concat(chunks);
}
export function sdkBlobFixture({downloadResponse}={}){
 const objects=new Map(),blocks=new Map(),requests=[],downloads=[];let loseCommitAck=false,active=0,maxActive=0;
 const httpClient={async sendRequest(request){
  active++;maxActive=Math.max(maxActive,active);
  try{
   const url=new URL(request.url);assert.equal(url.origin,'https://offline.invalid');
   if(request.method==='GET'){
    const name=decodeURIComponent(url.pathname.slice('/container/'.length)),bytes=objects.get(name),range=request.headers.get('x-ms-range')??request.headers.get('range');
    downloads.push({name,range:range??null});
    const values={etag:'"synthetic-etag"','x-ms-request-id':'synthetic-offline','x-ms-version':'2026-02-06','content-type':'application/octet-stream'};
    let status=200,selected=bytes,bodyAsText;
    if(bytes===undefined){status=404;values['x-ms-error-code']='BlobNotFound';}
    else if(range){
     const match=/^bytes=(\d+)-(\d*)$/.exec(range);assert.ok(match,'Actual SDK must serialize a valid byte range');const start=Number(match[1]),end=match[2]?Number(match[2]):bytes.length-1;
     if(start>=bytes.length){status=416;values['x-ms-error-code']='InvalidRange';values['content-range']=`bytes */${bytes.length}`;}
     else{status=206;selected=bytes.subarray(start,Math.min(end+1,bytes.length));values['content-range']=`bytes ${start}-${start+selected.length-1}/${bytes.length}`;}
    }
    if(status>=400){values['content-type']='application/xml';bodyAsText=`<Error><Code>${values['x-ms-error-code']}</Code><Message>Synthetic offline Blob error</Message></Error>`;values['content-length']=String(Buffer.byteLength(bodyAsText));return {request,status,headers:new Headers(values),bodyAsText};}
    values['content-length']=String(selected.length);const response={request,status,headers:new Headers(values),readableStreamBody:Readable.from(selected.length?[selected]:[])};return downloadResponse?downloadResponse(response,{name,range:range??null}):response;
   }
   assert.equal(request.method,'PUT');
   const name=decodeURIComponent(url.pathname.slice('/container/'.length)),comp=url.searchParams.get('comp'),bytes=await bodyBytes(request.body),condition=request.headers.get('if-none-match');
   requests.push({name,comp,condition,bytes:Buffer.from(bytes),blockId:url.searchParams.get('blockid')});
   let status=201,values={etag:'"synthetic-etag"','x-ms-request-id':'synthetic-offline','x-ms-version':'2026-02-06'},bodyAsText='';
   if(comp==='block'){
    const staged=blocks.get(name)??new Map();staged.set(url.searchParams.get('blockid'),Buffer.from(bytes));blocks.set(name,staged);
   }else{
    assert.equal(condition,'*','Create-only condition must reach the final atomic write');
    if(objects.has(name)){status=412;values['x-ms-error-code']='ConditionNotMet';values['content-type']='application/xml';bodyAsText='<Error><Code>ConditionNotMet</Code><Message>synthetic existing immutable blob</Message></Error>';}
    else{
     if(comp==='blocklist'){
      const ids=[...bytes.toString('utf8').matchAll(/<Latest>([^<]+)<\/Latest>/g)].map(x=>x[1]);assert.ok(ids.length);const staged=blocks.get(name);assert.ok(ids.every(id=>staged?.has(id)));objects.set(name,Buffer.concat(ids.map(id=>staged.get(id))));
     }else{assert.equal(comp,null);objects.set(name,Buffer.from(bytes));}
     if(loseCommitAck){loseCommitAck=false;throw Object.assign(new Error('Synthetic lost acknowledgment after complete atomic commit'),{code:'OFFLINE_ACK_LOST'});}
    }
   }
   return {request,status,headers:new Headers(values),bodyAsText};
  }finally{active--;}
 }};
 const pipeline=newPipeline(new AnonymousCredential(),{httpClient,retryOptions:{maxTries:1}});
 const container={getBlockBlobClient(name){
  const client=new BlockBlobClient('https://offline.invalid/container/'+name,pipeline);
  return {uploadData:client.uploadData.bind(client),download:client.download.bind(client)};
 }};
 return {container,objects,requests,downloads,get maxActive(){return maxActive;},loseNextCommitAcknowledgment(){loseCommitAck=true;}};
}

