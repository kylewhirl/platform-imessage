import {lstatSync,readFileSync,writeFileSync,renameSync,existsSync,unlinkSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
const st=lstatSync('supervision.private')
if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077))throw Error('unsafe plan')
const p=JSON.parse(readFileSync('supervision.private'))
const [action]=process.argv.slice(2)
if(p.action!==action||!['inspect','preview','preview-leave','photo','messages','rename','remove','add','leave'].includes(action)||
  !/^[a-zA-Z0-9_-]{12,64}$/.test(p.requestId)||!Number.isSafeInteger(p.expires)||p.expires<Date.now()+65000||p.expires>Date.now()+3600000||
  !p.title||!p.groupID||!p.sender||!Array.isArray(p.handles)||p.handles.length<2||new Set(p.handles).size!==p.handles.length||
  !/^(any|iMessage);\+;chat\d+$/.test(p.guid)||p.handles.includes(p.sender))throw Error('invalid plan')
if(['remove','leave','preview-leave'].includes(action)&&p.handles.length<3)throw Error('too few members')
if(['add','remove'].includes(action)&&(!/^\+1\d{10}$/.test(p.member)||p.member===p.sender||p.handles.includes(p.member)!==(action==='remove')))throw Error('member check')
if(action==='remove'&&(!Number.isInteger(p.menuIndex)||p.menuIndex<0||p.menuIndex>=p.handles.length))throw Error('invalid menu index')
if(action==='leave'&&p.authorizeDeparture!==true)throw Error('no departure approval')
if(action==='messages'&&(!p.draft||!Number.isSafeInteger(p.after)))throw Error('need exact staged draft and baseline')
if(action==='rename'&&(!/^[A-Za-z &]{1,50}$/.test(p.newName)||!p.newName||p.newName===p.title))throw Error('invalid rename')
if(['photo','preview'].includes(action)&&(!/^[a-z ]{1,32}$/.test(p.query)||!p.emoji||!p.color))throw Error('emoji selection')
const db=new DatabaseSync(process.env.HOME+'/Library/Messages/chat.db',{readOnly:true})
const members=db.prepare('SELECT h.id FROM handle h JOIN chat_handle_join j ON h.rowid=j.handle_id JOIN chat c ON c.rowid=j.chat_id WHERE c.guid=? order by h.id')
const chat=db.prepare("select display_name,group_id,last_addressed_handle from chat where guid=? and service_name='iMessage' and not(state=0 and properties is not null)")
const op={action,requestId:p.requestId,nonce:randomUUID(),expires:Date.now()+60000}
const cmd=(f,...args)=>execFileSync('/usr/bin/'+f,args,{encoding:'utf8',stdio:'pipe',timeout:900}).trim()
function check(){
 const c=chat.get(p.guid)
 if(!c||c.group_id!==p.groupID||c.last_addressed_handle!==p.sender||c.display_name!==p.title||JSON.stringify(members.all(p.guid).map(x=>x.id))!==JSON.stringify(p.handles)||Date.now()>=p.expires)throw Error('target')
}
function attest(){
 check()
 const s=cmd('defaults','read','com.apple.MobileSMS','CKLastSelectedItemIdentifier')
 if(!s.endsWith('-'+p.guid)&&s!==p.guid)throw Error('identity')
 const io=execFileSync('/usr/sbin/ioreg',['-l','-d','1','-w0'],{encoding:'utf8'})
 if(Number(cmd('stat','-f','%u','/dev/console'))!==process.getuid()||!io.includes('"kCGSSessionOnConsoleKey"=Yes')||io.includes('"CGSSessionScreenIsLocked"=Yes'))throw Error('console')
 writeFileSync('watch.tmp',JSON.stringify({nonce:op.nonce,until:Date.now()+1300}),{mode:0o600})
 renameSync('watch.tmp','watch.private')
}
check()

writeFileSync('operator.json',JSON.stringify(op),{flag:'wx',mode:0o600})
const job='gui/'+process.getuid()+'/com.trellis.imessage-relay.supervised'
execFileSync('/bin/launchctl',['kickstart',job])
while(Date.now()<=op.expires+4500){
 await new Promise(r=>setTimeout(r,270))
 if(!existsSync('operator.json')&&execFileSync('/bin/launchctl',['print',job],{encoding:'utf8'}).includes('state = not running'))break
 try{attest()}catch{if(existsSync('watch.private'))unlinkSync('watch.private')}
}
if(existsSync('watch.private'))unlinkSync('watch.private')
