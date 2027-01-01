import {createServer} from 'node:http'
import {spawn} from 'node:child_process'
import {createHash,timingSafeEqual} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir,homedir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createInterface} from 'node:readline'

const digest = s => createHash('sha256').update(s).digest()
function check(ok,status=400,message='invalid request'){
  if(!ok) throw Object.assign(new Error(message),{status})
}
function str(x,max=512){
  check(typeof x==='string' && x.trim() && !x.includes('\0') && x.length<=max)
  return x
}
function address(x){
  check(/^(?:\+[1-9]\d{6,14}|[\w.+-]+@[\w.-]+\.[a-z]{2,})$/i.test(str(x,254)))
  return x
}
function upload(b,photo){
  const ext=str(b.extension,6)
  check((photo?['jpg','png']:['jpg','png','pdf','mp4','m4a','txt']).includes(ext))
  const data=Buffer.from(str(b.base64,8*1024*1024),'base64')
  check(data.length && data.toString('base64')===b.base64)
  if(photo) check(ext==='png'?data.subarray(0,8).toString('hex')==='89504e470d0a1a0a':data[0]===255&&data[1]===216)
  return {ext,data}
}
export function route(method,url,b,groups,emojiPhotos=false){
  const [v,kind,id,action,...rest]=url.pathname.slice(1).split('/').map(decodeURIComponent)
  check(v==='v1'&&!rest.length,404)
  const page=['before','after'].filter(k=>url.searchParams.has(k))
  check(page.length<=1 && [...url.searchParams].length===page.length)
  const cursor=page.flatMap(k=>['--'+k,str(url.searchParams.get(k))])
  if(kind==='me' && method==='GET' && id===undefined) return {args:['current-user']}
  check(kind==='chats',404)
  if(id!==undefined) check(/^(?:imsg##thread:|(?:any|iMessage|SMS|RCS);[+-];)/.test(str(id)))
  if(method==='GET'){
    if(id===undefined) return {args:['chats',...cursor]}
    if(action===undefined) return {args:['chat',id]}
    if(action==='messages') return {args:['messages',id,...cursor]}
  }
  check(method==='POST',405)
  check(!page.length && b && typeof b==='object'&&!Array.isArray(b))
  if(id===undefined){
    check(Array.isArray(b.recipients)&&b.recipients.length>=1&&b.recipients.length<=31)
    const list=b.recipients.map(address)
    check(new Set(list.map(x=>x.toLowerCase())).size===list.length)
    return {args:['create-chat',...list,'--message',str(b.text,16000)]}
  }
  if(action==='messages') return {args:['send',id,str(b.text,16000)]}
  if(action==='attachments') return {args:['send-file',id],file:upload(b,false)}
  check(['rename','add','remove','leave','photo'].includes(action),404)
  check(groups,403,'experimental group actions disabled')
  check(b.confirm===id,409,'confirm must equal the chat ID')
  const args=['group-action',id,action]
  if(action==='photo' && ('emoji' in b || 'color' in b)){
    check(emojiPhotos,403,'emoji photos disabled')
    check(!('base64' in b || 'extension' in b))
    const emoji=str(b.emoji,32)
    check(/^\p{RGI_Emoji}$/v.test(emoji))
    check(['green','pink','purple','red','orange','cyan'].includes(b.color))
    return {args:['group-action',id,'emoji',emoji,b.color]}
  }
  if(action==='photo') return {args,file:upload(b,true)}
  if(action==='rename') args.push(str(b.name,128))
  if(action==='add'||action==='remove') args.push(address(b.member))
  return {args}
}

function launch(cli,args){
  const env={...process.env}
  delete env.RELAY_TOKEN
  const child=spawn(cli,['--relay-input','--no-events'],{env,stdio:['pipe','pipe','ignore']})
  child.stdin.on('error',()=>{})
  child.stdin.end(JSON.stringify(args))
  return child
}
export async function invoke(cli,{args,file}){
  let dir
  try {
    if(file){
      dir=await mkdtemp(join(tmpdir(),'trellis-'))
      const path=join(dir,'upload.'+file.ext)
      await writeFile(path,file.data,{mode:0o600})
      args=[...args,path]
    }
    return await new Promise((accept,reject)=>{
      const child=launch(cli,args)
      const timeout=setTimeout(()=>child.kill('SIGKILL'),60000)
      let result,bytes=0
      child.stdout.on('data',c=>{if((bytes+=c.length)>32*1024*1024)child.kill('SIGKILL')})
      createInterface({input:child.stdout}).on('line',line=>{
        if(line.startsWith('RELAY ')) result=line.slice(6)
      })
      child.on('error',reject)
      child.on('close',code=>{
        clearTimeout(timeout)
        try{
          if(code!==0||!result) throw Error('CLI failed')
          accept(JSON.parse(result))
        }catch(e){reject(e)}
      })
    })
  } finally { if(dir) await rm(dir,{recursive:true,force:true}) }
}

export function relay({token,dbPath,cli,groups=false,emojiPhotos=false,run=job=>invoke(cli,job)}){
  check(typeof token==='string'&&/^[\w-]{32,256}$/.test(token),500,'Set RELAY_TOKEN to a random secret of at least 32 characters')
  const db=new DatabaseSync(dbPath)
  db.exec('CREATE TABLE IF NOT EXISTS writes (key TEXT PRIMARY KEY, hash TEXT, status INTEGER, ts INTEGER)')
  const clients=new Set()
  let watcher,queued=0,tail=Promise.resolve()
  function stream(res){
    check(clients.size<8,429)
    res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'})
    res.write(': connected\n\n')
    clients.add(res)
    const heartbeat=setInterval(()=>res.write(': ping\n\n'),15000)
    res.on('close',()=>{
      clearInterval(heartbeat)
      clients.delete(res)
      if(!clients.size){watcher?.kill();watcher=undefined}
    })
    if(watcher)return
    const child=watcher=launch(cli,['relay-watch'])
    child.on('error',()=>{})
    createInterface({input:child.stdout}).on('line',line=>{
      if(child!==watcher||!line.startsWith('EVENT '))return
      for(const client of clients) if(!client.write('data: '+line.slice(6)+'\n\n'))client.end()
    })
    child.on('close',()=>{
      if(child!==watcher)return
      watcher=undefined
      for(const client of clients) client.end('event: offline\ndata: {}\n\n')
    })
  }
  const server=createServer(async(req,res)=>{
    const send=(status,data)=>{
      res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'})
      res.end(JSON.stringify(data))
    }
    try{
      check(timingSafeEqual(digest(req.headers.authorization||''),digest('Bearer '+token)),401,'unauthorized')
      check(!req.headers.origin,403)
      const url=new URL(req.url,'http://localhost')
      if(req.method==='GET'&&url.pathname==='/v1/events')return stream(res)
      let body={},raw=''
      const write=req.method==='POST'
      if(write){
        check(req.headers['content-type']?.split(';')[0]==='application/json',415)
        req.setEncoding('utf8')
        for await(const chunk of req){raw+=chunk;check(raw.length<=9*1024*1024,413)}
        body=JSON.parse(raw)
      }
      const job=route(req.method,url,body,groups,emojiPhotos)
      check(queued<16,429,'queue full')
      const key=req.headers['idempotency-key']
      if(write){
        check(/^[a-zA-Z0-9_-]{8,128}$/.test(str(key)))
        const hash=digest(req.url+'\n'+raw).toString('hex')
        db.prepare('DELETE FROM writes WHERE ts < ? AND status=200').run(Date.now()-86400000)
        const old=db.prepare('SELECT * FROM writes WHERE key=?').get(key)
        if(old){
          check(old.hash===hash,409,'key reused for a different request')
          return send(old.status===200?200:409,{duplicate:true,state:old.status===200?'completed':'pending or uncertain'})
        }
        db.prepare('INSERT INTO writes VALUES(?,?,0,?)').run(key,hash,Date.now())
      }
      queued++
      const task=tail.then(()=>run(job))
      tail=task.catch(()=>{})
      try{
        const result=await task
        if(write)db.prepare('UPDATE writes SET status=200 WHERE key=?').run(key)
        send(200,{result})
      }finally{queued--}
    }catch(e){
      const status=e.status||((e instanceof SyntaxError||e instanceof URIError)?400:502)
      send(status,{error:e.status?e.message:status===400?'malformed request':'bridge failed, verify chat before retrying'})
    }
  })
  server.on('close',()=>db.close())
  return server
}
if(import.meta.url===pathToFileURL(process.argv[1]).href){
  process.umask(0o077)
  relay({token:process.env.RELAY_TOKEN,dbPath:join(homedir(),'.trellis-imessage.sqlite'),
    cli:resolve(process.env.IMESSAGE_CLI||'.build/release/imessage-cli'),groups:process.env.RELAY_GROUPS==='1'})
    .listen(8787,'127.0.0.1',()=>console.log('Relay listening on 127.0.0.1:8787'))
}
