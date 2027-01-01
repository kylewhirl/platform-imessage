import {spawn,execFileSync} from 'node:child_process'
import {writeFileSync,renameSync,unlinkSync,existsSync,readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import {decode,vcard} from './policy.mjs'

export function consoleActive(){
  try{
    const state=execFileSync('/usr/sbin/ioreg',['-l','-d','1','-w0'],{encoding:'utf8',timeout:1200})
    return Number(execFileSync('/usr/bin/stat',['-f','%u','/dev/console']))===process.getuid() &&
      state.includes('"kCGSSessionOnConsoleKey"=Yes')&&!state.includes('"CGSSessionScreenIsLocked"=Yes')
  }catch{return false}
}
export const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
export function group(db,spec) {
  const c=db.prepare("SELECT rowid as rid, guid, group_id as groupID,last_addressed_handle as sender,coalesce(display_name,'') as title FROM chat WHERE guid=? AND length(room_name)>0 AND service_name='iMessage' AND NOT(state=0 AND properties IS NOT NULL)").get(spec.guid)
  if(!c||!c.groupID||!c.sender||c.groupID!==spec.groupID||c.sender!==spec.sender)return
  const handles=db.prepare('SELECT h.id FROM handle h JOIN chat_handle_join j ON j.handle_id=h.rowid WHERE j.chat_id=? ORDER BY h.id').all(c.rid).map(x=>x.id)
  if(handles.length<2||handles.includes(c.sender)||!same(handles,spec.handles))return
  return {...c,handles}
}
export function photoID(db,rid){
  const input=db.prepare('SELECT properties FROM chat WHERE rowid=?').get(rid)?.properties
  if(!input)return ''
  try{return execFileSync('/usr/bin/plutil',['-extract','groupPhotoGuid','raw','-o','-','-'],{input,encoding:'utf8',stdio:'pipe'}).trim()}
  catch{return ''}
}

export function runProcess(file, input, timeout) {
  return new Promise((resolve,reject)=>{
    const child=spawn(file,[],{stdio:['pipe','pipe','ignore'],timeout})
    let out=''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',chunk=>{if(out.length<16000)out+=chunk})
    child.on('error',()=>reject(Error('launch')))
    child.on('close',code=>resolve({code,out}))
    child.stdin.on('error',()=>{})
    child.stdin.end(JSON.stringify(input))
  })
}

// Never let model output select a destination or request arbitrary UI operations.
export async function perform({db,spec,event,action,style,draft,contact,preview=false,permitted}){
  const initial=group(db,spec)
  if(!initial||!consoleActive()||!permitted())throw Error('preflight')
  const {rid,title}=initial
  const nonce=randomUUID(),expires=Date.now()+78000
  const anchor=event.text
  const current=()=>db.prepare('SELECT m.guid,m.text,m.attributedBody,m.is_from_me,m.service FROM message m JOIN chat_message_join j ON j.message_id=m.rowid WHERE j.chat_id=? AND m.rowid=? AND coalesce(m.date_retracted,0)=0').get(rid,event.rowid)
  const before=()=>db.prepare('SELECT max(message_id) AS n FROM chat_message_join WHERE chat_id=?').get(rid).n
  const start=before(),photo=photoID(db,rid)
  let pid=0, launched=0
  function guard(){
    const e=current(),c=group(db,spec)
    return c&&c.rid===rid&&c.title===title&&e?.guid===event.guid&&e.service==='iMessage'&&
      (!e.is_from_me||preview)&&decode(e)===anchor&&anchor.length>=3&&Date.now()<expires&&
      consoleActive()&&permitted()
  }
  const lease='auto/lease'
  function refresh(){
    if(guard()){
      writeFileSync(lease+'.tmp',JSON.stringify({nonce,until:Date.now()+1300}),{mode:0o600})
      renameSync(lease+'.tmp',lease)
    }else if(existsSync(lease))unlinkSync(lease)
  }
  async function step(name){
    if(name!=='close'&&!guard())throw Error('changed')
    const input={...initial,automatic:true,nonce,expires,pid,ownedPID:pid,launched,anchor,
      query:style?.query,emoji:style?.emoji,color:style?.color,newName:style?.title,draft,vcard:name==='contact'?vcard(contact):undefined,action:name}
    const {code,out}=await runProcess('./AutoUI',input,21000)
    if(name==='open'){
      pid=Number(out.match(/^PID (\d+)$/m)?.[1])
      launched=Number(out.match(/^LAUNCHED ([0-9.]+)$/m)?.[1])
      if(!(pid>1&&launched>0))throw Error('window')
    }
    if(code!==0)throw Error('ui-'+name+' '+(out.match(/^STOP [a-zA-Z ]+$/m)?.[0]||'unconfirmed'))
  }
  refresh()
  const timer=setInterval(()=>{try{refresh()}catch{/* Expiring lease stops UI work. */}},350)
  let cardCreated=false
  try{
    await step('open')
    if(action==='contact'&&!preview){
      writeFileSync('auto/Trellis.vcf',vcard(contact),{flag:'wx',mode:0o600})
      cardCreated=true
      await step('contact')
    }else if(action==='reply'){
      await step('compose')
      await step(preview?'clearPreview':'messages')
    }else if(action==='photo'||action==='rename'){
      for(const name of ['details','edit','editor'])await step(name)
      if(action==='photo'){
        for(const name of ['emojiPanel','searchEmoji','chooseEmoji','color'])await step(name)
      }
      await step(preview?'cancelEditor':action)
    }else throw Error('unsupported')
    if(preview){
      if(!guard()||before()!==start||photoID(db,rid)!==photo)throw Error('preview')
      return
    }
    for(let i=0;i<28;i++){
      await sleep(350)
      const c=group(db,spec)
      if(!c)throw Error('changed')
      if(action==='rename'&&c.title===style.title)return
      if(action==='photo'&&c.title===title){
        const id=photoID(db,rid)
        if(id&&id!==photo)return
      }
      if(action==='contact'&&c.title===title){
        const rows=db.prepare("SELECT a.transfer_name, a.total_bytes FROM message m JOIN chat_message_join j ON j.message_id=m.rowid JOIN message_attachment_join l ON l.message_id=m.rowid JOIN attachment a ON l.attachment_id=a.rowid WHERE j.chat_id=? AND m.rowid>? AND m.is_from_me AND m.is_sent AND m.service='iMessage' AND m.error=0").all(rid,start)
        if(rows.length===1&&rows[0].transfer_name==='Trellis.vcf'&&rows[0].total_bytes===Buffer.byteLength(vcard(contact)))return
      }
      if(action==='reply'&&c.title===title){
        const outgoing=db.prepare("SELECT m.text,m.attributedBody,m.is_sent,m.error,m.service,m.cache_has_attachments FROM message m JOIN chat_message_join j ON j.message_id=m.rowid WHERE j.chat_id=? AND m.rowid>? AND m.is_from_me AND m.item_type=0").all(rid,start)
        if(outgoing.length===1){
          const [m]=outgoing
          if(m.service==='iMessage'&&m.is_sent&&!m.error&&!m.cache_has_attachments&&decode(m)===draft)return
        }
      }
    }
    throw Error('unconfirmed')
  }finally{
    clearInterval(timer)
    if(cardCreated)unlinkSync("auto/Trellis.vcf")
    try{if(pid>1&&launched)await step('close')}finally{if(existsSync(lease))unlinkSync(lease)}
  }
}
