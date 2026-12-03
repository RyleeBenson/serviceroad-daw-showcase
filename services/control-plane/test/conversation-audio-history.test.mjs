import test from 'node:test';
import assert from 'node:assert/strict';
import {historyFixture,historyId} from './conversation-audio-history-fixture.mjs';

test('complete history pages observe one authentic action at a time and preserve all 21 actions and pending requests',async()=>{
  const f=historyFixture(),expected=(await f.call()).body;f.reads.length=0;
  const pages=[];let cursor;
  do{const page=(await f.call({page:'1',...(cursor?{cursor}:{})})).body;pages.push(page);assert.equal(f.reads.length,pages.length);assert.equal(page.actions.length,1);assert.equal(page.page.offset,pages.length-1);assert.equal(page.page.total,21);assert.deepEqual(page.pendingRequests,expected.pendingRequests);assert.deepEqual(page.page.actionIds,expected.actions.map(a=>a.id));cursor=page.page.nextCursor;}while(cursor);
  assert.deepEqual(pages.flatMap(p=>p.actions),expected.actions);assert.equal(pages.at(-1).page.complete,true);assert.equal(pages[0].page.complete,false);assert.deepEqual(f.writes,[]);
});

test('a slow action does not start another action or return a partial completed history',async()=>{
  const f=historyFixture();let unblock;const gate=new Promise(resolve=>unblock=resolve);let complete=false;
  f.setGenerationHook(()=>gate);const response=f.call({page:'1'}).then(value=>{complete=true;return value;});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(f.reads.length,1);assert.equal(complete,false);unblock();
  const page=(await response).body;assert.equal(page.page.complete,false);assert.equal(f.reads.length,1);assert.deepEqual(f.writes,[]);
});

test('history cursor cannot cross owner, current Song revision, journal or membership changes',async()=>{
  for(const change of ['owner','revision','journal','membership']){
    const f=historyFixture(),first=(await f.call({page:'1'})).body;f.reads.length=0;
    if(change==='revision')f.changePlan();if(change==='journal')f.changeJournal();if(change==='membership')f.changeMembership();
    await assert.rejects(f.call({page:'1',cursor:first.page.nextCursor},change==='owner'?{subject:'other-owner'}:f.identity),{code:'conversation_audio_history_changed'});
    assert.equal(f.reads.length,0,'invalid snapshot must fail before artifact observations');assert.deepEqual(f.writes,[]);
  }
});

test('a journal or revision race during the page fails closed after the real observation',async()=>{
  for(const kind of ['journal','revision']){
    const f=historyFixture();f.setGenerationHook(()=>kind==='journal'?f.changeJournal():f.changePlan());
    await assert.rejects(f.call({page:'1'}),{code:'conversation_audio_history_changed'});assert.equal(f.reads.length,1);assert.deepEqual(f.writes,[]);
  }
});

test('malformed, expired, out-of-range cursors and unsupported page shapes fail before action reads',async()=>{
  const f=historyFixture(),first=(await f.call({page:'1'})).body,good=JSON.parse(Buffer.from(first.page.nextCursor,'base64url'));
  const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');f.reads.length=0;
  for(const query of [{page:'2'},{page:'1',extra:'ignored'},{cursor:first.page.nextCursor},{page:'1',cursor:'not-json'},
    ...[{...good,offset:0},{...good,offset:21},{...good,offset:1.5},{...good,startedAt:0},{...good,startedAt:Date.now()+60000},{...good,extra:true}].map(c=>({page:'1',cursor:encode(c)}))]){
    await assert.rejects(f.call(query),{code:'conversation_audio_history_cursor_invalid'});
  }
  assert.equal(f.reads.length,0);assert.deepEqual(f.writes,[]);
});

test('an observer error is not suppressed or replaced by partial success',async()=>{
  const f=historyFixture();f.setGenerationHook(()=>{throw Object.assign(Error('synthetic Blob read failed'),{code:'ECONNRESET'});});
  await assert.rejects(f.call({page:'1'}),{code:'ECONNRESET'});assert.equal(f.reads.length,1);assert.deepEqual(f.writes,[]);
});

test('empty action history still returns complete authoritative pending metadata',async()=>{
  const f=historyFixture({count:0}),page=(await f.call({page:'1'})).body;
  assert.deepEqual(page.actions,[]);assert.deepEqual(page.page.actionIds,[]);assert.equal(page.page.total,0);assert.equal(page.page.offset,0);assert.equal(page.page.complete,true);assert.equal(page.page.nextCursor,null);assert.equal(page.pendingRequests.length,1);assert.equal(f.reads.length,0);
});
