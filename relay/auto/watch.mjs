import {readFileSync,existsSync,lstatSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {homedir} from 'node:os'
import {setTimeout as sleep} from 'node:timers/promises'
import {digest,vcard} from './policy.mjs'
import {ledger,cycle} from './logic.mjs'
import {group,consoleActive} from './bridge.mjs'

process.umask(0o077)
const log=msg=>console.log(new Date().toISOString(),msg)
const configPath='auto/groups.json'
function privateFile(path,directory=false){
  const stat=lstatSync(path)
  if((directory?!stat.isDirectory():!stat.isFile())||stat.uid!==process.getuid()||(stat.mode&0o077))throw Error('unsafe path')
}
async function main(){
  privateFile('auto',true)
  privateFile(configPath)
  const original=readFileSync(configPath,'utf8'),config=JSON.parse(original)
  const permitted=()=>!existsSync('auto/STOP')&&readFileSync(configPath,'utf8')===original
  if(config.enabled!==true||!['addressed','topics','commands'].includes(config.mode)||!config.groups.length)throw Error('configuration')
  if(config.contact)vcard(config.contact)
  const db=new DatabaseSync(homedir()+'/Library/Messages/chat.db',{readOnly:true})
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000')
  const state=new DatabaseSync('auto/events.sqlite')
  state.exec('PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000')
  const book=ledger(state)
  for(const spec of config.groups){
    if(!/^(any|iMessage);\+;chat\d+$/.test(spec.guid)||!Number.isSafeInteger(spec.start)||!spec.groupID||!spec.sender)
      throw Error('bad group')
    const c=group(db,spec)
    if(!c)throw Error('roster changed')
    const last=db.prepare('SELECT max(message_id) AS last FROM chat_message_join WHERE chat_id=?').get(c.rid).last
    book.enroll(digest(spec.guid),Math.max(spec.start,last||0),Date.now())
  }
  if(process.argv.includes('--check')){
    log('preflight-ok')
    return
  }
  log(permitted()?'ready':'stopped')
  let locked=false,running=permitted()
  for(;;){
    try{
      if(!permitted()){if(running)log('stopped');running=false;await sleep(5000);continue}
      if(!running){running=true;log('ready')}
      const inactive=!consoleActive()
      if(locked!==inactive){locked=inactive;log(locked?'waiting-for-session':'session-ready')}
      if(!inactive)for(const spec of config.groups)await cycle({db,spec,config,book,log,permitted})
    }catch{log('cycle-stopped')}
    await sleep(4500)
  }
}
main().catch(()=>{log('preflight-failed');process.exitCode=1})
