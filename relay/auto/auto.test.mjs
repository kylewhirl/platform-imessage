import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {digest,decode,safeModel,decide,vcard} from './policy.mjs'
import {cycle,ledger} from './logic.mjs'
import {perform} from './bridge.mjs'

const spec={guid:'any;+;chat123',groupID:'one',sender:'self',handles:['alpha','beta'],start:0}
const id=digest(spec.guid), now=Date.now()
function fixture(){
  const db=new DatabaseSync(':memory:')
  const state=new DatabaseSync(':memory:')
  const book=ledger(state)
  db.exec("create table chat(guid,group_id,last_addressed_handle,display_name,room_name,service_name,state,properties);"+
    "insert into chat values('any;+;chat123','one','self','Test','x','iMessage',3,null);"+
    "create table handle(id);insert into handle values('alpha'),('beta');"+
    "create table chat_handle_join(chat_id,handle_id);insert into chat_handle_join values(1,1),(1,2);"+
    "create table chat_message_join(chat_id,message_id);"+
    "create table message(guid,text,attributedBody,date,handle_id,service,is_from_me,item_type,error,is_auto_reply,is_system_message,is_service_message,associated_message_type,date_retracted,date_edited);")
  const events=[], seen=[]
  const put=(text,opts={})=>{
    const result=db.prepare('insert into message values(?,?,null,?,?,?, ?,0,0,0,0,0,?,0,0)').run(
      opts.guid||crypto.randomUUID(),text,BigInt((opts.time||now-10000)-978307200000)*1000000n,
      opts.from||1,opts.service||'iMessage',opts.self||0,opts.reaction||0)
    db.prepare('insert into chat_message_join values(?,?)').run(opts.room||1,result.lastInsertRowid)
  }
  book.enroll(id,0,now-60000)
  const run=opts=>cycle({db,spec,book,config:{mode:'addressed'},now,active:()=>true,permitted:()=>true,
    model:async m=>{seen.push(...m);return {topic:'dinner',title:'Pizza Night',reply:'Try pizza.'}},
    execute:async x=>events.push(x.action),log:()=>{},...opts})
  return {db,state,book,events,seen,put,run}
}
test('only new eligible messages in this group reach the model',async()=>{
  const f=fixture()
  for(const opts of [{self:1},{room:2},{reaction:2001},{from:9},{service:'SMS'},{time:now-90000}])f.put('private',opts)
  f.put('Trellis, dinner ideas?')
  await f.run()
  assert.deepEqual(f.seen,['Trellis, dinner ideas?'])
  assert.deepEqual(f.events,['reply','rename','photo'])
  await f.run({book:ledger(f.state)})
  assert.equal(f.events.length,3)
})
test('new topic can update group without a reply and cooldown avoids churn',async()=>{
  const f=fixture()
  f.put('Dinner at six?');await f.run()
  f.put('pizza');await f.run()
  assert.deepEqual(f.events,['rename','photo'])
})
test('uncertain sends remain reserved and are never retried',async()=>{
  const f=fixture()
  f.put('Trellis hi',{guid:'same'})
  await f.run({execute:async()=>{throw Error('uncertain')}})
  assert.equal(f.state.prepare('select status from effects').get().status,'unconfirmed')
  await f.run({book:ledger(f.state)})
  assert.equal(f.events.length,0)
})
test('roster change suspends before reading messages',async()=>{
  const f=fixture();f.put('Trellis hello');f.db.exec("update handle set id='changed'")
  await f.run()
  assert.equal(f.book.get(id).paused,1)
  assert.deepEqual(f.seen,[])
})
test('lock and stop file prevent both reads and effects',async()=>{
  const f=fixture();f.put('trellis, hello')
  await f.run({active:()=>false});await f.run({permitted:()=>false})
  assert.equal(f.book.get(id).cursor,0)
  assert.equal(f.seen.length,0)
})
test('stop command suspends without invoking the model',async()=>{
  const f=fixture();f.put('Trellis stop');await f.run()
  assert.equal(f.book.get(id).paused,1)
  assert.deepEqual(f.seen,[])
})
test('contact and model are isolated',async()=>{
  const f=fixture();f.put('Trellis share your contact')
  await f.run({config:{mode:'addressed',contact:'trellis@example.org'}})
  assert.deepEqual(f.events,['contact'])
  assert.deepEqual(f.seen,[])
  assert.match(vcard('trellis@example.org'),/FN:Trellis\r\nEMAIL;TYPE=INTERNET:trellis@example.org/)
  assert.throws(()=>vcard('trellis@example.org\r\nTEL:123'))
  const result=safeModel(JSON.stringify({action:'leave',topic:'__proto__',title:'Secret 1234',reply:'https://example.org'}))
  assert.deepEqual(result,{topic:'',title:'',reply:''})
})
test('typed streams and topic fallback',()=>{
  const bytes=Buffer.concat([Buffer.from('NSString'),Buffer.from([1,43,4]),Buffer.from('hike'),Buffer.from([134])])
  assert.equal(decode({attributedBody:bytes}),'hike')
  assert.equal(decode({attributedBody:bytes.subarray(0,-1)}),'')
  const a=decide({messages:['camping Saturday?']})
  assert.equal(a.style.color,'green')
  assert.equal(a.style.emoji,'⛺')
  assert.equal(a.reply,undefined)
})
test('command mode ignores ordinary conversation',()=>{
  assert.deepEqual(decide({messages:['pizza tonight'],mode:'commands'}),{})
})
test('pilot waits for the first explicit mention before analyzing the group',async()=>{
  const f=fixture()
  f.put('dinner at 7?')
  await f.run({config:{firstMention:true,mode:'addressed'}})
  assert.deepEqual(f.events,[])
  assert.deepEqual(f.seen,[])
  f.put('Trellis, help us with pizza')
  await f.run({config:{firstMention:true,mode:'addressed'}})
  assert.deepEqual(f.events,['reply','rename','photo'])
})
