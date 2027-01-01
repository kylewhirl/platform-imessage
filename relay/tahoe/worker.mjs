import {verifyGroup} from './verify.mjs'
import {readFileSync,unlinkSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {randomBytes} from 'node:crypto'
import {relay} from '../server.mjs'
import {interaction} from './interaction.mjs'
const check=b=>{if(!b)throw Error('guard')}
async function main(){
 const p=JSON.parse(readFileSync('supervision.private')),op=JSON.parse(readFileSync('operator.json'));unlinkSync('operator.json')
 const {action}=op
 check(Date.now()<Math.min(p.expires,op.expires))
 const db=new DatabaseSync(process.env.HOME+'/Library/Messages/chat.db',{readOnly:true})
 const photoState=()=>{const blob=db.prepare('select properties from chat where guid=?').get(p.guid).properties
try{return execFileSync('/usr/bin/plutil',['-extract','groupPhotoGuid','raw','-o','-','-'],{input:blob,stdio:'pipe',encoding:'utf8'}).trim()}catch{return ''}}
 const chat=()=>db.prepare('select rowid as rid,display_name as title,group_id as gid,last_addressed_handle as sender,(state=0 and properties is not null) as departed from chat where guid=?').get(p.guid)
 const roster=()=>db.prepare('select h.id from handle h join chat_handle_join j on h.rowid=j.handle_id where j.chat_id=? order by h.id').all(chat().rid).map(x=>x.id)
 const rows=after=>db.prepare("select m.service='iMessage' as imsg,m.error,m.is_sent,m.is_delivered,m.item_type,m.group_action_type,m.cache_has_attachments, coalesce(m.text=? or instr(m.attributedBody,cast(? as blob))>0,0) as exact from message m join chat_message_join j on j.message_id=m.rowid where j.chat_id=? and m.rowid>? and m.is_from_me=1").all(p.draft,p.draft,chat().rid,after)
 const latest=()=>db.prepare('select max(message_id) as n from chat_message_join where chat_id=?').get(chat().rid).n
 function guard(){
  const c=chat()
  check(!c.departed&&c.title===p.title&&c.gid===p.groupID&&c.sender===p.sender&&JSON.stringify(roster())===JSON.stringify(p.handles))
 }
 check(p.action===action&&p.expires>=op.expires&&p.requestId===op.requestId)
 const session=interaction(p,op,guard)
 const post=['messages','rename','add','remove','photo','leave']
 guard()
 if(['inspect','preview','preview-leave'].includes(action)){
   const old=photoState()
   try{session.run();guard();check(photoState()===old);console.log('Preflight completed without a change')}
   catch(e){console.log(e.message.startsWith('UI stopped')?e.message:'Preflight stopped')}
   finally{session.close()}
   return
 }
 check(post.includes(action))
 const start=latest()
 if(action==='messages')check(!rows(p.after).length)
 const token=randomBytes(32).toString('hex')
 const body=action==='messages'?{text:p.draft}:{confirm:p.guid}
 if(action==='rename')body.name=p.newName
 if(['add','remove'].includes(action))body.member=p.member
 if(action==='photo'){check(photoState()===p.beforePhoto);body.emoji=p.emoji;body.color=p.color}
 let used=false
 const run=async ({args,file})=>{
  check(!used&&args[1]===p.guid&&Date.now()<op.expires)
  used=true
  if(action==='messages')check(args[0]==='send'&&args[2]===p.draft&&!rows(p.after).length)
  else if(action==='photo')check(!file&&args[0]==='group-action'&&args[2]==='emoji'&&args[3]===p.emoji&&args[4]===p.color&&photoState()===p.beforePhoto)
  else check(args[0]==='group-action'&&args[2]===action&&args[3]===(body.member??body.name))
  try{session.run()}catch(e){if(e.message.startsWith("UI stopped"))console.log(e.message);throw e}
  for(let i=0;i<32;i++){
    await new Promise(r=>setTimeout(r,300))
    const a=action==='messages'?rows(start):[],m=a[0]
    if(action==='messages'&&a.length===1&&m.imsg&&!m.error&&m.is_sent&&!m.cache_has_attachments&&!m.item_type&&m.exact===1){guard();return {verified:true}}
    if(action!=='messages'&&verifyGroup(p,chat(),roster(),action==='photo'?photoState():undefined))return {verified:true}
  }
  throw Error('unverified')
 }
 const s=relay({token,dbPath:'writes.sqlite',groups:true,emojiPhotos:true,run})
 await new Promise(r=>s.listen(0,'127.0.0.1',r))
 try{
  const key='trellis-tahoe-'+p.requestId
  const response=await fetch('http://127.0.0.1:'+s.address().port+'/v1/chats/'+encodeURIComponent(p.guid)+'/'+action,{method:'POST',redirect:'error',headers:{authorization:'Bearer '+token,'content-type':'application/json','idempotency-key':key},body:JSON.stringify(body),signal:AbortSignal.timeout(62000)})
  console.log(action,'HTTP',response.status,'dispatched',used)
  await response.body.cancel()
 }finally{s.close();db.close();session.close()}
}
main().catch(()=>console.log('Preflight or UI guard stopped action'))
