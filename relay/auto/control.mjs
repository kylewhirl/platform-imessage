import {readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {group} from './bridge.mjs'
import {vcard,digest} from './policy.mjs'
import {ledger} from './logic.mjs'

process.umask(0o077)
const command=process.argv[2]
const path='auto/groups.json'
const config=JSON.parse(readFileSync(path))
if(command==='contact'){
  const contact=readFileSync(0,'utf8').trim()
  if(contact)vcard(contact)
  writeFileSync('auto/STOP','')
  writeFileSync(path+'.tmp',JSON.stringify({...config,contact}),{mode:0o600,flag:'wx'})
  renameSync(path+'.tmp',path)
}else{
  const state=new DatabaseSync('auto/events.sqlite')
  const book=ledger(state)
  const db=new DatabaseSync(process.env.HOME+'/Library/Messages/chat.db',{readOnly:true})
  if(command==='start'){
    if(!existsSync('auto/STOP'))throw Error('stop first')
    state.exec('BEGIN IMMEDIATE')
    for(const spec of config.groups){
      const c=group(db,spec)
      if(!c)throw Error('recheck members before enabling')
      const n=db.prepare('select max(message_id) as n from chat_message_join where chat_id=?').get(c.rid).n
      const id=digest(c.guid), now=Date.now()
      book.enroll(id,n,now)
      state.prepare('update groups set paused=0,since=?,cursor=? where id=?').run(now,n,id)
    }
    state.exec('COMMIT')
  }else if(command==='status'){
    console.log('Groups',config.groups.length,'reply mode',config.mode,'contact',Boolean(config.contact))
    console.log('Paused groups',config.groups.filter(g=>book.get(digest(g.guid))?.paused).length)
    console.log('Unconfirmed operations',state.prepare("select count(*) as n from effects where status!='verified'").get().n)
  }
}
