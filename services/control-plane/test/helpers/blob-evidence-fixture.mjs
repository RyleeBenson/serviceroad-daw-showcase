import {Readable} from 'node:stream';

// A contract double, not evidence of deployed Azure permissions or retention.
export function blobEvidenceFixture(){
  const blobs=new Map(),calls={put:[],download:[]};
  const blobStore={
    async putBuffer(name,bytes,contentType){
      calls.put.push({name,contentType});
      if(blobs.has(name))throw Object.assign(new Error('Immutable object exists'),{statusCode:412,code:'ConditionNotMet'});
      blobs.set(name,Buffer.from(bytes));return{name};
    },
    async downloadBlob(name,offset,count){
      calls.download.push({name,offset,count});
      const bytes=blobs.get(name);
      if(!bytes)throw Object.assign(new Error('No receipt'),{statusCode:404,code:'BlobNotFound'});
      const body=bytes.subarray(offset,offset+count);
      return {contentLength:body.length,contentRange:`bytes ${offset}-${offset+body.length-1}/${bytes.length}`,readableStreamBody:Readable.from([body])};
    }
  };
  return {blobs,calls,blobStore};
}
