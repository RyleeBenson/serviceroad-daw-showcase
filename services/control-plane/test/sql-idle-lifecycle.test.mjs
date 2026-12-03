import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

test('SQL pool drains after safe idle, never during an active transaction, and retries a paused-SQL connect failure',{timeout:15000},async()=>{
 const directory=await mkdtemp(join(tmpdir(),'sr-sql-lifecycle-'));
 try{
  const replacements={
   'config.mjs':`export const config={sqlServer:'unit',sqlDatabase:'unit',sqlPort:1433,sqlPoolIdleMs:25};export function requireSqlConfig(){}`,
   'azure-credential.mjs':`export function azureCredential(){return {async getToken(){globalThis.tokenCalls=(globalThis.tokenCalls||0)+1;return {token:'unit',expiresOnTimestamp:Date.now()+globalThis.tokenLifetime};}};}`,
   'mssql':`export default {ConnectionPool:class {constructor(){this.closed=false;(globalThis.pools||=[]).push(this);}on(){}async connect(){globalThis.connectCalls=(globalThis.connectCalls||0)+1;if(globalThis.connectCalls===1)throw new Error('SQL paused');this.connected=true;}async close(){if(globalThis.activeTransactions)throw new Error('closed active transaction');this.closed=true;this.connected=false;}}};`
  };
  await writeFile(join(directory,'loader.mjs'),`const r=${JSON.stringify(replacements)};export async function resolve(s,c,n){const key=s.split('/').at(-1);if(r[key])return {url:'data:text/javascript,'+encodeURIComponent(r[key]),shortCircuit:true};return n(s,c);}`);
  const sqlUrl=new URL('../src/sql.mjs',import.meta.url).href;
  const script=`
   import assert from 'node:assert/strict';import {register} from 'node:module';register(${JSON.stringify(pathToFileURL(join(directory,'loader.mjs')).href)});
   globalThis.tokenLifetime=3600000;globalThis.activeTransactions=0;
   const {withDb}=await import(${JSON.stringify(sqlUrl)});const sleep=ms=>new Promise(r=>setTimeout(r,ms));
   await assert.rejects(withDb(async()=>{}),/SQL paused/);
   let transactionPool;let finish;
   const transaction=withDb(async pool=>{transactionPool=pool;activeTransactions++;await new Promise(r=>{finish=r;});assert.equal(pool.closed,false);activeTransactions--;});
   while(!finish)await sleep(1);
   await sleep(70);assert.equal(transactionPool.closed,false);
   await withDb(async pool=>{assert.equal(pool,transactionPool);assert.equal(pool.closed,false);});
   await sleep(50);assert.equal(transactionPool.closed,false);finish();await transaction;
   await sleep(60);assert.equal(transactionPool.closed,true);
   // Short-lived tokens force the refresh path while another operation is active.
   tokenLifetime=1000;let release;const held=withDb(async pool=>{transactionPool=pool;activeTransactions++;await new Promise(r=>release=r);assert.equal(pool.closed,false);activeTransactions--;});
   while(!release)await sleep(1);
   await withDb(async pool=>{assert.equal(pool,transactionPool);await sleep(40);assert.equal(pool.closed,false);});
   assert.equal(transactionPool.closed,false);release();await held;await sleep(20);assert.equal(transactionPool.closed,true);
   await withDb(async pool=>assert.equal(pool.closed,false));assert.ok(tokenCalls>=4);console.log('safe idle and refresh passed');
  `;
  const result=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:10000});
  assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/safe idle and refresh passed/);
 }finally{await rm(directory,{recursive:true,force:true});}
});
