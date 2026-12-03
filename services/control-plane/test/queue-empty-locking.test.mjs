import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

test('real claim query cannot report empty by skipping an unresolved enqueue row lock',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'sr-empty-locking-'));
 try{
  // SQL seam models documented READPAST semantics; this is a query contract
  // regression, not an actual SQL concurrency or lock-manager acceptance test.
  const sql=`
   export const sql={ISOLATION_LEVEL:{READ_COMMITTED:1},NVarChar:()=>1,UniqueIdentifier:1,DateTime2:()=>1,
    Transaction:class{async begin(){}async commit(){globalThis.committed=true;}async rollback(){}},
    Request:class{input(){return this;}async query(statement){
      if(statement.includes('FROM dbo.WorkerLeases'))return{recordset:[{found:1}]};
      if(statement.includes('WITH next_job')){
        const code=statement.replace(/--[^\\n]*/g,'');
        if(/READPAST/.test(code))return{recordset:[]};
        if(!/UPDLOCK,ROWLOCK,READCOMMITTEDLOCK/.test(code))throw Error('lost locking contract');
        await new Promise(resolve=>globalThis.releaseEnqueueLock=resolve);return{recordset:[]};
      }throw Error('Unexpected query');
    }}};
   export const withDb=fn=>fn({},sql);export const timedQuery=()=>{};
  `;
  await writeFile(join(directory,'loader.mjs'),`const source=${JSON.stringify(sql)};export async function resolve(s,c,n){if(s.endsWith('/sql.mjs'))return{url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true};return n(s,c);}`);
  const source=`import assert from 'node:assert/strict';import{register}from'node:module';register(${JSON.stringify(pathToFileURL(join(directory,'loader.mjs')).href)});const{claimNextJob}=await import(${JSON.stringify(new URL('../src/repository.mjs',import.meta.url).href)});const sleep=ms=>new Promise(r=>setTimeout(r,ms));const result=claimNextJob({workerId:'one',leaseToken:'one'});assert.equal(await Promise.race([result.then(()=>true),sleep(35).then(()=>false)]),false);assert.equal(globalThis.committed,undefined);releaseEnqueueLock();assert.equal(await result,null);assert.equal(committed,true);console.log('locked enqueue was not skipped');`;
  const result=spawnSync(process.execPath,['--input-type=module','-e',source],{env:{...process.env,NODE_ENV:'test',CONTROL_RUNTIME_MODE:'development',CONTROL_PROVIDER_DISPATCH_ENABLED:'true'},encoding:'utf8',timeout:5000});
  assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/locked enqueue was not skipped/);
 }finally{await rm(directory,{recursive:true,force:true});}
});
