import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, symlink, open, lstat, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { hashVerifiedFile, assertFileUnchanged, readBoundedLocalFile } from '../file-integrity.mjs';
const hash = value => createHash('sha256').update(value).digest('hex');
async function fixture(fn) { const dir = await mkdtemp(join(tmpdir(),'renderer-integrity-')); try { await fn(dir); } finally { await rm(dir,{recursive:true,force:true}); } }
test('streaming file hash uses bounded buffers and verifies exact unchanged regular file',()=>fixture(async dir=>{
  const path=join(dir,'model.gguf'),bytes=Buffer.alloc(512*1024+7,91);await writeFile(path,bytes);let largest=0;
  const record=await hashVerifiedFile(path,hash(bytes),{openImpl:async(...args)=>{const h=await open(...args);return {stat:(...a)=>h.stat(...a),close:()=>h.close(),read:(buffer,...a)=>{largest=Math.max(largest,buffer.length);return h.read(buffer,...a);}};}});
  assert.equal(record.bytes,bytes.length);assert.equal(record.sha256,hash(bytes));assert.ok(largest<=128*1024);await assertFileUnchanged(record);
}));
test('missing, wrong hash, empty, directory and symlink files fail closed without download',()=>fixture(async dir=>{
  const path=join(dir,'model.gguf');await writeFile(path,'model');await symlink(path,join(dir,'link'));
  for(const target of [join(dir,'missing'),dir,join(dir,'link')])await assert.rejects(hashVerifiedFile(target,hash('model')));
  await assert.rejects(hashVerifiedFile(path,hash('other')),{code:'RENDERER_FILE_HASH'});await writeFile(path,'');await assert.rejects(hashVerifiedFile(path,hash('')));
}));
test('file change during hash or after verification is rejected, including same-size replacement',()=>fixture(async dir=>{
  const path=join(dir,'model.gguf');await writeFile(path,'abcdefgh');let read=false;
  await assert.rejects(hashVerifiedFile(path,hash('abcdefgh'),{openImpl:async(...args)=>{const h=await open(...args);return {stat:(...a)=>h.stat(...a),close:()=>h.close(),read:async(...a)=>{const r=await h.read(...a);if(!read){read=true;await writeFile(path,'ijklmnop');}return r;}};}}),{code:'RENDERER_FILE_CHANGED'});
  await writeFile(path,'abcdefgh');const record=await hashVerifiedFile(path,hash('abcdefgh'));const replacement=join(dir,'replacement');await writeFile(replacement,'abcdefgh');await rename(replacement,path);await assert.rejects(assertFileUnchanged(record),{code:'RENDERER_FILE_CHANGED'});
}));
test('stalled file read yields to abort and attempts close without extending deadline',async()=>{
  const control=new AbortController(),reason=Object.assign(Error('deadline'),{code:'RENDERER_DEADLINE'});let closed=false;
  const stat={dev:1n,ino:2n,size:8n,mtimeNs:4n,ctimeNs:5n,isFile:()=>true};
  const op=hashVerifiedFile('/fixture/model.gguf',hash('abcdefgh'),{signal:control.signal,openImpl:async()=>({stat:async()=>stat,read:()=>new Promise(()=>{}),close:async()=>{closed=true;}}),lstatImpl:async()=>stat});
  await new Promise(r=>setTimeout(r,5));control.abort(reason);await assert.rejects(op,{code:'RENDERER_DEADLINE'});assert.equal(closed,true);
});
test('stalled open cannot defeat abort and later open result is closed',async()=>{
  const control=new AbortController();let resolve,closed=false;const op=hashVerifiedFile('/fixture/model.gguf',hash('a'),{signal:control.signal,openImpl:()=>new Promise(r=>resolve=r)});control.abort();await assert.rejects(op);resolve({close:async()=>{closed=true;}});await new Promise(r=>setImmediate(r));assert.equal(closed,true);
});

test('proc-style bounded reads handle zero stat size and reject max+1',()=>fixture(async dir=>{
  const path=join(dir,'mountinfo');await writeFile(path,'abc');assert.equal((await readBoundedLocalFile(path,3)).toString(),'abc');await assert.rejects(readBoundedLocalFile(path,2),{code:'RENDERER_FILE_LIMIT'});
}));
