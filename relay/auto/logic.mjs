import {decode,digest,decide,safeModel,topics,addressed} from './policy.mjs'
import {group,runProcess,consoleActive,perform} from './bridge.mjs'

export function incoming(db,rid,after,since){
  const rows=db.prepare(
    "SELECT m.rowid as rowid,m.guid,m.text,m.attributedBody,m.date/1000000+978307200000 as ms "+
    "FROM chat_message_join j JOIN message m ON m.rowid=j.message_id "+
    "JOIN chat_handle_join l ON l.chat_id=j.chat_id AND l.handle_id=m.handle_id "+
    "WHERE j.chat_id=? AND j.message_id>? AND m.date>? AND m.service='iMessage' "+
    "AND m.is_from_me=0 AND m.item_type=0 AND m.error=0 AND coalesce(m.is_auto_reply,0)=0 "+
    "AND coalesce(m.is_system_message,0)=0 AND coalesce(m.is_service_message,0)=0 "+
    "AND coalesce(m.associated_message_type,0)=0 AND coalesce(m.date_retracted,0)=0 "+
    "AND coalesce(m.date_edited,0)=0 ORDER BY j.message_id DESC LIMIT 12"
  ).all(rid,after,BigInt(since-978307200000)*1000000n)
  return rows.reverse().map(row=>({rowid:row.rowid,guid:row.guid,text:decode(row),ms:row.ms}))
    .filter(e=>e.guid&&e.text.length>=3&&e.text.length<=1600&&!/[\uFFFC\uFFFD]/.test(e.text))
}

export function ledger(state) {
  state.exec('CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, cursor INTEGER, since INTEGER, topic TEXT, changed INTEGER, replied INTEGER, paused INTEGER);'+
    'CREATE TABLE IF NOT EXISTS effects (id TEXT PRIMARY KEY, kind TEXT, status TEXT, stamp INTEGER)')
  return {
    enroll(id,cursor,now){
      state.prepare("INSERT OR IGNORE INTO groups VALUES(?,?,?,'',0,0,0)").run(id,cursor,now)
      return this.get(id)
    },
    get:id=>state.prepare('SELECT * FROM groups WHERE id=?').get(id),
    consume(id,old,next){
      return state.prepare('UPDATE groups SET cursor=? WHERE id=? AND cursor=? AND paused=0 AND cursor<?').run(next,id,old,next).changes===1
    },
    pause:id=>state.prepare('UPDATE groups SET paused=1 WHERE id=?').run(id),
    replied:(id,now)=>state.prepare('UPDATE groups SET replied=? WHERE id=?').run(now,id),
    style:(id,kind,now)=>state.prepare('UPDATE groups SET topic=?, changed=? WHERE id=?').run(kind,now,id),
    reserve:(id,kind,now)=>state.prepare("INSERT OR IGNORE INTO effects VALUES(?,?,'pending',?)").run(id,kind,now).changes===1,
    finish:(id,result)=>state.prepare('UPDATE effects SET status=? WHERE id=?').run(result,id)
  }
}

export async function analyze(messages,mode){
  const replyRequested=addressed(messages.at(-1),mode)||mode==='topics'
  const input={messages:messages.map(t=>t.slice(0,500)),topicKeys:[...Object.keys(topics),'unknown'],replyRequested}
  const result=await runProcess('./TrellisLocal',input,28000)
  return result.code===0?safeModel(result.out):{}
}

export async function cycle({db,spec,config,book,log,permitted,now=Date.now(),active=consoleActive,model=analyze,execute=perform}){
  const id=digest(spec.guid),s=book.get(id)
  if(!s||s.paused||!permitted()||!active())return
  const c=group(db,spec)
  if(!c){book.pause(id);log('membership-changed');return}
  const batch=incoming(db,c.rid,s.cursor,Math.max(s.since,now-600000))
  const event=batch.at(-1)
  if(!event||event.ms>now-6000)return
  if(!book.consume(id,s.cursor,event.rowid))return
  if(batch.some(e=>/^@?trellis[ ,:!]+(stop|pause|mute)\b/i.test(e.text))){
    book.pause(id);log('paused');return
  }
  // When the bot shares a personal number, opt in with an explicit mention before styling.
  if(config.firstMention && !s.topic && !s.replied && !addressed(event.text,config.mode))return
  const context=incoming(db,c.rid,Math.max(spec.start,config.firstMention&&!s.topic&&!s.replied?event.rowid-1:0),Math.max(s.since,now-1800000))
    .filter(e=>e.rowid<=event.rowid).slice(-5).map(e=>e.text)
  if(!context.length)return
  const mode=config.mode, messages=context
  const simple=decide({messages,state:s,now,mode,config})
  const response=simple.contact||/^@?trellis[ ,:!]+(help|contact)[?!. ]*$/i.test(event.text)?{}:await model(messages,mode)
  const result=decide({messages,state:s,model:response,now,mode,config})
  const {style}=result
  async function act(action,extra={}){
    if(!permitted()||!active()||!group(db,spec))return false
    if(incoming(db,c.rid,event.rowid,now-600000).some(e=>/^@?trellis[ ,:!]+(stop|pause|mute)\b/i.test(e.text))){
      book.pause(id);log('paused');return false
    }
    const key=digest(JSON.stringify([id,event.guid,action]))
    if(!book.reserve(key,action,now))return false
    try{
      await execute({db,spec,event,action,style,permitted,...extra})
      book.finish(key,'verified');log(action+'-verified')
      return true
    }catch(e){
      book.finish(key,'unconfirmed')
      log(action+'-unconfirmed'+(e.message?.match(/^ui-[a-zA-Z]+/)?.[0]||''))
      return false
    }
  }
  if((result.contact||result.reply)&&(!s.replied||now-s.replied>30000)){
    book.replied(id,now)
    const success=result.contact?await act('contact',{contact:config.contact}):await act('reply',{draft:result.reply})
    if(!success)return
  }
  if(style){
    if(c.title!==style.title&&!await act('rename'))return
    if(await act('photo'))book.style(id,style.topic,now)
  }
}
