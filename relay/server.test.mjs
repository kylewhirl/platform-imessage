import test from 'node:test'
import assert from 'node:assert/strict'
import {relay,route,invoke} from './server.mjs'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const token='x'.repeat(48), id='any;+;chat123', base='/v1/chats/'+id
const headers={authorization:'Bearer '+token,'content-type':'application/json'}
async function setup(t,run,opts={}){
  const server=relay({token,dbPath:':memory:',run,...opts})
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  t.after(()=>server.close())
  return (path,b,key='request1',auth=headers)=>fetch('http://127.0.0.1:'+server.address().port+path,{
    method:b?'POST':'GET',body:JSON.stringify(b),headers:{...auth,'idempotency-key':key}})
}
test('authorization, origin, pagination and route guards',async t=>{
  const call=await setup(t,async job=>job.args)
  assert.equal((await call(base,undefined,'key',{})).status,401)
  assert.equal((await call(base,undefined,'key',{...headers,origin:'https://example.org'})).status,403)
  assert.deepEqual(await (await call(base+'/messages?after=12')).json(),{result:['messages',id,'--after','12']})
  assert.equal((await call(base+'/leave',{confirm:id})).status,403)
  assert.equal((await call('/v1/chats',{recipients:['--message'],text:'hi'})).status,400)
  assert.equal((await call(base+'/attachments',{path:'/etc/passwd'})).status,400)
})
test('concurrent writes serialize, retries are deduplicated across restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'db-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const opts={dbPath:join(dir,'state')}
  let active=0,calls=0
  const run=async()=>{calls++;assert.equal(++active,1);await new Promise(r=>setTimeout(r,20));active--;return true}
  const call=await setup(t,run,opts)
  const send=(api,key)=>api(base+'/messages',{text:'Hello'},key)
  const results=await Promise.all([send(call,'request1'),send(call,'request2'),send(call,'request1')])
  assert.equal(results.filter(x=>x.status===200).length>=2,true)
  const restarted=await setup(t,run,opts)
  assert.equal((await (await send(restarted,'request1')).json()).duplicate,true)
  assert.equal((await restarted(base+'/messages',{text:'Different'})).status,409)
  assert.equal(calls,2)
})
test('uncertain send never auto-retries',async t=>{
  let calls=0
  const call=await setup(t,async()=>{calls++;throw Error('private text')})
  const send=()=>call(base+'/messages',{text:'Hi'})
  const result=await send()
  assert.equal(result.status,502)
  assert.doesNotMatch(await result.text(),/private/)
  assert.equal((await send()).status,409)
  assert.equal(calls,1)
})
for(const action of ['rename','add','remove','leave','photo']){
  test(action+' requires explicit matching group and maps to CLI',()=>{
    const url=new URL(base+'/'+action,'https://example.org')
    const b={name:'Team',member:'+14155550123',extension:'png',base64:'iVBORw0KGgo='}
    assert.throws(()=>route('POST',url,b,true))
    const job=route('POST',url,{...b,confirm:id},true)
    assert.deepEqual(job.args.slice(0,3),['group-action',id,action])
    if(action==='photo') assert.equal(job.file.ext,'png')
  })
}
test('child protocol handles noisy output, uploads and event streaming',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cli-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const cli=join(dir,'fake')
  await writeFile(cli,`#!/usr/bin/env node
const fs=require('fs'), args=JSON.parse(fs.readFileSync(0,'utf8'))
console.log('diagnostics')
if(args[0]==='relay-watch') console.log('EVENT [{"id":7}]')
else console.log('RELAY '+JSON.stringify([...args,fs.readFileSync(args[2],'utf8')]))
`,{mode:0o700})
  const result=await invoke(cli,{args:['send-file',id],file:{ext:'txt',data:Buffer.from('test')}})
  assert.equal(result[3],'test')
  assert.equal((await import('node:fs')).existsSync(result[2]),false)
  const call=await setup(t,undefined,{cli})
  assert.match(await (await call('/v1/events')).text(),/data: \[\{"id":7\}\]/)
})
test('emoji image requests require both feature flags and the canonical chat confirmation', async t=>{
  const url=base+'/photo'
  const spec={emoji:'🧪',color:'green',confirm:id}
  let calls=0
  const run=async job=>{calls++;return job.args}
  const locked=await setup(t,run,{emojiPhotos:true})
  const legacy=await setup(t,run,{groups:true})
  const call=await setup(t,run,{groups:true,emojiPhotos:true})
  assert.equal((await locked(url,spec)).status,403)
  assert.equal((await legacy(url,spec)).status,403)
  assert.equal((await call(url,{...spec,confirm:'any;+;chat999'})).status,409)
  for(const invalid of [{emoji:'test'},{emoji:'🧪💚'},{emoji:''},{color:'unknown'},{color:null},{extension:'png'},{base64:'a'}]){
    assert.equal((await call(url,{...spec,...invalid})).status,400)
  }
  assert.equal(calls,0)
  const good=await call(url,spec)
  assert.equal(good.status,200)
  assert.deepEqual((await good.json()).result,['group-action',id,'emoji','🧪','green'])
  assert.equal((await (await call(url,spec)).json()).duplicate,true)
  assert.equal(calls,1)
})
